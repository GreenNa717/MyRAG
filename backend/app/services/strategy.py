"""备赛军师：根据新赛题生成《备赛开局清单》。

输入是一段赛题文字（粘贴或上传文件解析后的正文），输出固定包含四块：
  1. 最相似往届项目（含理由）
  2. 可复用代码 / 报告片段（含引用角标）
  3. 往年避坑指南（数据检查 + 历史报告里的原话）
  4. 分阶段的行动清单

检索直接复用 `retrieval.hybrid_retrieve`，因此和问答页看到的是同一批资料；
检索完全没命中时退回到「最近归档项目」，保证清单永远有内容可看。
所有结论都是确定性的规则生成，不依赖模型，mock 阶段也能演示。
"""

from __future__ import annotations

import re

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.entities import DocumentChunk, FileAsset, Project
from app.services.file_versions import latest_version, source_scope
from app.services.retrieval import RetrievalHit, SearchFilters, hybrid_retrieve

# 推荐的项目数量上限
MAX_SIMILAR_PROJECTS = 3
# 可复用片段上限
MAX_REUSABLE_ITEMS = 6
# 避坑条目上限
MAX_PITFALLS = 5

# 报告里出现这些词，认为这一句可能在讲问题或风险
PITFALL_RE = re.compile(r"注意|问题|失败|坑|教训|不足|改进|风险|缺陷|误差|局限", re.IGNORECASE)
# 中文句子切分（够用即可，不追求完整分词）
_SENTENCE_RE = re.compile(r"[^。；;\n]+[。；;]?")


def _body_of(hit: RetrievalHit) -> str:
    """去掉上下文头，只留片段正文。"""
    return hit.content.split("-" * 40, 1)[-1].strip()


async def _profile_projects(session: AsyncSession, project_ids: list[str], source_ids: list[str] | None) -> dict[str, dict]:
    """批量取项目的资料构成，用于生成理由与避坑条目。

    返回 {project_id: {files, by_type, failed, chunks, code_files}}。
    """
    if not project_ids:
        return {}

    file_rows = (
        await session.execute(
            select(FileAsset.project_id, FileAsset.doc_type, func.count(FileAsset.id))
            .where(FileAsset.project_id.in_(project_ids), latest_version(), source_scope(source_ids))
            .group_by(FileAsset.project_id, FileAsset.doc_type)
        )
    ).all()
    failed_rows = (
        await session.execute(
            select(FileAsset.project_id, func.count(FileAsset.id))
            .where(
                FileAsset.project_id.in_(project_ids),
                latest_version(), source_scope(source_ids),
                FileAsset.index_status == "FAILED",
            )
            .group_by(FileAsset.project_id)
        )
    ).all()
    chunk_rows = (
        await session.execute(
            select(DocumentChunk.project_id, func.count(DocumentChunk.id))
            .join(FileAsset, FileAsset.id == DocumentChunk.file_id)
            .where(DocumentChunk.project_id.in_(project_ids), latest_version(ready=True), source_scope(source_ids))
            .group_by(DocumentChunk.project_id)
        )
    ).all()

    profiles: dict[str, dict] = {
        pid: {"files": 0, "by_type": {}, "failed": 0, "chunks": 0} for pid in project_ids
    }
    for pid, doc_type, count in file_rows:
        key = str(pid)
        if key in profiles:
            profiles[key]["by_type"][doc_type] = count
            profiles[key]["files"] += count
    for pid, count in failed_rows:
        key = str(pid)
        if key in profiles:
            profiles[key]["failed"] = count
    for pid, count in chunk_rows:
        key = str(pid)
        if key in profiles:
            profiles[key]["chunks"] = count
    return profiles


