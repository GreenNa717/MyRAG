"""NAS 目录扫描与压缩包展开。

本模块只做「文件系统 → 候选文件列表」的纯读取工作，不碰数据库，方便单独测试。
真正的入库判定（去重、相似、建建议单）由 services/review.py 完成。

压缩包策略（已与需求方对齐）：
  * .zip 解压后逐个文件登记入库，origin_archive 记录来源包名；
  * 支持嵌套 zip，最多递归 2 层，防止压缩炸弹；
  * 加密包不尝试破解，整体记为一条失败记录；
  * .rar / .7z 不在标准库能力内，按不可解析的整包资产登记并标记原因。
"""

from __future__ import annotations

import hashlib
import io
import zipfile
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from app.services.classify import (
    DATA_EXTS,
    DATA_SIZE_LIMIT,
    decode_text,
    detect_doc_type,
    detect_language,
    fix_zip_name,
    is_ignored_dir,
    should_skip_file,
)

# 单个压缩包内最多展开的文件数，防止异常包拖垮扫描
MAX_FILES_PER_ARCHIVE = 2000
# 单个待解析文件的预览文本上限
PREVIEW_LIMIT = 8000
# 文本类文件读取上限，超出只登记不解析
TEXT_READ_LIMIT = 4 * 1024 * 1024
MAX_NESTED_ZIP_DEPTH = 2


@dataclass(slots=True)
class ScannedFile:
    """一个待入库候选文件。字段与 files 表一一对应。"""

    relative_path: str          # 相对 NAS 根目录的路径，全局唯一可追溯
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


@dataclass(slots=True)
class ScanIssue:
    """扫描过程中无法处理的项目（加密包、损坏包等），需在审核台展示原因。"""

    relative_path: str
    reason: str


def _sha256(data: bytes) -> str:
    """计算内容指纹，用于精确去重。"""
    return hashlib.sha256(data).hexdigest()


def _metrics_of_text(text: str, source_ext: str) -> dict:
    """从文本内容提取度量：行数、字符数。供版本比对判断「哪份更全」。"""
    return {"lines": text.count("\n") + 1, "chars": len(text), "ext": source_ext}


def _read_text_preview(raw: bytes) -> tuple[str, dict]:
    """解码文本并截出预览片段；二进制文档返回空预览。"""
    text = decode_text(raw)
    return text[:PREVIEW_LIMIT], _metrics_of_text(text, "")


def _scan_zip(
    raw: bytes,
    archive_rel: str,
    out: list[ScannedFile],
    issues: list[ScanIssue],
    depth: int,
) -> None:
    """展开一个 zip 包，把内部可入库文件追加到 out。"""
    try:
        zf = zipfile.ZipFile(io.BytesIO(raw))
    except zipfile.BadZipFile:
        issues.append(ScanIssue(archive_rel, "压缩包损坏，无法读取"))
        return

    with zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            if len(out) >= MAX_FILES_PER_ARCHIVE:
                issues.append(ScanIssue(archive_rel, f"包内文件超过 {MAX_FILES_PER_ARCHIVE} 个，已截断"))
                return

            inner_name = fix_zip_name(info.filename).replace("\\", "/")
            parts = inner_name.split("/")
            # 包内位于依赖目录/构建产物目录下的文件一律跳过
            if any(is_ignored_dir(p) for p in parts[:-1]):
                continue

            inner_rel = f"{archive_rel}/{inner_name}"
            try:
                payload = zf.read(info)
            except RuntimeError:
                # 读取失败通常意味着该条目被加密
                issues.append(ScanIssue(inner_rel, "文件已加密，无法解压"))
                continue

            inner_ext = Path(inner_name).suffix.lower()

            # 嵌套压缩包：递归展开
            if inner_ext == ".zip":
                if depth < MAX_NESTED_ZIP_DEPTH:
                    _scan_zip(payload, inner_rel, out, issues, depth + 1)
                else:
                    issues.append(ScanIssue(inner_rel, "嵌套层级过深，未继续展开"))
                continue

            if should_skip_file(Path(inner_name), len(payload)):
                continue

            preview, metrics = _read_text_preview(payload)
            out.append(
                ScannedFile(
                    relative_path=inner_rel,
                    file_name=parts[-1],
                    file_ext=inner_ext,
                    doc_type=detect_doc_type(parts[-1], inner_rel),
                    language=detect_language(parts[-1]),
                    sha256=_sha256(payload),
                    file_size=len(payload),
                    mtime=None,
                    origin_archive=archive_rel,
                    preview=preview,
                    metrics=metrics,
                )
            )


def scan_archive_bytes(raw: bytes, archive_rel: str) -> tuple[list[ScannedFile], list[ScanIssue]]:
    """对外暴露的压缩包展开入口。

    网页投递的 zip 与 NAS 扫描里的 zip 走同一套展开逻辑，
    保证两条入口对 doc_type、忽略规则、编码处理的判断完全一致。
    """
    files: list[ScannedFile] = []
    issues: list[ScanIssue] = []
    _scan_zip(raw, archive_rel, files, issues, depth=0)
    return files, issues


def scan_directory(root: Path, group_dir: Path) -> tuple[list[ScannedFile], list[ScanIssue]]:
    """扫描 group_dir 并返回候选文件列表与问题清单。

    root 只用于计算相对路径，group_dir 必须位于 root 之下。
    """
    files: list[ScannedFile] = []
    issues: list[ScanIssue] = []

    for path in sorted(group_dir.rglob("*")):
        if path.is_dir():
            continue
        if any(is_ignored_dir(part) for part in path.relative_to(root).parts[:-1]):
            continue

        rel = path.relative_to(root).as_posix()
        try:
            stat = path.stat()
        except OSError as exc:
            issues.append(ScanIssue(rel, f"读取属性失败：{exc}"))
            continue

        ext = path.suffix.lower()

        # 压缩包先展开，不走普通文件分支
        if ext == ".zip":
            try:
                raw = path.read_bytes()
            except OSError as exc:
                issues.append(ScanIssue(rel, f"读取压缩包失败：{exc}"))
                continue
            _scan_zip(raw, rel, files, issues, depth=0)
            continue

        if ext in {".rar", ".7z"}:
            issues.append(ScanIssue(rel, "暂不支持 rar/7z，请解压为 zip 或目录后再投递"))
            continue

        if should_skip_file(path, stat.st_size):
            continue

        try:
            raw = path.read_bytes() if stat.st_size <= TEXT_READ_LIMIT else b""
        except OSError as exc:
            issues.append(ScanIssue(rel, f"读取失败：{exc}"))
            continue

        preview, metrics = _read_text_preview(raw) if raw else ("", {})
        if not raw:
            # 超过读取上限的大文件：只登记元数据，不解析正文
            metrics = {"skipped_parse": True, "bytes": stat.st_size}

        files.append(
            ScannedFile(
                relative_path=rel,
                file_name=path.name,
                file_ext=ext,
                doc_type=detect_doc_type(path.name, rel),
                language=detect_language(path.name),
                sha256=_sha256(raw) if raw else _sha256(rel.encode("utf-8")),
                file_size=stat.st_size,
                mtime=datetime.fromtimestamp(stat.st_mtime, UTC),
                origin_archive=None,
                preview=preview,
                metrics=metrics,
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
