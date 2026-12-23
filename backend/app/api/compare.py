"""多项目横向对比。

GET /api/compare?project_ids=a,b,c

输出三段内容：
  * projects —— 每个项目的原始素材（卡片、文件构成、语言、关键文件）；
  * rows     —— 已经排好序的对比维度行，前端只负责渲染表格，不写死列；
  * differences —— 从数据里自动总结的差异点，一句话一条。

这样设计的原因：对比维度后续一定会增加（比如「是否含答辩 PPT」），
新增维度只需在 `_build_rows` 里加一行，前端表格自动多出一行。
"""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.db import get_session
from app.models.entities import DocumentChunk, FileAsset, Project, User
from app.services.file_versions import latest_version, source_scope
from app.services.permissions import allowed_source_ids

router = APIRouter(prefix="/api/compare", tags=["compare"])

# 一次最多对比多少个项目，超过就提示分批
MAX_COMPARE_PROJECTS = 3

# doc_type 的展示顺序与中文名
DOC_TYPE_ORDER: tuple[tuple[str, str], ...] = (
    ("code", "源码"),
    ("report", "报告"),
    ("rule", "赛题"),
    ("ppt", "演示"),
    ("other", "其他"),
)


def _parse_ids(raw: str) -> list[uuid.UUID]:
    """解析逗号分隔的项目 id，顺带去重与校验格式。"""
    try:
        ids = [uuid.UUID(item.strip()) for item in raw.split(",") if item.strip()]
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "项目 id 格式不正确") from exc

    unique: list[uuid.UUID] = []
    for item in ids:
        if item not in unique:
            unique.append(item)
    if len(unique) < 2:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "至少选择 2 个项目才能对比")
    if len(unique) > MAX_COMPARE_PROJECTS:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, f"一次最多对比 {MAX_COMPARE_PROJECTS} 个项目"
        )
    return unique