def _similar_from_hits(hits: list[RetrievalHit], projects: dict[str, Project]) -> list[dict]:
    """把命中按项目聚合，按最高分排序。"""
    best: dict[str, dict] = {}
    for hit in hits:
        item = best.get(hit.project_id)
        if item is None:
            best[hit.project_id] = {
                "project_id": hit.project_id,
                "name": hit.project_name,
                "score": hit.score,
                "paths": [hit.relative_path],
                "symbols": [hit.symbol_name] if hit.symbol_name else [],
            }
        else:
            item["score"] = max(item["score"], hit.score)
            if hit.relative_path not in item["paths"]:
                item["paths"].append(hit.relative_path)
            if hit.symbol_name and hit.symbol_name not in item["symbols"]:
                item["symbols"].append(hit.symbol_name)

    ranked = sorted(best.values(), key=lambda item: item["score"], reverse=True)
    result: list[dict] = []
    for item in ranked[:MAX_SIMILAR_PROJECTS]:
        project = projects.get(item["project_id"])
        reasons = [f"命中 {len(item['paths'])} 份文件"]
        if item["symbols"]:
            reasons.append(f"相关代码/章节：{'、'.join(item['symbols'][:3])}")
        if project and project.tags:
            reasons.append(f"技术标签：{'、'.join(list(project.tags)[:3])}")
        result.append(
            {
                "project_id": item["project_id"],
                "name": item["name"],
                "year": project.year if project else None,
                "track": project.track if project else None,
                "score": round(item["score"], 3),
                "reason": "；".join(reasons),
            }
        )
    return result


async def _fallback_projects(session: AsyncSession) -> list[dict]:
    """检索完全没命中时的兜底：按年份/创建时间取最近的几个可检索项目。"""
    rows = (
        await session.execute(
            select(Project)
            .where(Project.status.in_(("draft", "archived")))
            .order_by(Project.year.desc().nullslast(), Project.created_at.desc())
            .limit(MAX_SIMILAR_PROJECTS)
        )
    ).scalars().all()

    return [
        {
            "project_id": str(project.id),
            "name": project.name,
            "year": project.year,
            "track": project.track,
            "score": 0.0,
            "reason": "本次赛题没有命中已有资料，先按最近整理的同类项目推荐，仅供参考。",
        }
        for project in rows
    ]


def _reusable_from_hits(hits: list[RetrievalHit]) -> list[dict]:
    """优先给代码片段，其次给报告/赛题片段。"""
    ordered = sorted(
        hits,
        key=lambda hit: (0 if hit.doc_type == "code" else 1, -hit.score),
    )
    result: list[dict] = []
    for hit in ordered[:MAX_REUSABLE_ITEMS]:
        body = _body_of(hit)
        result.append(
            {
                "project": hit.project_name,
                "path": hit.relative_path,
                "doc_type": hit.doc_type,
                "symbol": hit.symbol_name,
                "line_range": (
                    f"L{hit.start_line}-L{hit.end_line}"
                    if hit.start_line and hit.end_line
                    else (f"第{hit.page_num}页" if hit.page_num else None)
                ),
                "chunk_id": hit.chunk_id,
                "snippet": body[:180] + ("…" if len(body) > 180 else ""),
                "score": round(hit.score, 3),
            }
        )
    return result


async def _reusable_fallback(
    session: AsyncSession, project_ids: list[str], source_ids: list[str] | None
) -> list[dict]:
    """没有命中时，直接从推荐项目里挑几段代码，保证清单不空。"""
    if not project_ids:
        return []
    rows = (
        await session.execute(
            select(DocumentChunk, Project.name, FileAsset.relative_path)
            .join(Project, Project.id == DocumentChunk.project_id)
            .join(FileAsset, FileAsset.id == DocumentChunk.file_id)
            .where(
                DocumentChunk.project_id.in_(project_ids),
                DocumentChunk.doc_type == "code",
                latest_version(ready=True), source_scope(source_ids),
            )
            .order_by(DocumentChunk.project_id, DocumentChunk.chunk_index)
            .limit(MAX_REUSABLE_ITEMS)
        )
    ).all()

    result: list[dict] = []
    for chunk, project_name, relative_path in rows:
        body = chunk.content.split("-" * 40, 1)[-1].strip()
        result.append(
            {
                "project": project_name,
                "path": relative_path,
                "doc_type": "code",
                "symbol": chunk.symbol_name,
                "line_range": (
                    f"L{chunk.start_line}-L{chunk.end_line}"
                    if chunk.start_line and chunk.end_line
                    else None
                ),
                "chunk_id": str(chunk.id),
                "snippet": body[:180] + ("…" if len(body) > 180 else ""),
                "score": 0.0,
            }
        )
    return result


