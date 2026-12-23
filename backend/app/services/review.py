"""审核单生成：把扫描到的候选文件变成「可一键批准的建议单」。

职责边界：
  * 精确去重（sha256 命中库内已有文件）
  * 相似版本判定（轻量三元：相似度 / 新旧 / 完整度，不做文本 diff）
  * 项目卡建议（名称、年份、赛道、标签）
  * 与已有项目的配对建议

这里只读不写，产出全部塞进 review_tasks.ai_suggestion 这个 JSONB 字段，
以后要加新的建议类型，直接往 dict 里加键即可，不用改表结构。
"""

from __future__ import annotations

import re
import uuid
from dataclasses import asdict
from difflib import SequenceMatcher

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.lexical import chunk_body
from app.models.entities import DocumentChunk, FileAsset, Project, UploadBatch
from app.services.file_versions import latest_version, upload_path
from app.services.scanner import ScannedFile, ScanIssue

# 相似判定的加权系数：文件名、体积、正文词面重合
W_NAME = 0.4
W_SIZE = 0.3
W_TEXT = 0.3
# 超过该分数才认为「可能是同一份文件的不同版本」
SIMILAR_THRESHOLD = 0.62
# 单次比对最多取多少条历史文件，避免扫描大库时拖慢
COMPARE_LIMIT = 300

_YEAR_RE = re.compile(r"(20\d{2})")
_TRACK_RE = re.compile(r"([A-H]\s*题)|([一二三四五六七八九十]+\s*赛道)|(本科组|高职组|研究生组)")


def _token_set(text: str) -> set[str]:
    """粗粒度词集合：英文按词、中文按单字，用于估算正文重合度。"""
    parts = re.findall(r"[a-zA-Z_][a-zA-Z0-9_]*|\d+|[\u4e00-\u9fff]", text.lower())
    return set(parts)


def _jaccard(a: set[str], b: set[str]) -> float:
    """两个集合的交并比，0~1。任一为空返回 0。"""
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def _size_ratio(a: int, b: int) -> float:
    """体积接近度：完全一致得 1，差一个数量级接近 0。"""
    if a <= 0 or b <= 0:
        return 0.0
    return min(a, b) / max(a, b)


def _name_similarity(a: str, b: str) -> float:
    """文件名相似度，0~1。"""
    return SequenceMatcher(None, a.lower(), b.lower()).ratio()


def _guess_project(scan_group: str, files: list[ScannedFile]) -> dict:
    """根据目录名与文件构成，猜一张项目卡。

    只做保守推断：猜错的部分管理员在审核台直接改，不影响入库安全。
    """
    name = scan_group.strip() or "未命名项目"
    year_match = _YEAR_RE.search(name)
    track_match = _TRACK_RE.search(name)

    languages = sorted({f.language for f in files if f.language})
    doc_types = {f.doc_type for f in files}

    tags: list[str] = list(languages)
    if "code" in doc_types and "report" in doc_types:
        tags.append("源码+报告齐全")
    if "rule" in doc_types:
        tags.append("含赛题原件")

    return {
        "name": name,
        "competition": "",
        "year": int(year_match.group(1)) if year_match else None,
        "track": track_match.group(0) if track_match else "",
        "summary": "",
        "tags": tags[:6],
    }


async def lock_source_inventory(session: AsyncSession, source_id: uuid.UUID | None) -> None:
    """同源扫描登记和审核提交串行校验，避免两个待审批次同时通过相同指纹。"""
    await session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"myrag.inventory.{source_id}"},
    )


async def existing_files(
    session: AsyncSession, source_id: uuid.UUID | None, hashes: set[str], *,
    pending_group: str | None = None,
) -> dict[str, FileAsset]:
    """按内容而非文件名去重。限制在同一数据源内，避免跨权限范围吞掉资料。"""
    known: dict[str, FileAsset] = {}
    values = list(hashes)
    for start in range(0, len(values), 1000):
        # 大分组分批查询，避免超过驱动绑定参数上限。
        condition = FileAsset.project_id.is_not(None)
        if pending_group is not None:
            condition = condition | FileAsset.batch_id.in_(
                select(UploadBatch.id).where(
                    UploadBatch.source_id == source_id, UploadBatch.origin_path == pending_group,
                    UploadBatch.status.in_(("pending", "reviewing")),
                )
            )
        rows = await session.scalars(select(FileAsset).where(
            FileAsset.source_id == source_id, FileAsset.is_deleted.is_(False),
            FileAsset.sha256_hash.in_(values[start:start + 1000]), condition,
        ))
        for row in rows:
            known.setdefault(row.sha256_hash, row)
    return known


