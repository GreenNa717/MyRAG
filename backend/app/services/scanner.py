"""目录扫描与压缩包展开（流式实现）。

本模块只做「文件系统 → 候选文件列表」的纯读取工作，不碰数据库，方便单独测试。
真正的入库判定（去重、相似、建建议单）由 services/review.py 完成。

大文件友好：
  * 哈希采用分块流式计算，不把整份文件读进内存；
  * 预览只读文件头部若干 KB，二进制文档不读正文；
  * 压缩包按条目流式读取，嵌套 zip 最多递归 2 层，防止压缩炸弹；
  * 每个候选文件带 locator，记录它在数据源内的定位（本地相对路径 / S3 key 等）。
"""

from __future__ import annotations

import hashlib
import io
import os
import zipfile
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from app.core.config import settings
from app.services.classify import (
    IMAGE_EXTS,
    decode_text,
    detect_doc_type,
    detect_language,
    fix_zip_name,
    is_ignored_dir,
    knowledge_candidate,
    should_skip_file,
)

# 单个压缩包内最多展开的文件数，防止异常包拖垮扫描
MAX_FILES_PER_ARCHIVE = 2000
# 单个待解析文件的预览文本上限
PREVIEW_LIMIT = 8000
MAX_NESTED_ZIP_DEPTH = 2
MAX_NESTED_ZIP_BYTES = 64 * 1024 * 1024

# 这些扩展名按文本处理，读取头部即可生成预览
TEXT_EXTS: frozenset[str] = frozenset(
    {".md", ".markdown", ".txt", ".tex", ".py", ".c", ".h", ".cpp", ".cc", ".hpp",
     ".java", ".js", ".jsx", ".mjs", ".ts", ".tsx", ".go", ".rs", ".cs", ".php",
     ".rb", ".sql", ".sh", ".ps1", ".json", ".yaml", ".yml", ".xml", ".html", ".css"}
)


@dataclass(slots=True)
class ScannedFile:
    """一个待入库候选文件。字段与 files 表一一对应。"""

    relative_path: str          # 相对数据源根目录的路径，全局唯一可追溯
    file_name: str
    file_ext: str
    doc_type: str
    language: str | None
    sha256: str
    file_size: int
    mtime: datetime | None
    origin_archive: str | None  # 解压来源包，直接投递时为 None
    preview: str                # 供生成建议单与摘要用的正文前若干字符
    metrics: dict = field(default_factory=dict)  # 行数、字符数等度量
    locator: dict = field(default_factory=dict)  # 数据源内定位：路径/key/主键


@dataclass(slots=True)
class ScanIssue:
    """扫描过程中无法处理的项目（加密包、损坏包等），需在审核台展示原因。"""

    relative_path: str
    reason: str


def _sha256(data: bytes) -> str:
    """计算字节串的内容指纹，用于精确去重。"""
    return hashlib.sha256(data).hexdigest()


def _stream_hash_head(fileobj, head_limit: int) -> tuple[str, bytes, int]:
    """流式计算 sha256、读取头部字节并统计换行数。

    返回 (sha256, head_bytes, line_count)。最后一行没有换行符时也算一行。
    """
    digest = hashlib.sha256()
    head = bytearray()
    newlines = 0
    last = b""
    chunk_size = max(64 * 1024, settings.scan_hash_chunk_bytes)
    while True:
        chunk = fileobj.read(chunk_size)
        if not chunk:
            break
        digest.update(chunk)
        if len(head) < head_limit:
            head.extend(chunk[: head_limit - len(head)])
        newlines += chunk.count(b"\n")
        last = chunk[-1:]
    return digest.hexdigest(), bytes(head), newlines + int(last not in (b"", b"\n"))


def preview_of(head: bytes, ext: str, file_size: int, lines: int) -> tuple[str, dict]:
    """从头部字节生成预览与基础度量；二进制文件不尝试解码。"""
    if ext in IMAGE_EXTS:
        return "", {"bytes": file_size}
    if ext not in TEXT_EXTS:
        return "", {"bytes": file_size}
    text = decode_text(head)[:PREVIEW_LIMIT]
    return text, {"bytes": file_size, "lines": lines, "head_lines": len(text.splitlines())}


