"""本地目录数据源：覆盖云服务器磁盘、U 盘挂载点、SMB/NFS 挂载的 NAS。"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from app.core.config import REPO_ROOT, settings
from app.core.secrets import mask_config
from app.services.classify import is_ignored_dir
from app.services.scanner import ScanIssue, ScannedFile, list_scan_groups, scan_directory
from app.services.sources.base import (
    Materialized,
    SourceError,
    SourceGroup,
    extract_archive_member,
    safe_join,
)


class LocalAdapter:
    """本地文件系统适配器。root 可以是任意已挂载目录。"""

    kind = "local"

    def __init__(self, config: dict[str, Any], *, kind: str | None = None) -> None:
        if kind:
            self.kind = kind
        raw_root = str(config.get("root") or settings.nas_root)
        path = Path(raw_root)
        self.root = path if path.is_absolute() else (REPO_ROOT / path).resolve()
        self.config = config

    async def check(self) -> dict[str, Any]:
        """检查目录是否存在、是否可读。"""
        def _probe() -> dict[str, Any]:
            if not self.root.exists():
                return {"ok": False, "message": f"目录不存在：{self.root}"}
            if not self.root.is_dir():
                return {"ok": False, "message": f"不是目录：{self.root}"}
            try:
                entries = list(self.root.iterdir())[:20]
            except OSError as exc:
                return {"ok": False, "message": f"目录不可读：{exc}"}
            return {
                "ok": True,
                "message": "目录可访问",
                "detail": {"root": str(self.root), "entries": len(entries)},
            }

        return await asyncio.to_thread(_probe)

    async def list_groups(self) -> list[SourceGroup]:
        """按分组策略列出候选项目目录。"""
        def _list() -> list[SourceGroup]:
            if not self.root.exists():
                return []
            if "include_groups" in self.config:
                allowed = self.config["include_groups"]
                if not isinstance(allowed, list) or not all(isinstance(name, str) for name in allowed):
                    raise SourceError("include_groups 必须为顶层目录名称列表")
                dirs = {p.name for p in list_scan_groups(self.root)}
                return [SourceGroup(key=name, name=name, locator={"group": name})
                        for name in dict.fromkeys(allowed) if name in dirs]
            strategy = str(self.config.get("group_strategy") or "top_dir")
            if strategy == "single":
                return [SourceGroup(key="", name=self.root.name or "全部资料", locator={"group": ""})]
            dirs = list_scan_groups(self.root)
            if not dirs:
                # 根目录直接放文件时，整体作为一个分组
                return [SourceGroup(key="", name=self.root.name or "全部资料", locator={"group": ""})]
            return [
                SourceGroup(key=p.name, name=p.name, locator={"group": p.name})
                for p in dirs
                if not is_ignored_dir(p.name)
            ]

        return await asyncio.to_thread(_list)

    async def scan_group(self, group: SourceGroup) -> tuple[list[ScannedFile], list[ScanIssue]]:
        """扫描一个分组目录，所有文件流式哈希、只读头部做预览。"""
        def _scan() -> tuple[list[ScannedFile], list[ScanIssue]]:
            group_dir = self.root if not group.key else safe_join(self.root, group.key)
            if not group_dir.exists():
                raise SourceError(f"分组目录不存在：{group_dir}")
            return scan_directory(self.root, group_dir, knowledge_only=self.config.get("knowledge_only") is True)

        return await asyncio.to_thread(_scan)

    def _resolve_locator(self, locator: dict[str, Any]) -> Path:
        relative = str(locator.get("path") or "")
        if not relative:
            raise SourceError("文件缺少路径定位")
        return safe_join(self.root, relative)

    async def read_bytes(self, locator: dict[str, Any]) -> bytes | None:
        """读取文件字节；压缩包成员会直接从包内流式读取。"""
        try:
            materialized = await self.materialize(locator)
        except SourceError:
            return None
        try:
            return await asyncio.to_thread(materialized.path.read_bytes)
        finally:
            if materialized.cleanup:
                materialized.path.unlink(missing_ok=True)

    async def materialize(self, locator: dict[str, Any]) -> Materialized:
        """本地文件直接返回路径；压缩包成员抽取到临时文件。"""
        def _prepare() -> Materialized:
            path = self._resolve_locator(locator)
            if not path.exists():
                raise SourceError(f"文件不存在：{path}")
            member = locator.get("member")
            if member:
                temp = extract_archive_member(path, str(member), locator.get("members"))
                return Materialized(path=temp, cleanup=True)
            return Materialized(path=path, cleanup=False)

        return await asyncio.to_thread(_prepare)

    def describe(self) -> dict[str, Any]:
        """脱敏配置。"""
        return {"root": str(self.root), **mask_config(self.config)}


class UploadAdapter(LocalAdapter):
    """本地上传内置数据源：根目录固定为 upload_root。"""

    kind = "upload"

    def __init__(self, config: dict[str, Any]) -> None:
        merged = {"root": str(settings.upload_root_path), **(config or {})}
        super().__init__(merged, kind="upload")

    async def list_groups(self) -> list[SourceGroup]:
        """本地上传不走分组扫描，文件由上传接口直接生成批次。"""
        return []