async def build_suggestion(
    session: AsyncSession,
    *,
    source_id: uuid.UUID | None,
    scan_group: str,
    files: list[ScannedFile],
    issues: list[ScanIssue],
) -> dict:
    """生成建议单 JSON。结构稳定，前端按固定键名渲染。"""
    # 1) 精确去重：只与「已入库（已归属项目）」的文件比对。
    #    待审批次之间互不比较，否则同一次扫描里先落库的批次会把后一批误判成重复。
    existing_by_hash = await existing_files(session, source_id, {f.sha256 for f in files})

    # 1.1) 批次内部重复：同一个包里放了两份完全一样的文件
    seen: dict[str, str] = {}
    duplicates = []
    for f in files:
        if f.sha256 in existing_by_hash:
            continue
        if f.sha256 in seen:
            duplicates.append(
                {
                    "relative_path": f.relative_path,
                    "existing_file_id": None,
                    "existing_file_name": seen[f.sha256],
                    "existing_project_id": None,
                    "reason": "本批次内与另一文件 sha256 相同",
                }
            )
            continue
        seen[f.sha256] = f.relative_path

    for f in files:
        hit = existing_by_hash.get(f.sha256)
        if hit is not None:
            duplicates.append(
                {
                    "relative_path": f.relative_path,
                    "existing_file_id": str(hit.id),
                    "existing_file_name": hit.file_name,
                    "existing_project_id": str(hit.project_id) if hit.project_id else None,
                    "reason": "sha256 与已入库文件完全相同",
                }
            )

    # 2) 相似版本：与历史同类文件逐条比对
    candidates = (
        await session.execute(
            select(FileAsset, func.left(DocumentChunk.content, 1500))
            .outerjoin(DocumentChunk, (DocumentChunk.file_id == FileAsset.id) & (DocumentChunk.chunk_index == 0))
            .where(FileAsset.source_id == source_id, latest_version(), FileAsset.project_id.is_not(None))
            .order_by(FileAsset.created_at.desc())
            .limit(COMPARE_LIMIT)
        )
    ).all()
    previews = [(row, _token_set(chunk_body(body or "")[:1000])) for row, body in candidates]

    similar = []
    for f in files:
        if f.sha256 in existing_by_hash:
            continue  # 完全相同的已在去重里报过，不再重复列
        f_tokens = _token_set(f.preview[:1000])
        best: tuple[float, FileAsset | None] = (0.0, None)
        for cand, historical_tokens in previews:
            if cand.doc_type != f.doc_type:
                continue
            name = upload_path(cand.relative_path).rsplit("/", 1)[-1] if cand.source_type == "web_upload" else cand.file_name
            score = (
                W_NAME * _name_similarity(f.file_name, name)
                + W_SIZE * _size_ratio(f.file_size, cand.file_size)
            )
            if f_tokens and historical_tokens:
                score += W_TEXT * _jaccard(f_tokens, historical_tokens)
            else:
                score /= W_NAME + W_SIZE
            if score > best[0]:
                best = (score, cand)

        score, cand = best
        if cand is None or score < SIMILAR_THRESHOLD:
            continue

        # 三元判断：谁更新、谁更全
        f_lines = int(f.metrics.get("lines", 0) or 0)
        c_lines = int((cand.content_metrics or {}).get("lines", 0) or 0)
        newer = "unknown"
        if f.mtime and cand.mtime:
            newer = "current" if f.mtime > cand.mtime else ("existing" if cand.mtime > f.mtime else "equal")
        if f_lines and c_lines:
            completeness = "current" if f_lines > c_lines else ("existing" if c_lines > f_lines else "equal")
        else:
            completeness = "unknown"

        similar.append(
            {
                "relative_path": f.relative_path,
                "existing_file_id": str(cand.id),
                "existing_file_name": cand.file_name,
                "score": round(score, 2),
                "newer": newer,
                "completeness": completeness,
                "current_lines": f_lines,
                "existing_lines": c_lines,
            }
        )

    # 3) 项目配对建议：按「建议名称」与已有项目名做模糊匹配
    proposal = _guess_project(scan_group, files)
    projects = (
        await session.execute(
            select(Project).where(Project.status.in_(("draft", "archived"))).limit(100)
        )
    ).scalars().all()
    pairing = []
    for p in projects:
        score = _name_similarity(proposal["name"], p.name)
        if score >= 0.55:
            pairing.append({"project_id": str(p.id), "project_name": p.name, "score": round(score, 2)})
    pairing.sort(key=lambda x: x["score"], reverse=True)

    return {
        "scan_group": scan_group,
        "project_proposal": proposal,
        "stats": {
            "file_count": len(files),
            "code_count": sum(1 for f in files if f.doc_type == "code"),
            "report_count": sum(1 for f in files if f.doc_type == "report"),
            "total_bytes": sum(f.file_size for f in files),
        },
        "duplicates": duplicates,
        "similar_versions": sorted(similar, key=lambda x: x["score"], reverse=True)[:10],
        "pairing_suggestions": pairing[:3],
        "issues": [asdict(i) for i in issues],
        "files": [
            {
                "relative_path": f.relative_path,
                "file_name": f.file_name,
                "doc_type": f.doc_type,
                "language": f.language,
                "file_size": f.file_size,
                "sha256": f.sha256,
                "duplicate": f.sha256 in existing_by_hash or seen.get(f.sha256) != f.relative_path,
            }
            for f in files
        ],
    }


def summarize_suggestion(ai_suggestion: dict) -> str:
    """把建议单压成一句话，用于审核列表的摘要列。"""
    proposal = ai_suggestion.get("project_proposal") or {}
    stats = ai_suggestion.get("stats") or {}
    dup = len(ai_suggestion.get("duplicates") or [])
    sim = len(ai_suggestion.get("similar_versions") or [])
    return (
        f"建议新建「{proposal.get('name', '未命名')}」 · "
        f"{stats.get('file_count', 0)} 个文件 · 重复 {dup} · 疑似旧版 {sim}"
    )


def new_uuid() -> uuid.UUID:
    """集中生成 UUID，便于测试时替换。"""
    return uuid.uuid4()