def _scan_zip_stream(
    zf: zipfile.ZipFile,
    archive_rel: str,
    out: list[ScannedFile],
    issues: list[ScanIssue],
    depth: int,
    member_prefix: str = "",
    parents: tuple[str, ...] = (),
) -> None:
    """展开一个已打开的 zip，把内部可入库文件追加到 out。"""
    for info in zf.infolist():
        if info.is_dir():
            continue
        if len(out) >= MAX_FILES_PER_ARCHIVE:
            issues.append(ScanIssue(archive_rel, f"包内文件超过 {MAX_FILES_PER_ARCHIVE} 个，已截断"))
            return

        inner_name = fix_zip_name(info.filename).replace("\\", "/")
        parts = inner_name.split("/")
        if any(is_ignored_dir(p) for p in parts[:-1]):
            continue

        member = f"{member_prefix}{inner_name}"
        inner_rel = f"{archive_rel}/{member}"
        inner_ext = Path(inner_name).suffix.lower()

        try:
            with zf.open(info) as fh:
                # 嵌套压缩包：读入内存后递归展开（限制体积，避免压缩炸弹）
                if inner_ext == ".zip":
                    if depth >= MAX_NESTED_ZIP_DEPTH:
                        issues.append(ScanIssue(inner_rel, "嵌套层级过深，未继续展开"))
                        continue
                    payload = fh.read(MAX_NESTED_ZIP_BYTES + 1)
                    if len(payload) > MAX_NESTED_ZIP_BYTES:
                        issues.append(ScanIssue(inner_rel, "嵌套压缩包超过 64MB，未展开"))
                        continue
                    _scan_zip_bytes(payload, archive_rel, out, issues, depth + 1,
                                    f"{member}/", (*parents, info.filename))
                    continue

                if should_skip_file(Path(inner_name), info.file_size):
                    continue

                sha, head, lines = _stream_hash_head(fh, settings.scan_head_bytes)
        except RuntimeError:
            issues.append(ScanIssue(inner_rel, "文件已加密，无法解压"))
            continue
        except (OSError, zipfile.BadZipFile) as exc:
            issues.append(ScanIssue(inner_rel, f"读取压缩包条目失败：{exc}"))
            continue

        preview, metrics = preview_of(head, inner_ext, info.file_size, lines)
        out.append(
            ScannedFile(
                relative_path=inner_rel,
                file_name=parts[-1],
                file_ext=inner_ext,
                doc_type=detect_doc_type(parts[-1], inner_rel),
                language=detect_language(parts[-1]),
                sha256=sha,
                file_size=info.file_size,
                mtime=None,
                origin_archive=archive_rel,
                preview=preview,
                metrics=metrics,
                # 展示路径与原始 ZIP 条目名分离，后者可准确区分嵌套包和同名目录。
                locator={"path": archive_rel, "member": member, "members": [*parents, info.filename]},
            )
        )


def _scan_zip_bytes(
    raw: bytes,
    archive_rel: str,
    out: list[ScannedFile],
    issues: list[ScanIssue],
    depth: int,
    member_prefix: str = "",
    parents: tuple[str, ...] = (),
) -> None:
    """从字节流打开 zip 并展开。"""
    try:
        zf = zipfile.ZipFile(io.BytesIO(raw))
    except zipfile.BadZipFile:
        issues.append(ScanIssue(archive_rel, "压缩包损坏，无法读取"))
        return
    with zf:
        _scan_zip_stream(zf, archive_rel, out, issues, depth, member_prefix, parents)


def _scan_zip_path(
    path: Path,
    archive_rel: str,
    out: list[ScannedFile],
    issues: list[ScanIssue],
    depth: int,
) -> None:
    """按路径打开 zip 并流式展开，不把整包读入内存。"""
    try:
        zf = zipfile.ZipFile(path)
    except (zipfile.BadZipFile, OSError) as exc:
        issues.append(ScanIssue(archive_rel, f"压缩包损坏或无法打开：{exc}"))
        return
    with zf:
        _scan_zip_stream(zf, archive_rel, out, issues, depth)


