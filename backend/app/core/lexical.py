"""检索与本地重排共用的词面分析。保留源码标识符，中文以重叠词组匹配。"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterator
from functools import lru_cache


def normalize(text: str) -> str:
    return unicodedata.normalize("NFKC", text).casefold()


# 只在查询端消去问句框架。分隔后再取二元组，避免跨过“的、如何”等拼出新词。
_QUESTION = re.compile(
    r"请问|请帮我|帮我|能否|可以|告诉我|解释一下|介绍一下|总结一下|具体说说|一下|"
    r"上述|上面|刚才|之前|这个|那个|这些|那些|其中|它们|它|该项目|这个项目|项目|"
    r"怎么样|是什么|是多少|为什么|怎么用|如何使用|怎么|如何|叫什么|什么|哪些|哪种|多少|几个|几次|哪里|哪个|"
    r"有没有|是否|有何|有什么作用|有什么用途|有什么用|有什么|做什么|干什么|能做什么|用于什么|"
    r"核心区别|区别|差异|用途|作用|原理|用法|注意事项|优缺点|优点|缺点|对比|比较|介绍|概述|总结|梳理|汇总|详情|"
    r"用了|使用了|采用了|用的|分别|到底|是谁|的|呢|吗|了|以及|和|与"
)
_TERM = re.compile(r"模块[a-z](?![a-z])|[a-z_][a-z0-9_]*|\d+(?:\.\d+)?|[\u3400-\u9fff]+")
_IGNORED = frozenset({
    "请给出", "请说明", "详细", "具体", "相关", "里面", "进行", "使用", "采用", "有用",
    # 英文问句常见停用词与功能词，不参与主题词或细节词匹配
    "a", "an", "and", "are", "as", "at", "be", "been", "being", "but", "by", "can", "could",
    "did", "do", "does", "for", "from", "had", "has", "have", "he", "her", "here", "him",
    "his", "how", "i", "if", "in", "into", "is", "it", "its", "may", "me", "might", "my",
    "no", "not", "of", "on", "or", "our", "should", "so", "than", "that", "the", "their",
    "them", "then", "there", "these", "they", "this", "those", "to", "us", "was", "we",
    "were", "what", "when", "where", "which", "who", "whom", "whose", "why", "will",
    "with", "would", "you", "your",
})
# 只扩展含义相同的常用术语，保留原词，避免把召回率、准确率等不同指标混用。
_ALIASES = {
    word: group for group in (
        ("最短路径", "最短路"), ("训练数据", "训练集", "训练样本"), ("毫秒", "ms"),
        ("耗时", "运行时间", "执行时间", "运行耗时", "用时"), ("阈值", "门限"),
        ("接口路径", "path"), ("请求方式", "请求方法", "method"),
    ) for word in group
}


def terms(text: str, limit: int = 32) -> tuple[str, ...]:
    """有序去重。全角数字与字母按半角匹配，函数名中的下划线保留。"""
    result: dict[str, None] = {}
    query = re.sub(r"模块\s*([a-z])(?![a-z])", r" 模块\1 ", normalize(text))
    for match in _TERM.finditer(_QUESTION.sub(" ", query)):
        word = match.group()
        if len(word) < 2 or word in _IGNORED or not word.strip("_"):
            continue
        result[word[:80]] = None
        if len(result) >= limit:
            break
    return tuple(result)


def _windows(word: str, size: int) -> Iterator[str]:
    for start in range(len(word) - size + 1):
        yield word[start:start + size]


def search_terms(query: str, limit: int = 20) -> list[str]:
    """完整词优先，再补重叠三字、二字词。限制 SQL 条件数，长问题也有固定上限。"""
    words = terms(query, limit)
    result = dict.fromkeys(words)
    for word in words:
        for synonym in _ALIASES.get(word, ()):
            if len(result) < limit:
                result[synonym] = None
    for size in (3, 2):
        for word in words:
            if not word.isascii() and word.lower() == word.upper() and len(word) > size:
                for fragment in _windows(word, size):
                    if len(result) >= limit:
                        return list(result)
                    result[fragment] = None
    return list(result)


@lru_cache(maxsize=512)
def _identifier(word: str) -> re.Pattern[str]:
    # 允许 Dijkstra 命中 dijkstra_heap，但不能让 v8 命中 v80 或 18 命中 118。
    return re.compile(r"(?<![a-z0-9])" + re.escape(word) + r"(?![a-z0-9])")


def match_word(word: str, normalized_text: str) -> float:
    if re.fullmatch(r"模块[a-z]", word):
        return float(re.search(r"模块\s*" + word[-1] + r"(?![a-z])", normalized_text) is not None)
    if word in ("ms", "毫秒"):
        # 英文单位常紧跟数值（18ms），也要排除 items 等单词结尾的 ms。
        return float("毫秒" in normalized_text or re.search(r"(?<![a-z_])ms(?![a-z0-9_])", normalized_text) is not None)
    if word.isascii():
        return float(_identifier(word).search(normalized_text) is not None)
    if any(form in normalized_text for form in _ALIASES.get(word, (word,))):
        return 1.0
    if len(word) < 3:
        return 0.0
    pairs = set(_windows(word, 2))
    return sum(pair in normalized_text for pair in pairs) / len(pairs)


def coverage(words: tuple[str, ...], text: str) -> float:
    """按词组覆盖率计分，常见单字重合不会产生分数。"""
    if not words:
        return 0.0
    doc = normalize(text)
    return sum(match_word(word, doc) for word in words) / len(words)


def lexical_score(words: tuple[str, ...], content: str) -> float:
    """正文匹配优先，只有项目名或文件名命中时低于默认重排阈值。"""
    return 0.7 * coverage(words, chunk_body(content)) + 0.3 * coverage(words, content)


def chunk_body(content: str) -> str:
    """仅移除入库程序生成的上下文头，保留源码缩进及正文内的分隔线。"""
    if content.startswith("[项目]"):
        _, separator, body = content.partition("\n" + "-" * 40 + "\n")
        if separator:
            return body.strip("\r\n")
    return content.strip("\r\n")
