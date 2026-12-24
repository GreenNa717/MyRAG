"""对话上下文只用于消除指代。本次回答的依据仍须从当前可检索的原文中取得。"""

from __future__ import annotations

import re
import uuid
from dataclasses import dataclass, field, replace

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.lexical import normalize, terms
from app.models.entities import ChatMessage
from app.services.retrieval import RetrievalHit, SearchFilters, matching_projects, visible_chunks

HISTORY_TURNS = 4
_AMBIGUOUS_PROJECT = "上一轮涉及多个集合，请指定集合名或引用编号。"
_AMBIGUOUS_CITATION = "请指定上一轮的一条引用编号，以便核对原文。"
_MISSING_CITATION = "上一轮没有这个引用编号，请核对后再问。"
_REFERENCE = re.compile(
    r"(?<!其)它|上述|前面|上面|刚才|上次|上文|前者|后者|这[个段份种项些套]|那[个段份种些套]|"
    r"该(?:项目|集合|方案|算法|函数|模型|文件|代码|方法)|^那.+呢[?？]?$"
)
_CONTINUE = re.compile(
    r"(?:能|请|可以)?(?:继续|展开|详细|再说|再讲|再解释|还有|具体点|再详细|然后|换个说法|举个例子)"
    r"(?:介绍|说明|一点|一下|下去|[讲说吗呢吧？?。!！ ])*"
)
_YEAR = re.compile(r"(?<!\d)(20\d{2})(?=\s*(?:年|届|级|版|期|卷|度))")
# 通用编号标签识别：可选的年份前缀 + 最多 4 个汉字 + A-H 题 / 第 X 套（份/章/部分）
_LABEL = re.compile(
    r"(?:20\d{2}\s*年?\s*)?[\u3400-\u9fff]{0,4}\s*(?:[a-h]\s*题|第[一二三四五六七八九十\d]+(?:套|份|章|部分))"
)
_REF_NUMBER = re.compile(r"(?<![a-zA-Z0-9_)])\[(\d{1,4})\]")
_POSITION = re.compile(r"前者|后者")
_SHORT_DETAIL = re.compile(
    r"^(?:那|还有)?(?:平均|单次|实际|运行|时间|空间)?"
    r"(?:耗时|复杂度|阈值|分辨率|准确率|召回率|速度|性能|原理|缺点|优点|实现方式|训练数据|满分|请求方式|请求方法)"
)


@dataclass(slots=True)
class Turn:
    question: str
    answer: str
    sources: list[RetrievalHit]
    excerpts: list[str]


@dataclass(slots=True)
class Question:
    query: str
    rewritten: str
    focus: str
    filters: SearchFilters
    history: list[Turn] = field(default_factory=list)
    clarification: str = ""
    # 用户点名某一条历史引用时，只能用重新查到的该分块，不用同项目其他文件替代。
    pinned: RetrievalHit | None = None
    previous_excerpt: str = ""
    expand: bool = False


def citation_ids(message: ChatMessage) -> list[uuid.UUID]:
    """旧消息可能保留已删除分块或格式不完整的引用，不能据此补全问题。"""
    try:
        return [uuid.UUID(c["chunk_id"]) for c in message.citations or []]
    except (ValueError, KeyError, TypeError, AttributeError):
        return []


async def _recent_turns(session: AsyncSession, sid: uuid.UUID, filters: SearchFilters) -> list[Turn]:
    # 只配对相邻的一问一答。中途取消、拒答以及引用已失效的回答不参与改写。
    rows = (await session.scalars(
        select(ChatMessage).where(ChatMessage.session_id == sid)
        .order_by(ChatMessage.created_at.desc(), ChatMessage.id.desc()).limit((HISTORY_TURNS + 1) * 2)
    )).all()
    pairs = []
    for a, q in zip(rows[::2], rows[1::2]):
        if a.role != "assistant" or q.role != "user":
            # 取消生成后可能只剩用户消息，不能越过它接续更早的话题。
            break
        # 只允许跳过紧邻的一次编号澄清，让用户能够按提示修正编号。普通拒答仍中止回溯。
        if a is rows[0] and not a.citations and a.content in {_AMBIGUOUS_PROJECT, _AMBIGUOUS_CITATION, _MISSING_CITATION}:
            continue
        pairs.append((q, a, citation_ids(a)))
        if len(pairs) == HISTORY_TURNS:
            break
    ids = list({cid for _, _, refs in pairs for cid in refs})
    live = await visible_chunks(session, ids, filters)
    turns = []
    for q, a, refs in pairs:
        if not refs or any(str(cid) not in live for cid in refs):
            # 无权读取上一轮资料时，不把“它”重新解释成更早的另一份资料。
            break
        sources = [live[str(cid)] for cid in refs]
        excerpts = [ref.get("snippet", "") for ref in a.citations]
        turns.append(Turn(q.content[:320], _REF_NUMBER.sub("", a.content)[:600], sources, excerpts))
    return turns[::-1]


