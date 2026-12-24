"""入库建议单与批准入库服务。

职责边界：
  * 入库建议：精确去重（sha256 命中库内已有文件）、相似版本判定（轻量三元：
    相似度 / 新旧 / 完整度，不做文本 diff）、集合建议（名称、年份、专题、标签）、
    与已有集合的配对建议；
  * 批准入库：人工审核批准与自动直通入库共用的核心事务逻辑，不依赖 FastAPI 依赖注入；
  * 入库审核策略：should_require_review 统一判断数据源是否需要人工审核。

这里只读不写，产出全部塞进 review_tasks.ai_suggestion 这个 JSONB 字段，
以后要加新的建议类型，直接往 dict 里加键即可，不用改表结构。
"""

from __future__ import annotations

import re
import uuid
from dataclasses import asdict
from datetime import UTC, datetime
from difflib import SequenceMatcher

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.lexical import chunk_body
from app.models.entities import (
    DataSource,
    DocumentChunk,
    FileAsset,
    Project,
    ProjectMember,
    ReviewTask,
    UploadBatch,
    User,
)
from app.services.file_versions import assign_versions, latest_version, upload_path
from app.services.ingest import enqueue_approved
from app.services.permissions import allowed_source_ids, project_scope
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
# 通用专题识别：第 X 部分 / 阶段 / 专题 / 篇章，不再绑定特定领域标签
_TRACK_RE = re.compile(r"第[一二三四五六七八九十\d]+(?:部分|阶段|专题|篇章)")


class ReviewError(Exception):
    """入库/审核流程中的业务错误，携带 HTTP 状态码，由接口层转换为响应。"""

    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def should_require_review(source: DataSource | None) -> bool:
    """统一判断某个数据源是否需要人工审核入库。

    数据源级 require_review 为 None 时继承全局 INGEST_REQUIRE_REVIEW；
    未配置时全局默认 false，即上传与扫描完成后自动直通入库。
    """
    if source is not None and source.require_review is not None:
        return bool(source.require_review)
    return bool(settings.ingest_require_review)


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
    name = scan_group.strip() or "未命名集合"
    year_match = _YEAR_RE.search(name)
    track_match = _TRACK_RE.search(name)

    languages = sorted({f.language for f in files if f.language})
    doc_types = {f.doc_type for f in files}

    tags: list[str] = list(languages)
    if "code" in doc_types and "report" in doc_types:
        tags.append("源码+文档齐全")
    if "rule" in doc_types:
        tags.append("含规范/说明")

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


async def _is_project_member(session: AsyncSession, project_id: uuid.UUID, user_id: uuid.UUID) -> bool:
    """判断用户是否为指定集合的成员。"""
    member = await session.scalar(
        select(ProjectMember.user_id).where(
            ProjectMember.project_id == project_id,
            ProjectMember.user_id == user_id,
        )
    )
    return member is not None


async def validate_target_project(
    session: AsyncSession, user: User, project_id: uuid.UUID
) -> Project:
    """校验网页上传指定的目标集合：可见、可写且未归档锁定。"""
    project = await session.get(Project, project_id)
    if project is None:
        raise ReviewError(404, "目标集合不存在")
    allowed = await allowed_source_ids(session, user)
    visible_id = await session.scalar(
        select(Project.id).where(Project.id == project_id, project_scope(user, allowed))
    )
    if visible_id is None:
        raise ReviewError(403, "无权访问该集合")
    if project.status == "archived":
        raise ReviewError(409, "目标集合已归档，不能再加入文件")
    if user.role != "admin":
        if project.owner_id != user.id and not await _is_project_member(session, project_id, user.id):
            raise ReviewError(403, "你不是该集合成员，无法向其中添加文件")
    return project


async def resolve_upload_target(
    session: AsyncSession,
    user: User,
    *,
    project_id: uuid.UUID | None = None,
    project_name: str = "",
) -> Project | None:
    """解析网页上传的目标集合。

    - 传入 project_id：校验可见性、成员写权限与未归档锁定后直接使用；
    - 未传 project_id 但给了集合名：已有同名且可写的未归档集合则复用；
    - 否则返回 None，由入库环节按建议新建集合。
    """
    if project_id is not None:
        return await validate_target_project(session, user, project_id)
    name = project_name.strip()
    if not name:
        return None
    allowed = await allowed_source_ids(session, user)
    rows = (
        await session.execute(
            select(Project)
            .where(Project.name == name, Project.status != "archived", project_scope(user, allowed))
            .order_by(Project.created_at.desc())
        )
    ).scalars().all()
    for project in rows:
        if (
            user.role == "admin"
            or project.owner_id == user.id
            or await _is_project_member(session, project.id, user.id)
        ):
            return project
    return None


