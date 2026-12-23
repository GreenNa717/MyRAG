"""外部数据库数据源：把已有数据库表里的资料按行读出来。

适用场景：历史资料存在业务库/云数据库中，不想导出成文件。
配置项：
  * dsn              —— SQLAlchemy 异步连接串（PostgreSQL 用 postgresql+asyncpg://）
  * query            —— 只读 SELECT 语句，查询结果每一行视为一份资料
  * id_column        —— 主键列，用于按行回查内容
  * content_column   —— 正文列（文本或字节）
  * name_column      —— 可选，文件名列
  * ext_column       —— 可选，扩展名列（如 .md / .txt）
  * group_column     —— 可选，按该列分组，每个分组对应一个候选项目

安全约束：只允许单条 SELECT/WITH 语句；列名必须是合法标识符。
"""

from __future__ import annotations

import asyncio
import hashlib
import re
from pathlib import Path
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from app.core.config import settings
from app.core.secrets import mask_config
from app.services.classify import detect_doc_type, detect_language, should_skip_file
from app.services.scanner import ScanIssue, ScannedFile, preview_of
from app.services.sources.base import Materialized, SourceError, SourceGroup, new_temp_path

_IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


def _ident(value: Any, name: str) -> str:
    """校验列名，防止 SQL 注入。"""
    raw = str(value or "").strip()
    if not _IDENT_RE.match(raw):
        raise SourceError(f"{name} 不是合法的列名：{raw!r}")
    return raw


def _clean_query(sql: str) -> str:
    """校验并清理只读 SQL。"""
    cleaned = (sql or "").strip().rstrip(";").strip()
    if not cleaned:
        raise SourceError("数据库数据源未配置 query")
    lowered = cleaned.lower()
    if not (lowered.startswith("select") or lowered.startswith("with")):
        raise SourceError("只允许 SELECT / WITH 只读查询")
    if ";" in cleaned:
        raise SourceError("query 只允许包含单条语句，不能有分号")
    return cleaned