def _project_alias(query: str, name: str) -> str:
    # 目录名常包含年份、编号和题号。只用完整名称或分隔出的连续名称认定集合。
    name = normalize(name)
    aliases = [name, *re.split(r"[\W_]+", _LABEL.sub(" ", name))]
    return max((a for a in aliases if len(a) >= 3 and a in query and not a.isdigit()), key=len, default="")


def _focus(text: str) -> str:
    """抽出本轮要核实的细节，避免上一轮的高分项目名掩盖新问题。"""
    text = _POSITION.sub(" ", _REF_NUMBER.sub(" ", text))
    text = re.sub(r"(?:该|这个|那个|上述|这段|那段|这份)(?:项目|算法|模型|函数|方案|代码|报告|文件)", " ", text)
    text = re.sub(r"(?:请问|请(?!求)|那么|再问一下|还有|具体|详细|关于|介绍一下|帮我总结一下|解释一下|引用)", " ", text)
    text = re.sub(r"(?:核心区别|区别|差异|不同|用途|作用|原理|用法|注意事项|优缺点|优点|缺点|对比|比较|概述|梳理|汇总|有什么|做什么|干什么|能做什么)", " ", text)
    text = re.sub(r"^那", "", text)
    text = re.sub(r"(?:技术报告|源码|代码|报告|文档|方案)(?:中|里)的?", " ", text)
    text = re.sub(r"(?:时间|算法)?复杂度", " 复杂度", text)
    text = re.sub(r"(?<=率)(?:提高|提升|上升|增加|降低|下降)", " ", text)
    text = re.sub(r"(?:终止|停止)搜索", "终止", text)
    text = re.sub(r"(?:需要|应该|应当|必须)(?=创建|新建|提交|打开)", " ", text)
    text = re.sub(r"(?:项目|集合)?文件(?:名(?:称)?|叫什么)", " 文件 ", text)
    text = re.sub(r"(第[一二三四五六七八九十\d]+(?:套|份|章|册|期|部分))", r" \1 ", text)
    text = re.sub(r"(?:由)?几名", " ", text)
    text = re.sub(r"(?:单张图?片?|图片单张)(?:推理)?(?:需要|花费)?(?=多少毫秒)", "单张 ", text)
    text = re.sub(r"(?:需要|分别|大约|大概)?(?:是多少|有多少|为多少|要多久|多久|多长时间|有几个|有多大)(?:张图片|张图)?", " ", text)
    text = re.sub(r"是?(?:怎么|如何)(?:做|实现|处理|计算|解决|避免|进行)?", " ", text)
    text = re.sub(r"(?<=[\u3400-\u9fff]{2})(?<!请求)(?:方法|方式|(?<!参)数量|策略)(?=[\s是？?呢]|$)", " ", text)
    text = re.sub(r"(?:是|有|在|为)$", "", text.strip(" ？?。！!呢吗"))
    text = re.sub(r"(?:训练集|训练数据)(?:大小|图片)", "训练数据", text)
    text = text.replace("返回值", "返回")
    return " ".join(terms(text))