def _pitfalls_from_hits(hits: list[RetrievalHit]) -> list[dict]:
    """从命中的报告/文档里抽一句「像在讲坑」的原话。"""
    result: list[dict] = []
    for hit in hits:
        if hit.doc_type == "code":
            continue
        for sentence in _SENTENCE_RE.findall(_body_of(hit)):
            text = sentence.strip()
            if 10 <= len(text) <= 120 and PITFALL_RE.search(text):
                result.append(
                    {
                        "title": hit.symbol_name or hit.file_name,
                        "detail": text,
                        "source": f"{hit.project_name} · {hit.relative_path}",
                    }
                )
                break  # 每条命中只取一句，避免清单被同一份报告刷屏
        if len(result) >= MAX_PITFALLS:
            break
    return result


def _pitfalls_from_data(
    similar: list[dict], profiles: dict[str, dict]
) -> list[dict]:
    """用资料现状反推可能踩的坑：缺报告、索引失败、无分块等。"""
    result: list[dict] = []
    for item in similar:
        profile = profiles.get(item["project_id"])
        if not profile:
            continue
        name = item["name"]

        if profile["failed"]:
            result.append(
                {
                    "title": f"{name} 有 {profile['failed']} 个文件索引失败",
                    "detail": "说明当年资料存在加密 PDF、旧版 Office 或损坏文件；复用前先确认原件能打开。",
                    "source": name,
                }
            )
        if profile["by_type"].get("report", 0) == 0:
            result.append(
                {
                    "title": f"{name} 没有技术报告",
                    "detail": "设计思路只能从代码反推，答辩前需要自己补写方案说明，别照抄代码却讲不清原理。",
                    "source": name,
                }
            )
        if profile["by_type"].get("rule", 0) == 0:
            result.append(
                {
                    "title": f"{name} 没有入库赛题原件",
                    "detail": "缺少原始题面，容易把当年方案套到不一样的评分点上；建议先补一份赛题说明。",
                    "source": name,
                }
            )
        if profile["chunks"] == 0 and profile["files"] > 0:
            result.append(
                {
                    "title": f"{name} 有文件但没有检索分块",
                    "detail": "文件可能还在待审或解析阶段，问答引用不到；先在项目详情里重跑索引。",
                    "source": name,
                }
            )
    return result


def _dedupe_pitfalls(items: list[dict]) -> list[dict]:
    """按 title 去重并截断，保证清单不重复。"""
    seen: set[str] = set()
    result: list[dict] = []
    for item in items:
        key = item["title"]
        if key in seen:
            continue
        seen.add(key)
        result.append(item)
        if len(result) >= MAX_PITFALLS:
            break
    return result


