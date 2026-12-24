"""专题规划：按研究课题或工程需求筛选已有资料。集合推荐、可复用资料/源码和风险提示均保留逐条可复查的原句。"""

from __future__ import annotations

import re
from collections import Counter, defaultdict

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.lexical import match_word, normalize, terms
from app.models.entities import Project
from app.services.project_evidence import (
    citation,
    code_excerpt,
    comparable_project,
    passages,
    project_samples,
)
from app.services.retrieval import RetrievalHit, SearchFilters, hybrid_retrieve

MAX_SIMILAR_PROJECTS = 3
MAX_REUSABLE_ITEMS = 6
MAX_PITFALLS = 5
# 时间、交付格式和通用动词保留在清单中，不用于证明技术相似性。
_BOILERPLATE = re.compile(
    r"课题|题目|请设计|设计|请实现|实现|根据|基于|请使用|提出|采用|使用|利用|给定|"
    r"要求|需要|完成|构建|开发|输入|输出|给出|提交|完整|技术报告|报告|源码|代码|验收|文档|评分|数据集|"
    r"数据|系统|平台|算法|方案|模型|优化|进行|支持|提供|包括|格式|结果|以下|任务是|解决|并对|并用|并|用于|"
    r"调研|目标|业务|任务书"
)
_GENERIC = {
    "时间",
    "单位",
    "分析",
    "运行",
    "训练",
    "测试",
    "误差",
    "问题",
    "任务",
    "说明",
    "处理",
    "计算",
    "展示",
    "性能",
    "准确率",
    "速度",
    "耗时",
    "目标",
    "控制",
    "达到",
    "最高",
    "不得",
    "不超过",
    "ppt",
    "pptx",
    "pdf",
    "docx",
    "zip",
    "txt",
    "ms",
    "python",
    "java",
    "cpp",
    "from",
    "with",
    "for",
}
_REQUIREMENT = re.compile(
    r"至少|至多|不低于|不高于|不得|不超过|小于|大于|低于|高于|必须|禁止|验收|标准|指标|\d+\s*%"
)
_DELIVERY = re.compile(r"提交|交付|验收|演示|附件|格式")


def _topics(text: str) -> tuple[str, ...]:
    """从全文挑选技术词。保留标识符和靠后的要求，避免长需求前言占满检索词数。"""
    tokens = terms(_BOILERPLATE.sub(" ", text), limit=len(text))
    words = [w for w in tokens if w not in _GENERIC and not w[0].isdigit()]
    if len(words) > 20:
        # 高频术语优先，再均匀取样。只统计一次正文，防止超长输入逐词全表扫描。
        count = Counter(
            re.findall(r"[a-z_][a-z0-9_]*|[\u3400-\u9fff]+", normalize(_BOILERPLATE.sub(" ", text)))
        )
        important = sorted(words, key=lambda w: (count[w], w.isascii(), len(w)), reverse=True)[:10]
        words = list(dict.fromkeys(important + [words[round(i * (len(words) - 1) / 9)] for i in range(10)]))
    return tuple(words)


def _matched(words: tuple[str, ...], text: str) -> tuple[str, ...]:
    """只接受正文中的完整技术词或连续中文短语，不把路径和项目名当证据。"""
    body = normalize(text)
    matches = []
    for word in words:
        if match_word(word, body) == 1 and (word.isascii() or word in body or len(word) <= 5):
            matches.append(word)
        elif not word.isascii() and len(word) > 3:
            # 中文没有空格时从长到短找实际重合片段，至少连续三字。
            fragment = next(
                (
                    word[i : i + n]
                    for n in range(min(8, len(word) - 1), 2, -1)
                    for i in range(len(word) - n + 1)
                    if word[i : i + n] in body and word[i : i + n] not in _GENERIC
                ),
                None,
            )
            if fragment:
                matches.append(fragment)
    return tuple(dict.fromkeys(matches))


def _best_excerpt(hit: RetrievalHit, words: tuple[str, ...]) -> str:
    """定位到真实匹配的行或句子，长段只保留命中附近的连续上下文。"""
    if hit.doc_type == "code":
        return code_excerpt(hit, words)
    sentence = max(passages(hit), key=lambda s: len(_matched(words, s)), default="")
    if len(sentence) <= 200:
        return sentence
    body = normalize(sentence)
    first = min((body.index(w) for w in words if w in body), default=0)
    return sentence[max(first - 50, 0) : max(first - 50, 0) + 200]


async def _ranked_hits(session: AsyncSession, words: tuple[str, ...], allowed: list[str] | None):
    """一次混合检索后按集合聚合。长需求的要求可能由不同文档覆盖，逐段重新核对技术词。"""
    if not words or allowed == []:
        return []
    filters = SearchFilters(source_ids=allowed)
    hits = await hybrid_retrieve(session, " ".join(words), filters, limit=30, min_score=0)
    groups = defaultdict(list)
    for hit in hits:
        matched = _matched(words, hit.body)
        if not matched:
            continue
        quote = _best_excerpt(hit, matched)
        actual = _matched(words, quote)
        if not actual:
            continue
        # 单个宽泛短词不足以支撑整份长需求。强标识符和多项一致的原句优先。
        if len(actual) == 1 and len(actual[0]) == 2 and len(words) > 2:
            continue
        weight = sum(min(len(t), 6) for t in actual)
        groups[hit.project_id].append((weight, hit, quote, actual))
    for items in groups.values():
        items.sort(key=lambda row: (-row[0], -row[1].score, row[1].relative_path, row[1].start_line or 0))

    def rank(pid):
        items = groups[pid]
        coverage = len({word for _, _, _, matches in items for word in matches})
        return -coverage, -items[0][0], -items[0][1].score, pid

    return [(pid, groups[pid]) for pid in sorted(groups, key=rank)[:MAX_SIMILAR_PROJECTS]]


