"""对比 2 到 3 个可见项目，技术维度引用当前检索版本，档案统计按逻辑文件计数。"""

from __future__ import annotations

import uuid
from collections import Counter, defaultdict

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.db import get_session
from app.core.lexical import normalize
from app.models.entities import DocumentChunk, FileAsset, Project, User
from app.services.file_versions import latest_version, source_scope
from app.services.permissions import allowed_source_ids
from app.services.project_evidence import citation, comparable_project, project_samples

router = APIRouter(prefix="/api/compare", tags=["compare"])
DOC_TYPES = {"code": "源码", "report": "报告", "rule": "说明与赛题", "ppt": "演示", "other": "其他"}
TECH_ROWS = {"method": "技术方案", "implementation": "源码实现", "result": "效果记录", "risk": "局限与风险"}


def _parse_ids(raw: str) -> list[uuid.UUID]:
    """去重后保留勾选顺序，避免重复列或查询额外项目。"""
    try:
        ids = list(dict.fromkeys(uuid.UUID(s.strip()) for s in raw.split(",") if s.strip()))
    except ValueError as exc:
        raise HTTPException(400, "项目 id 格式不正确") from exc
    if not 2 <= len(ids) <= 3:
        raise HTTPException(400, "请选择 2 到 3 个不同项目")
    return ids


async def _collect_projects(
    session: AsyncSession, selected: list[Project], allowed: list[str] | None
) -> list[dict]:
    """批量聚合文件、主要语言和代表文件路径，查询次数不随项目或类型数增加。"""
    ids = [p.id for p in selected]
    pid = FileAsset.project_id
    scope = (pid.in_(ids), latest_version(), source_scope(allowed))
    counts, sizes, languages = defaultdict(Counter), Counter(), defaultdict(Counter)
    for key, kind, lang, count, size in await session.execute(
        select(pid, FileAsset.doc_type, FileAsset.language, func.count(), func.sum(FileAsset.file_size))
        .where(*scope)
        .group_by(pid, FileAsset.doc_type, FileAsset.language)
    ):
        counts[key][kind] += count
        sizes[key] += int(size or 0)
        if kind == "code" and lang:
            languages[key][lang] += count
    chunks = dict(
        (
            await session.execute(
                select(pid, func.count())
                .select_from(DocumentChunk)
                .join(FileAsset, FileAsset.id == DocumentChunk.file_id)
                .where(
                    pid.in_(ids),
                    DocumentChunk.project_id == pid,
                    latest_version(ready=True),
                    source_scope(allowed),
                )
                .group_by(pid)
            )
        ).all()
    )
    paths = defaultdict(dict)
    representatives = (
        select(pid, FileAsset.doc_type, FileAsset.relative_path)
        .where(*scope)
        .distinct(pid, FileAsset.doc_type)
        .order_by(pid, FileAsset.doc_type, FileAsset.file_size.desc(), FileAsset.relative_path)
    )
    for key, kind, path in await session.execute(representatives):
        paths[key][kind] = path
    return [
        {
            "id": str(p.id),
            "name": p.name,
            "competition": p.competition,
            "year": p.year,
            "track": p.track,
            "status": p.status,
            "summary": p.summary,
            "tags": sorted(set(p.tags or [])),
            "created_at": p.created_at.isoformat() if p.created_at else None,
            "file_total": sum(counts[p.id].values()),
            "file_bytes": sizes[p.id],
            "file_counts": {kind: counts[p.id][kind] for kind in DOC_TYPES},
            "chunk_total": chunks.get(p.id, 0),
            "languages": sorted(languages[p.id], key=lambda lang: (-languages[p.id][lang], lang))[:3],
            "key_files": [paths[p.id][kind] for kind in DOC_TYPES if kind in paths[p.id]][:3],
        }
        for p in selected
    ]


def _build_rows(projects: list[dict], samples: dict) -> list[dict]:
    """区分已知差异和缺少证据，空值不代表方案缺陷。"""
    rows = []

    def add(key: str, label: str, values: list[str | None], sources: list | None = None) -> None:
        known = {normalize(" ".join(v.split())) for v in values if v}
        rows.append(
            {
                "key": key,
                "label": label,
                "values": [v or "暂无记录" for v in values],
                "diff": len(known) > 1,
                "incomplete": not all(values),
                "sources": sources,
            }
        )

    for key, label in TECH_ROWS.items():
        sources = []
        for index, project in enumerate(projects, 1):
            options = samples[project["id"]][key]
            sources.append(citation(*options[0], index) if options else None)
        add(key, label, [item["snippet"] if item else None for item in sources], sources)
    for key, label in (("year", "年份"), ("competition", "赛事"), ("track", "赛道")):
        add(key, label, [str(p[key]) if p[key] else None for p in projects])
    add("status", "归档状态", ["已归档" if p["status"] == "archived" else "整理中" for p in projects])
    add("tags", "技术标签", [" / ".join(p["tags"]) for p in projects])
    add("languages", "主要语言", [" / ".join(p["languages"]) for p in projects])
    add(
        "composition",
        "文件构成",
        [
            " · ".join(f"{label} {n}" for k, label in DOC_TYPES.items() if (n := p["file_counts"][k]))
            for p in projects
        ],
    )
    add("files", "文件总数", [f"{p['file_total']} 份" for p in projects])
    add("chunks", "检索分块", [f"{p['chunk_total']} 块" for p in projects])
    add("key_files", "代表文件", ["\n".join(p["key_files"]) for p in projects])
    add("summary", "项目摘要", [p["summary"] for p in projects])
    return rows


def _build_differences(projects: list[dict], rows: list[dict]) -> list[str]:
    """只描述来源中可逐项核对的差异，不根据数量、体积或指标单位推断优劣。"""
    notes = []
    for row in rows:
        if not row["diff"] or row["key"] in ("summary", "key_files", "chunks", "files"):
            continue
        if row["sources"]:
            evidence = [
                f"《{p['name']}》的 {src['file_name']} 记录了“{' '.join(src['snippet'].split())}”"
                for p, src in zip(projects, row["sources"])
                if src
            ]
            notes.append(f"{row['label']}的记录不同。" + "。".join(evidence) + "。")
        else:
            notes.append(
                row["label"]
                + "不同，"
                + "，".join(
                    f"《{p['name']}》为{v}" for p, v in zip(projects, row["values"]) if v != "暂无记录"
                )
                + "。"
            )
    return notes


@router.get("")
async def compare_projects(
    project_ids: str = Query(description="逗号分隔的 2 到 3 个项目 id", max_length=256),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """表头、原句和来源三者都按选择顺序排列。"""
    ids = _parse_ids(project_ids)
    allowed = await allowed_source_ids(session, user)
    rows = await session.scalars(select(Project).where(Project.id.in_(ids), comparable_project(allowed)))
    by_id = {p.id: p for p in rows}
    if len(by_id) != len(ids):
        raise HTTPException(404, "部分项目不存在或当前没有可见资料，请刷新列表")
    projects = await _collect_projects(session, [by_id[i] for i in ids], allowed)
    samples = await project_samples(session, [p["id"] for p in projects], allowed)
    table = _build_rows(projects, samples)
    return {"projects": projects, "rows": table, "differences": _build_differences(projects, table)}