def _build_checklist(
    problem_text: str,
    similar: list[dict],
    reusable: list[dict],
    pitfalls: list[dict],
) -> list[dict]:
    """生成分阶段行动清单。

    清单只依赖前面三段的结构化结论，因此新增推荐逻辑时这里会自动变丰富。
    """
    code_items = [item for item in reusable if item["doc_type"] == "code"]
    doc_items = [item for item in reusable if item["doc_type"] != "code"]

    # ① 赛题拆解
    understand = [
        "把赛题拆成「输入 / 输出 / 评分点」三列，先写清哪些是硬性指标。",
        f"赛题正文约 {len(problem_text)} 字，先通读两遍再决定技术路线，避免做到一半才发现方向不对。",
    ]
    if similar:
        understand.append(
            f"对照《{similar[0]['name']}》的当年做法，判断哪些指标可以沿用。"
        )
    if doc_items:
        understand.append(f"先读 {len(doc_items)} 段历史赛题/报告片段，确认评分口径。")

    # ② 可复用资产
    reuse_items: list[str] = []
    if code_items:
        reuse_items.append(
            f"直接复用 {len(code_items)} 段代码："
            + "、".join(f"{item['path']}" for item in code_items[:3])
        )
    for item in code_items[:3]:
        reuse_items.append(
            f"{item['project']} · {item['path']}"
            + (f"（{item['symbol']}）" if item["symbol"] else "")
            + " 可作为起点改写。"
        )
    if not reuse_items:
        reuse_items.append("暂无高置信度可复用代码，建议从零搭骨架，边写边补文档。")

    # ③ 技术方案
    techniques: list[str] = []
    for item in similar[:2]:
        detail = f"参考《{item['name']}》"
        if item["track"]:
            detail += f"（{item['track']}）"
        techniques.append(detail + f" 的整体架构，命中依据：{item['reason']}。")
    techniques.append("先跑通最小闭环（读数据 → 出结果 → 可演示），再补优化，别一开始就追求满分方案。")

    # ④ 分工与节奏
    plan = [
        "第 1 步：搭环境与目录结构，明确谁负责数据、算法、界面、文档。",
        "第 2 步：复用历史模块跑通主干，每天留出固定时间做联调。",
        "第 3 步：留出至少一轮完整演练，按评分点逐条自查。",
    ]

    # ⑤ 交付物与避坑
    delivery = [f"必查：{item['title']}。" for item in pitfalls[:3]]
    delivery.append("交付物至少包含：可运行代码、技术报告、答辩 PPT、赛题原件存档。")
    delivery.append("代码提交前跑一遍项目自身的测试，避免演示现场因环境问题翻车。")

    return [
        {"title": "① 赛题理解", "items": understand},
        {"title": "② 可复用资产", "items": reuse_items},
        {"title": "③ 技术方案", "items": techniques},
        {"title": "④ 分工与节奏", "items": plan},
        {"title": "⑤ 交付物与避坑", "items": delivery},
    ]


def summarize_problem(problem_text: str) -> str:
    """把赛题正文压成一句摘要，用于页面顶部展示。"""
    collapsed = re.sub(r"\s+", " ", problem_text).strip()
    return collapsed[:120] + ("…" if len(collapsed) > 120 else "")


async def build_strategy_plan(
    session: AsyncSession, problem_text: str, *, source_ids: list[str] | None = None
) -> dict:
    """生成《备赛开局清单》。这是本模块唯一对外入口。

    source_ids 为当前用户可见的数据源；None 表示不限制（管理员）。
    """
    text = problem_text.strip()

    # 1) 混合检索，尽量从真实资料里找依据
    hits = await hybrid_retrieve(session, text, SearchFilters(source_ids=source_ids))

    # 2) 相似项目
    project_ids = [hit.project_id for hit in hits]
    projects: dict[str, Project] = {}
    if project_ids:
        rows = (
            await session.execute(select(Project).where(Project.id.in_(set(project_ids))))
        ).scalars().all()
        projects = {str(project.id): project for project in rows}

    similar = _similar_from_hits(hits, projects) if hits else []
    if not similar:
        similar = await _fallback_projects(session)

    # 3) 可复用片段
    reusable = _reusable_from_hits(hits) if hits else []
    if not reusable:
        reusable = await _reusable_fallback(
            session, [item["project_id"] for item in similar], source_ids
        )

    # 4) 避坑指南：资料现状 + 报告原话
    profiles = await _profile_projects(session, [item["project_id"] for item in similar], source_ids)
    pitfalls = _dedupe_pitfalls(
        _pitfalls_from_data(similar, profiles) + _pitfalls_from_hits(hits)
    )
    if not pitfalls:
        pitfalls = [
            {
                "title": "历史资料不足以给出具体避坑点",
                "detail": "建议先投递近两届的报告与赛题原件，军师才能按真实案例给建议。",
                "source": None,
            }
        ]

    # 5) 行动清单
    checklist = _build_checklist(text, similar, reusable, pitfalls)

    # 6) 引用角标：与问答页共用同一套结构
    citations = [hit.to_citation(index) for index, hit in enumerate(hits, start=1)]

    return {
        "problem_summary": summarize_problem(text),
        "similar_projects": similar,
        "reusable": reusable,
        "pitfalls": pitfalls,
        "checklist": checklist,
        "citations": citations,
    }