def _checklist(text: str, similar: list[dict], assets: list[dict], risks: list[dict]) -> list[dict]:
    """分开列出需求硬约束、历史参考和建议动作，避免把历史参数误作当前要求。"""
    sentences = list(dict.fromkeys(s.strip() for s in re.split(r"[\n。；;]", text) if s.strip()))
    criteria = [s for s in sentences if _REQUIREMENT.search(s) and len(s) <= 260][:5]
    delivery = [s for s in sentences if _DELIVERY.search(s) and len(s) <= 260][:4]
    reuse = [
        f"验证 {item['path']} 的 {item['symbol'] or item['line_range'] or '代码片段'} 能否处理当前需求样例。"
        for item in assets
        if item["doc_type"] == "code"
    ][:3]
    plan = [f"对照《{item['name']}》的原文，核对适用条件与当前需求的区别。" for item in similar[:2]]
    return [
        {
            "title": "核对需求与验收条件",
            "items": criteria or ["从需求描述确认输入、输出和验收指标，补齐未写明的约束。"],
        },
        {"title": "选择技术路线", "items": plan + ["先用一组样例跑通输入到输出，记录耗时和结果作为基线。"]},
        {"title": "验证可复用部分", "items": reuse or ["尚无匹配源码。先定义接口，用最小样例验证实现。"]},
        {
            "title": "安排实施与复盘",
            "items": ["明确数据、实现、测试和验收分工，预留一次完整演练。"]
            + [f"针对已有记录中的风险设计回归样例“{r['detail']}”" for r in risks[:2]],
        },
        {"title": "交付前复核", "items": delivery + ["按需求要求核对文件格式、命名、运行步骤和截止时间。"]},
    ]


async def build_strategy_plan(
    session: AsyncSession, problem_text: str, *, source_ids: list[str] | None = None
) -> dict:
    """没有匹配时仅返回需求清单。实际显示的每条历史摘录按首次出现顺序分配角标。"""
    text = problem_text.strip()
    groups = await _ranked_hits(session, _topics(text), source_ids)
    ids = [pid for pid, _ in groups]
    projects = {}
    if ids:
        rows = await session.scalars(
            select(Project).where(Project.id.in_(ids), comparable_project(source_ids))
        )
        projects = {str(p.id): p for p in rows}
    matched_files = {
        hit.file_id
        for pid, matches in groups
        if pid in projects
        for _, hit, _, _ in matches
        if hit.doc_type != "code"
    }
    samples = await project_samples(session, list(projects), source_ids, risk_file_ids=matched_files)
    similar, assets, risks = [], [], []
    refs: dict[tuple[str, str], dict] = {}

    def reference(hit: RetrievalHit, quote: str) -> dict:
        key = (hit.chunk_id, quote)
        if key not in refs:
            refs[key] = citation(hit, quote, len(refs) + 1)
        return refs[key]

    for pid, matches in groups:
        project = projects.get(pid)
        if project is None:
            continue
        _, best, excerpt, matched = matches[0]
        ref = reference(best, excerpt)
        only_code = all(hit.doc_type == "code" for _, hit, _, _ in matches)
        similar.append(
            {
                "project_id": pid,
                "name": project.name,
                "year": project.year,
                "track": project.track,
                "score": round(best.score, 3),
                "reason": ("仅源码命中" if only_code else "原文涉及") + "、".join(matched[:4]),
                "citation_index": ref["index"],
            }
        )
        # 历史复盘通常位于单独小节，优先选中命中文档的风险，标明真实出处。
        for hit, quote in samples[pid]["risk"]:
            if any(item["detail"] == quote for item in risks):
                continue
            if len(risks) >= MAX_PITFALLS or sum(item["project_id"] == pid for item in risks) >= 3:
                break
            ref = reference(hit, quote)
            risks.append(
                {
                    "title": hit.section_path or hit.file_name,
                    "detail": quote,
                    "project_id": pid,
                    "source": f"{project.name} · {hit.file_name}",
                    "citation_index": ref["index"],
                }
            )

    # 只在入选集合中取候选，先按源码、再按不同集合轮流展示，避免一个集合挤满列表。
    pool = [
        (hit.doc_type != "code", not hit.symbol_name, rank, order, hit, quote)
        for order, (pid, matches) in enumerate(groups)
        if pid in projects
        for rank, (_, hit, quote, _) in enumerate(matches)
    ]
    seen = set()
    for _, _, _, _, hit, quote in sorted(pool):
        key = (hit.file_hash or hit.file_id, hit.symbol_name if hit.doc_type == "code" else None)
        if key in seen:
            continue
        seen.add(key)
        ref = reference(hit, quote)
        location = ref["line_range"] or (
            f"第 {ref['page_start'] or ref['page_num']} 页" if ref["page_start"] or ref["page_num"] else None
        )
        assets.append(
            {
                "project": hit.project_name,
                "project_id": hit.project_id,
                "path": hit.relative_path,
                "doc_type": hit.doc_type,
                "symbol": hit.symbol_name,
                "line_range": location,
                "chunk_id": hit.chunk_id,
                "snippet": quote,
                "score": ref["score"],
                "citation_index": ref["index"],
            }
        )
        if len(assets) == MAX_REUSABLE_ITEMS:
            break
    summary = re.sub(r"\s+", " ", text)
    return {
        "problem_summary": summary[:160] + ("…" if len(summary) > 160 else ""),
        "warnings": [],
        "similar_projects": similar,
        "reusable": assets,
        "pitfalls": risks,
        "checklist": _checklist(text, similar, assets, risks),
        "citations": list(refs.values()),
    }