class DatabaseAdapter:
    """外部数据库适配器（当前支持 PostgreSQL 异步驱动）。"""

    kind = "database"

    def __init__(self, config: dict[str, Any]) -> None:
        self.config = config or {}
        dsn = str(self.config.get("dsn") or "").strip()
        if dsn.startswith("postgresql://"):
            dsn = dsn.replace("postgresql://", "postgresql+asyncpg://", 1)
        if dsn.startswith("postgres://"):
            dsn = dsn.replace("postgres://", "postgresql+asyncpg://", 1)
        self.dsn = dsn
        self.query = _clean_query(str(self.config.get("query") or ""))
        self.id_column = _ident(self.config.get("id_column") or "id", "id_column")
        self.content_column = _ident(
            self.config.get("content_column") or "content", "content_column"
        )
        self.name_column = (
            _ident(self.config["name_column"], "name_column")
            if self.config.get("name_column")
            else None
        )
        self.ext_column = (
            _ident(self.config["ext_column"], "ext_column")
            if self.config.get("ext_column")
            else None
        )
        self.group_column = (
            _ident(self.config["group_column"], "group_column")
            if self.config.get("group_column")
            else None
        )
        self.max_rows = int(self.config.get("max_rows") or 100000)
        self._engine: AsyncEngine | None = None

    def _get_engine(self) -> AsyncEngine:
        if not self.dsn:
            raise SourceError("数据库数据源未配置 dsn")
        if self._engine is None:
            self._engine = create_async_engine(self.dsn, pool_pre_ping=True, pool_size=2)
        return self._engine

    async def dispose(self) -> None:
        if self._engine is not None:
            await self._engine.dispose()
            self._engine = None

    async def check(self) -> dict[str, Any]:
        try:
            engine = self._get_engine()
            async with engine.connect() as conn:
                await conn.execute(text("SELECT 1"))
            return {"ok": True, "message": "数据库连接正常"}
        except Exception as exc:
            return {"ok": False, "message": str(exc)}

    async def list_groups(self) -> list[SourceGroup]:
        if not self.group_column:
            return [SourceGroup(key="", name="全部资料", locator={"group": ""})]
        sql = (
            f"SELECT DISTINCT {self.group_column} AS g FROM ({self.query}) AS src "
            "WHERE {col} IS NOT NULL ORDER BY 1 LIMIT 1000".format(col=self.group_column)
        )
        engine = self._get_engine()
        try:
            async with engine.connect() as conn:
                result = await conn.execute(text(sql))
                rows = result.fetchall()
        except Exception as exc:
            raise SourceError(f"读取数据库分组失败：{exc}") from exc
        return [
            SourceGroup(key=str(row[0]), name=str(row[0]), locator={"group": str(row[0])})
            for row in rows
        ]

    async def scan_group(self, group: SourceGroup) -> tuple[list[ScannedFile], list[ScanIssue]]:
        """流式读取分组内的行并转换成候选文件。"""
        files: list[ScannedFile] = []
        issues: list[ScanIssue] = []
        sql = f"SELECT * FROM ({self.query}) AS src"
        params: dict[str, Any] = {}
        if self.group_column and group.key:
            sql += f" WHERE {self.group_column} = :g"
            params["g"] = group.key
        engine = self._get_engine()
        try:
            async with engine.connect() as conn:
                result = await conn.stream(text(sql), params)
                count = 0
                async for row in result:
                    count += 1
                    if count > self.max_rows:
                        issues.append(
                            ScanIssue(group.key or "database", f"超过最大行数 {self.max_rows}，已截断")
                        )
                        break
                    mapping = row._mapping
                    pk = mapping.get(self.id_column)
                    raw_content = mapping.get(self.content_column)
                    if pk is None or raw_content is None:
                        continue
                    if isinstance(raw_content, (bytes, bytearray)):
                        payload = bytes(raw_content)
                    else:
                        payload = str(raw_content).encode("utf-8")
                    if not payload:
                        continue

                    file_name = ""
                    if self.name_column:
                        file_name = str(mapping.get(self.name_column) or "").strip()
                    ext = ""
                    if self.ext_column:
                        ext = str(mapping.get(self.ext_column) or "").strip().lower()
                        if ext and not ext.startswith("."):
                            ext = "." + ext
                    if not file_name:
                        file_name = f"{pk}{ext or '.txt'}"
                    if not ext:
                        ext = Path(file_name).suffix.lower() or ".txt"
                    if not Path(file_name).suffix:
                        file_name += ext
                    if should_skip_file(Path(file_name), len(payload)):
                        continue

                    rel = f"{group.key}/{file_name}" if group.key else file_name
                    sha = hashlib.sha256(payload).hexdigest()
                    lines = payload.count(b"\n") + int(not payload.endswith(b"\n"))
                    preview, metrics = preview_of(payload[:settings.scan_head_bytes], ext, len(payload), lines)
                    files.append(
                        ScannedFile(
                            relative_path=rel,
                            file_name=file_name,
                            file_ext=ext,
                            doc_type=detect_doc_type(file_name, rel),
                            language=detect_language(file_name),
                            sha256=sha,
                            file_size=len(payload),
                            mtime=None,
                            origin_archive=None,
                            preview=preview,
                            metrics=metrics,
                            locator={"pk": str(pk), "file_name": file_name, "ext": ext},
                        )
                    )
        except Exception as exc:
            raise SourceError(f"扫描数据库数据源失败：{exc}") from exc
        return files, issues

    async def read_bytes(self, locator: dict[str, Any]) -> bytes | None:
        """按主键回查正文。"""
        pk = locator.get("pk")
        if pk is None:
            return None
        sql = (
            f"SELECT {self.content_column} AS content FROM ({self.query}) AS src "
            f"WHERE {self.id_column} = :pk LIMIT 1"
        )
        engine = self._get_engine()
        try:
            async with engine.connect() as conn:
                result = await conn.execute(text(sql), {"pk": pk})
                row = result.first()
        except Exception as exc:
            raise SourceError(f"读取数据库行失败：{exc}") from exc
        if row is None or row[0] is None:
            return None
        value = row[0]
        return bytes(value) if isinstance(value, (bytes, bytearray)) else str(value).encode("utf-8")

    async def materialize(self, locator: dict[str, Any]) -> Materialized:
        """把数据库行的正文写到临时文件，供流式解析器打开。"""
        payload = await self.read_bytes(locator)
        if payload is None:
            raise SourceError("数据库行不存在或正文为空")
        ext = str(locator.get("ext") or Path(str(locator.get("file_name") or "")).suffix or ".txt")
        target = new_temp_path(ext)

        def _write() -> Materialized:
            target.write_bytes(payload)
            return Materialized(path=target, cleanup=True)

        return await asyncio.to_thread(_write)

    def describe(self) -> dict[str, Any]:
        return mask_config(self.config)