def scan_archive_bytes(raw: bytes, archive_rel: str) -> tuple[list[ScannedFile], list[ScanIssue]]:
    """对外暴露的压缩包展开入口（字节流版本）。"""
    files: list[ScannedFile] = []
    issues: list[ScanIssue] = []
    _scan_zip_bytes(raw, archive_rel, files, issues, depth=0)
    return files, issues


def scan_zip_file(path: Path, archive_rel: str) -> tuple[list[ScannedFile], list[ScanIssue]]:
    """对外暴露的压缩包展开入口（路径版本，流式读取，不整包入内存）。"""
    files: list[ScannedFile] = []
    issues: list[ScanIssue] = []
    _scan_zip_path(path, archive_rel, files, issues, depth=0)
    return files, issues


def _walk_files(directory: Path):
    """只在单层内排序，直接剪掉依赖目录，不为整个目录树分配路径列表。"""
    for folder, dirs, names in os.walk(directory):
        dirs[:] = sorted(name for name in dirs if not is_ignored_dir(name))
        for name in sorted(names):
            yield Path(folder) / name


def scan_directory(root: Path, group_dir: Path, *, knowledge_only: bool = False) -> tuple[list[ScannedFile], list[ScanIssue]]:
    """扫描 group_dir 并返回候选文件列表与问题清单。

    root 只用于计算相对路径，group_dir 必须位于 root 之下。
    所有文件均流式读取，支持几十万页/数 GB 的大文件。
    """
    files: list[ScannedFile] = []
    issues: list[ScanIssue] = []

    for path in _walk_files(group_dir):
        if any(is_ignored_dir(part) for part in path.relative_to(root).parts[:-1]):
            continue

        rel = path.relative_to(root).as_posix()
        try:
            stat = path.stat()
        except OSError as exc:
            issues.append(ScanIssue(rel, f"读取属性失败：{exc}"))
            continue

        ext = path.suffix.lower()
        if knowledge_only and not knowledge_candidate(rel, stat.st_size):
            continue

        # 压缩包先展开，不走普通文件分支
        if ext == ".zip":
            _scan_zip_path(path, rel, files, issues, depth=0)
            continue

        if ext in {".rar", ".7z"}:
            issues.append(ScanIssue(rel, "暂不支持 rar/7z，请解压为 zip 或目录后再投递"))
            continue

        if should_skip_file(path, stat.st_size):
            continue

        try:
            with path.open("rb") as fh:
                sha, head, lines = _stream_hash_head(fh, settings.scan_head_bytes)
        except OSError as exc:
            issues.append(ScanIssue(rel, f"读取失败：{exc}"))
            continue

        if knowledge_only and ext not in {".pdf", ".docx", ".pptx"}:
            if b"\x00" in head or b"PRIVATE KEY-----" in head or (not head.strip() and len(head) == stat.st_size):
                continue
            if ext in {".css", ".js", ".json", ".xml"} and stat.st_size > 16384 and stat.st_size // max(lines, 1) > 1024:
                continue
        preview, metrics = preview_of(head, ext, stat.st_size, lines)
        if knowledge_only:
            metrics["redact_knowledge"] = True
        files.append(
            ScannedFile(
                relative_path=rel,
                file_name=path.name,
                file_ext=ext,
                doc_type=detect_doc_type(path.name, rel),
                language=detect_language(path.name),
                sha256=sha,
                file_size=stat.st_size,
                mtime=datetime.fromtimestamp(stat.st_mtime, UTC),
                origin_archive=None,
                preview=preview,
                metrics=metrics,
                locator={"path": rel},
            )
        )

    return files, issues


def list_scan_groups(root: Path) -> list[Path]:
    """列出可供扫描的顶层分组目录。

    一个顶层目录视为一个候选项目，对应一条投放批次，便于管理员成批审批。
    """
    if not root.exists():
        return []
    return sorted(p for p in root.iterdir() if p.is_dir() and not is_ignored_dir(p.name))