async def _collect_project(
    session: AsyncSession, project: Project, allowed: list[str] | None = None
) -> dict:
    """收集单个项目参与对比的全部素材。"""
    # 文件构成：一次 group by 拿到各类型数量与体积
    file_rows = (
        await session.execute(
            select(
                FileAsset.doc_type,
                func.count(FileAsset.id),
                func.coalesce(func.sum(FileAsset.file_size), 0),
            )
            .where(FileAsset.project_id == project.id, latest_version(), source_scope(allowed))
            .group_by(FileAsset.doc_type)
        )
    ).all()
    file_counts = {doc_type: count for doc_type, count, _ in file_rows}
    file_bytes = {doc_type: int(size or 0) for doc_type, _, size in file_rows}
    file_total = sum(file_counts.values())

    chunk_total = (
        await session.execute(
            select(func.count(DocumentChunk.id))
            .join(FileAsset, FileAsset.id == DocumentChunk.file_id)
            .where(DocumentChunk.project_id == project.id, latest_version(ready=True), source_scope(allowed))
        )
    ).scalar_one()

    # 主要语言：按文件数排序取前三
    language_rows = (
        await session.execute(
            select(FileAsset.language, func.count(FileAsset.id))
            .where(
                FileAsset.project_id == project.id,
                latest_version(), source_scope(allowed),
                FileAsset.language.is_not(None),
            )
            .group_by(FileAsset.language)
            .order_by(func.count(FileAsset.id).desc())
            .limit(3)
        )
    ).all()
    languages = [language for language, _ in language_rows]

    # 关键文件：每类各取体积最大的一个，最多三个
    key_files: list[str] = []
    for doc_type, _label in DOC_TYPE_ORDER:
        row = (
            await session.execute(
                select(FileAsset.relative_path)
                .where(
                    FileAsset.project_id == project.id,
                    latest_version(), source_scope(allowed),
                    FileAsset.doc_type == doc_type,
                )
                .order_by(FileAsset.file_size.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if row:
            key_files.append(row)
        if len(key_files) >= 3:
            break

    return {
        "id": str(project.id),
        "name": project.name,
        "competition": project.competition,
        "year": project.year,
        "track": project.track,
        "status": project.status,
        "summary": project.summary,
        "tags": list(project.tags or []),
        "created_at": project.created_at.isoformat() if project.created_at else None,
        "file_total": file_total,
        "file_counts": {doc_type: file_counts.get(doc_type, 0) for doc_type, _ in DOC_TYPE_ORDER},
        "file_bytes": sum(file_bytes.values()),
        "chunk_total": chunk_total,
        "languages": languages,
        "key_files": key_files,
    }


def _join(values: list[str], empty: str = "—") -> str:
    """把一组值拼成一行文本，全空时给占位符。"""
    return " / ".join(item for item in values if item) or empty


def _build_rows(projects: list[dict]) -> list[dict]:
    """把素材压成表格行。values 的下标与 projects 一一对应。"""
    rows: list[dict] = []

    def add(key: str, label: str, values: list[str]) -> None:
        rows.append(
            {
                "key": key,
                "label": label,
                "values": values,
                "diff": len(set(values)) > 1,
            }
        )

    add("year", "年份", [str(p["year"]) if p["year"] else "—" for p in projects])
    add("competition", "赛事", [p["competition"] or "—" for p in projects])
    add("track", "赛道", [p["track"] or "—" for p in projects])
    add(
        "status",
        "归档状态",
        [
            {"draft": "整理中", "archived": "已归档", "pending_review": "待审核"}.get(
                p["status"], p["status"]
            )
            for p in projects
        ],
    )
    add(
        "tags",
        "技术标签",
        [_join(p["tags"]) for p in projects],
    )
    add(
        "composition",
        "文件构成",
        [
            " · ".join(
                f"{label} {p['file_counts'].get(doc_type, 0)}"
                for doc_type, label in DOC_TYPE_ORDER
                if p["file_counts"].get(doc_type, 0)
            )
            or "—"
            for p in projects
        ],
    )
    add("files", "文件总数", [f"{p['file_total']} 份" for p in projects])
    add("chunks", "检索分块", [f"{p['chunk_total']} 块" for p in projects])
    add(
        "languages",
        "主要语言",
        [_join(p["languages"], "无源码") for p in projects],
    )
    add(
        "key_files",
        "关键文件",
        ["\n".join(p["key_files"]) or "—" for p in projects],
    )
    add(
        "summary",
        "项目摘要",
        [(p["summary"] or "暂无摘要")[:160] for p in projects],
    )
    return rows


def _build_differences(projects: list[dict]) -> list[str]:
    """从数据里总结差异点，每条一句中文。

    规则全部是确定性的，不依赖模型，方便在 mock 模式下演示与单测。
    """
    notes: list[str] = []

    years = [p["year"] for p in projects if p["year"]]
    if len(set(years)) > 1:
        notes.append(f"年份跨度从 {min(years)} 到 {max(years)}，可以看技术方案的迭代脉络。")

    tag_sets = [set(p["tags"]) for p in projects]
    common = set.intersection(*tag_sets) if tag_sets else set()
    union = set.union(*tag_sets) if tag_sets else set()
    if common:
        notes.append(f"共同技术标签：{'、'.join(sorted(common))}，说明是同类题型的常规解法。")
    unique_tags = union - common
    if unique_tags:
        notes.append(f"差异化标签：{'、'.join(sorted(unique_tags))}，对比时重点看这几块实现。")

    code_counts = [(p["name"], p["file_counts"].get("code", 0)) for p in projects]
    max_code = max(code_counts, key=lambda item: item[1])
    if max_code[1] > 0:
        notes.append(f"源码最完整的是《{max_code[0]}》，共 {max_code[1]} 个代码文件，最适合直接借鉴。")

    missing_report = [p["name"] for p in projects if p["file_counts"].get("report", 0) == 0]
    if missing_report:
        notes.append(
            f"《{'、'.join(missing_report)}》没有入库技术报告，只能从代码反推设计思路。"
        )

    empty_chunks = [p["name"] for p in projects if p["chunk_total"] == 0]
    if empty_chunks:
        notes.append(f"《{'、'.join(empty_chunks)}》尚无检索分块，问答时引用不到内容。")

    sizes = [(p["name"], p["file_bytes"]) for p in projects]
    if len({size for _, size in sizes}) > 1:
        biggest = max(sizes, key=lambda item: item[1])
        notes.append(f"资料体积最大的是《{biggest[0]}》，附件与素材更丰富。")

    if not notes:
        notes.append("两个项目在年份、赛道与资料构成上高度接近，可以视为同一套方案的迭代版本。")
    return notes


@router.get("")
async def compare_projects(
    project_ids: str = Query(description="逗号分隔的 2~3 个项目 id"),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """返回结构化对比结果。"""
    ids = _parse_ids(project_ids)
    rows = (
        await session.execute(select(Project).where(Project.id.in_(ids)))
    ).scalars().all()
    by_id = {project.id: project for project in rows}

    missing = [str(item) for item in ids if item not in by_id]
    if missing:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"项目不存在：{', '.join(missing)}")

    # 按用户选择的顺序输出，表格列顺序才稳定
    allowed = await allowed_source_ids(session, user)
    projects = [await _collect_project(session, by_id[item], allowed) for item in ids]
    return {
        "projects": projects,
        "rows": _build_rows(projects),
        "differences": _build_differences(projects),
    }