async def find_group_project(
    session: AsyncSession, source_id: uuid.UUID | None, origin_path: str
) -> Project | None:
    """查找同一数据源、同一分组上一次入库创建的未归档集合。

    用于数据源重复扫描时复用既有集合，避免同一目录反复生成同名重复集合。
    """
    if source_id is None:
        return None
    row = (
        await session.execute(
            select(Project)
            .join(ReviewTask, ReviewTask.created_project_id == Project.id)
            .join(UploadBatch, UploadBatch.id == ReviewTask.batch_id)
            .where(
                UploadBatch.source_id == source_id,
                UploadBatch.origin_path == origin_path,
                Project.status != "archived",
            )
            .order_by(ReviewTask.reviewed_at.desc().nullslast(), Project.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    return row


async def approve_review_core(
    session: AsyncSession,
    review_id: uuid.UUID,
    *,
    actor_id: uuid.UUID | None = None,
    file_ids: list[uuid.UUID] | None = None,
    project_id: uuid.UUID | None = None,
    project_override: dict | None = None,
    auto: bool = False,
) -> dict:
    """批准单个批次入库（人工审核与自动直通入库共用）。

    核心事务：锁定建议单与原数据源库存 → SHA-256 去重 → 匹配或创建集合与成员
    → 分配版本 → 更新批次/审核单状态 → 入队索引任务。
    成功时本函数负责提交事务；业务校验失败抛 ReviewError。
    """
    review = await session.get(ReviewTask, review_id, with_for_update=True, populate_existing=True)
    if review is None:
        raise ReviewError(404, "审核单不存在")
    if review.status != "pending":
        raise ReviewError(409, "该审核单已处理")

    batch = await session.get(UploadBatch, review.batch_id)
    if batch is None:
        raise ReviewError(404, "上传批次不存在")
    await lock_source_inventory(session, batch.source_id)
    files = (
        await session.execute(
            select(FileAsset)
            .where(FileAsset.batch_id == review.batch_id, FileAsset.is_deleted.is_(False))
            .order_by(FileAsset.relative_path, FileAsset.id)
        )
    ).scalars().all()
    if not files:
        raise ReviewError(400, "批次内没有可入库的文件")

    # 扫描建议可能已过时。只在勾选的文件中选择代表，同批/跨批都以内容为准。
    chosen_ids = set(file_ids or [])
    if chosen_ids.difference(f.id for f in files):
        raise ReviewError(400, "选中的文件不属于该批次")
    chosen = [f for f in files if not chosen_ids or f.id in chosen_ids]
    known = await existing_files(session, batch.source_id, {f.sha256_hash for f in chosen})
    approved: list[FileAsset] = []
    duplicates = []
    for f in files:
        if chosen_ids and f.id not in chosen_ids:
            f.index_status = "SKIPPED"
            continue
        match = known.get(f.sha256_hash)
        if match is not None:
            f.index_status = "SKIPPED"
            f.error_msg = f"内容重复，已保留 {match.relative_path}"[:500]
            duplicates.append({
                "relative_path": f.relative_path,
                "existing_file_id": str(match.id),
                "existing_file_name": match.file_name,
                "existing_project_id": str(match.project_id) if match.project_id else None,
                "reason": "入库时确认内容相同，已跳过",
            })
            continue
        known[f.sha256_hash] = f
        approved.append(f)
    review.ai_suggestion = {**(review.ai_suggestion or {}), "duplicates": duplicates}

    # 解析目标集合：显式传入优先；否则沿用上传时指定的目标集合；都没有则按建议新建
    target_id = project_id
    from_suggestion = False
    if target_id is None and project_override is None:
        raw_target = (review.ai_suggestion or {}).get("target_project_id")
        if raw_target:
            try:
                target_id = uuid.UUID(str(raw_target))
                from_suggestion = True
            except ValueError:
                target_id = None

    # 全部重复时正常办结审核单，保留上传记录，不创建空集合。
    project: Project | None = None
    if approved and target_id is not None:
        project = await session.get(Project, target_id, with_for_update=True)
        if project is None and not from_suggestion:
            raise ReviewError(404, "目标集合不存在")
        if project is not None and project.status == "archived":
            raise ReviewError(409, "目标集合已归档，不能再加入文件")
        if project is None:
            target_id = None
    if approved and project is None:
        proposal = (review.ai_suggestion or {}).get("project_proposal") or {}
        override = project_override or {}
        project = Project(
            name=override.get("name") or proposal.get("name") or "未命名集合",
            competition=override.get("competition") or proposal.get("competition") or None,
            year=override.get("year") if override.get("year") is not None else proposal.get("year"),
            track=override.get("track") or proposal.get("track") or None,
            summary=override.get("summary") or proposal.get("summary") or None,
            tags=override.get("tags") if override.get("tags") is not None else proposal.get("tags") or [],
            status="draft",
            source="ai_generated",
            owner_id=review.submitted_by or actor_id,
        )
        session.add(project)
        await session.flush()
        member_user_id = review.submitted_by or actor_id
        if member_user_id is not None:
            session.add(
                ProjectMember(
                    project_id=project.id,
                    user_id=member_user_id,
                    member_role="owner",
                )
            )

    if project is not None:
        await assign_versions(session, project.id, approved)
        for f in approved:
            f.index_status = "PENDING"
            f.error_msg = None

    # 更新审核单与批次状态（直通入库同样保留 approved 审计记录）
    reviewer_id = actor_id or review.submitted_by
    review.status = "approved"
    review.approved_file_ids = [f.id for f in approved]
    review.created_project_id = project.id if project else None
    review.reviewed_by = reviewer_id
    review.reviewed_at = datetime.now(UTC)
    batch.status = "approved"
    batch.updated_at = datetime.now(UTC)

    # 入队索引任务：先 flush 让 project_id / index_status 对后续查询可见
    await session.flush()
    await enqueue_approved(session, approved)
    await session.commit()

    return {
        "project_id": str(project.id) if project else None,
        "project_name": project.name if project else None,
        "approved_count": len(approved),
        "approved_file_ids": [str(f.id) for f in approved],
        "skipped_count": len(files) - len(approved),
        "duplicate_count": len(duplicates),
        "duplicates": duplicates,
        "queued": len(approved),
        "auto_approved": auto,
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