async def prepare_question(
    session: AsyncSession, sid: uuid.UUID, query: str, filters: SearchFilters, *, continuing: bool
) -> Question:
    """同一会话内只对追问补全主题。显式项目、年份和当前数据源优先。"""
    text = normalize(query).strip()
    years = set(_YEAR.findall(text))
    if len(years) == 1:
        year = int(next(iter(years)))
        if filters.year is not None and filters.year != year:
            return Question(query, query, "", replace(filters, source_ids=[]))
        filters = replace(filters, year=year)

    projects = await matching_projects(session, text, filters) if filters.source_ids != [] else []
    named = {pid: _project_alias(text, name) for pid, name in projects}
    named = {pid: alias for pid, alias in named.items() if alias}
    if named:
        filters = replace(filters, project_ids=list(named))
        for alias in sorted(set(named.values()), key=len, reverse=True):
            text = text.replace(alias, " ")
    if years:
        text = _LABEL.sub(" ", _YEAR.sub(" ", text)).replace("年", " ")
    else:
        text = _LABEL.sub(" ", text)
    focus = _focus(text)
    expand = bool(_CONTINUE.fullmatch(text))
    numbers = _REF_NUMBER.findall(text)
    positions = _POSITION.findall(text)
    selected = bool(numbers or positions)
    reference = bool(_REFERENCE.search(text) or expand)
    short_question = len(text) <= 20 and (
        _SHORT_DETAIL.match(text) or (text.endswith(("呢", "呢?")) and not re.search(r"[a-z]", text))
    )
    followup = selected or (not named and not years and (reference or (continuing and short_question)))
    if (named or years or followup) and focus in {"算法", "模型", "检测模型"}:
        # 高层方案常只写所采用方法的名字，保留原查询词并召回“方案”小节。
        focus += " 方案"
    if not followup:
        return Question(query, query, focus or ("方案" if named else ""), filters)

    history = await _recent_turns(session, sid, filters) if continuing else []
    if not history:
        return Question(query, query, "", filters, clarification="当前范围内没有可接续的引用，请补充集合名、文件名或具体问题。")
    last = history[-1]
    refs = last.sources
    index = 1
    if selected:
        if len(numbers) + len(positions) != 1 or (positions and len(refs) != 2):
            return Question(query, query, "", filters, clarification=_AMBIGUOUS_CITATION)
        index = int(numbers[0]) if numbers else (2 if positions[0] == "后者" else 1)
        if not 1 <= index <= len(refs):
            return Question(query, query, "", filters, clarification=_MISSING_CITATION)
        refs = [refs[index - 1]]
    project_ids = list(dict.fromkeys(hit.project_id for hit in refs))
    if len(project_ids) > 1:
        return Question(query, query, "", filters, clarification=_AMBIGUOUS_PROJECT)
    filters = replace(filters, project_ids=project_ids)
    # 保留连续同主题的几轮，不把另一个项目中的答案传给生成模型。
    start = len(history) - 1
    while start and all(hit.project_id in project_ids for hit in history[start - 1].sources):
        start -= 1
    # 上轮同时谈及多个项目时，指定角标足以定位原句，无须把混合回答再次放进提示词。
    history = history[start:] if all(hit.project_id in project_ids for hit in last.sources) else []
    subject = refs[0].symbol_name or refs[0].section_path or refs[0].file_name
    # 同页有多个接口时，仅重排“请求方式”容易选到隔壁接口，保留上次查询中的接口名。
    fields = {"请求方式", "请求方法", "接口路径"}
    if focus in fields:
        previous = _focus(normalize(last.question)).split()
        if previous and previous[-1] in fields:
            focus = " ".join([*previous[:-1], focus])
    code_reference = refs[0].doc_type == "code" and re.search(r"函数|这段代码|上述代码|返回值", text)
    pinned = refs[0] if selected or code_reference or expand else None
    previous_excerpt = ""
    if expand or (selected and focus in {"", "原文", "出处", "哪段代码", "哪一页", "哪一行", "说", "说什么"}):
        previous_excerpt = last.excerpts[index - 1]
        if not previous_excerpt or previous_excerpt not in refs[0].body:
            return Question(query, query, "", filters, clarification="无法核实上一轮引用的原句，请重新提问。")
    if code_reference and re.search(r"作用|做什么|功能|干什么", text):
        focus = "函数说明"
    rewritten = f"{refs[0].project_name} {subject} {last.question} {query}"
    return Question(query, rewritten, focus, filters, history, pinned=pinned,
                    previous_excerpt=previous_excerpt, expand=expand)
