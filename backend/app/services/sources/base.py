"""数据源适配器的公共协议与工具。

所有数据源（本地目录 / 本地上传 / S3 / 外部数据库）都实现同一套接口，
上层扫描、入库、重索引只依赖接口，不关心底层是 NAS、U 盘还是云存储。
"""

from __future__ import annotations

import shutil
import tempfile
import uuid
import zipfile
from contextlib import ExitStack
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

from app.core.config import settings
from app.services.classify import fix_zip_name
from app.services.scanner import MAX_NESTED_ZIP_BYTES, MAX_NESTED_ZIP_DEPTH, ScanIssue, ScannedFile


class SourceError(RuntimeError):
    """数据源访问失败，message 面向用户展示。"""


@dataclass(slots=True)
class SourceGroup:
    """一个扫描分组：通常对应一个候选项目。"""

    key: str                       # 分组标识（目录名 / S3 前缀 / 数据库分组值）
    name: str                      # 展示名
    locator: dict = field(default_factory=dict)


@dataclass(slots=True)
class Materialized:
    """落地到本地的文件，供流式解析器打开。cleanup=True 时用后需删除。"""

    path: Path
    cleanup: bool = False


class SourceAdapter(Protocol):
    """数据源适配器接口。"""

    kind: str

    async def check(self) -> dict[str, Any]:
        """连通性检测，返回 {ok, message, detail?}。"""
        ...

    async def list_groups(self) -> list[SourceGroup]:
        """列出可扫描的分组。"""
        ...

    async def scan_group(self, group: SourceGroup) -> tuple[list[ScannedFile], list[ScanIssue]]:
        """扫描一个分组，返回候选文件与问题清单（只读、流式）。"""
        ...

    async def read_bytes(self, locator: dict[str, Any]) -> bytes | None:
        """按定位读取文件字节（仅用于小文件/兼容路径）。"""
        ...

    async def materialize(self, locator: dict[str, Any]) -> Materialized:
        """把文件落到本地临时路径，供流式解析器逐页读取。"""
        ...

    def describe(self) -> dict[str, Any]:
        """脱敏后的配置摘要，供前端展示。"""
        ...


def safe_join(root: Path, relative: str) -> Path:
    """把相对路径安全地拼到根目录下，防止目录穿越。"""
    candidate = (root / relative).resolve()
    root_resolved = root.resolve()
    if candidate != root_resolved and root_resolved not in candidate.parents:
        raise SourceError(f"路径越界：{relative}")
    return candidate


def _legacy_entry(archive: zipfile.ZipFile, member: str) -> tuple[zipfile.ZipInfo, str]:
    """旧记录只保存展示路径。优先匹配完整文件名，再逐层查找真实存在的内包。"""
    nested = None
    for entry in archive.infolist():
        if entry.is_dir():
            continue
        name = fix_zip_name(entry.filename).replace("\\", "/")
        if name == member:
            return entry, ""
        if name.lower().endswith(".zip") and member.startswith(name + "/"):
            nested = (entry, member[len(name) + 1:])
    if not nested:
        raise KeyError(member)
    return nested


def extract_archive_member(archive_path: Path, member: str, members: list[str] | None = None) -> Path:
    """按原始条目链依次打开 ZIP，内包使用有界临时文件，完成或中断时统一关闭。"""
    settings.temp_root_path.mkdir(parents=True, exist_ok=True)
    target = new_temp_path(Path(member).suffix)
    try:
        with ExitStack() as stack:
            archive = stack.enter_context(zipfile.ZipFile(archive_path))
            for depth in range(MAX_NESTED_ZIP_DEPTH + 1):
                if members:
                    entry = archive.getinfo(members[depth])
                    last = depth == len(members) - 1
                else:
                    entry, member = _legacy_entry(archive, member)
                    last = not member
                with archive.open(entry) as src:
                    if last:
                        with target.open("wb") as dst:
                            shutil.copyfileobj(src, dst, length=1024 * 1024)
                        return target
                    if depth == MAX_NESTED_ZIP_DEPTH or entry.file_size > MAX_NESTED_ZIP_BYTES:
                        raise SourceError("嵌套压缩包超过扫描限制")
                    inner = stack.enter_context(tempfile.TemporaryFile(dir=settings.temp_root_path))
                    shutil.copyfileobj(src, inner, length=1024 * 1024)
                    inner.seek(0)
                archive = stack.enter_context(zipfile.ZipFile(inner))
    except (KeyError, zipfile.BadZipFile, OSError, RuntimeError, EOFError) as exc:
        target.unlink(missing_ok=True)
        raise SourceError(f"压缩包条目读取失败：{exc}") from exc
    raise SourceError("未找到指定压缩包条目")


def new_temp_path(suffix: str = "") -> Path:
    """在临时目录下生成一个唯一文件名。"""
    settings.temp_root_path.mkdir(parents=True, exist_ok=True)
    return settings.temp_root_path / f"src_{uuid.uuid4().hex}{suffix}"
