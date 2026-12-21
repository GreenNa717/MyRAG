"""AI 能力统一出入口。

设计原则（对应「禁止硬编码模型」铁律）：
  * 业务层只依赖本模块暴露的 `ai_client`，不关心背后是 mock 还是云端 API。
  * 供应商以注册表形式挂在 PROVIDERS 上，接入新模型只需新增一个实现类并注册，
    不改动任何业务代码。

当前实现：`MockAIClient`
  * embed   —— 字符级特征哈希向量。相同文本必然得到相同向量，且有字面重叠的
                文本余弦相似度天然更高，因此混合检索在 mock 阶段也能跑出可解释的结果。
  * rerank  —— 查询词与文档的加权词面重合度，输出 0~1 分数。
  * chat    —— 模板化中文回答，引用传入的上下文片段，按字符流式产出。
  * ocr     —— M1 未使用，返回空串占位。
"""

from __future__ import annotations

import asyncio
import hashlib
import math
import re
from collections.abc import AsyncIterator, Iterable, Sequence
from typing import Protocol

from app.core.config import settings

# 中文按字、英文按词切分，用于 mock 的词面重合度计算
_TOKEN_RE = re.compile(r"[a-zA-Z_][a-zA-Z0-9_]*|\d+|[\u4e00-\u9fff]")


class AIClient(Protocol):
    """AI 能力接口。所有实现都必须满足这四个方法签名。"""

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """把文本批量转成等长向量，长度必须等于 settings.ai_embed_dim。"""
        ...

    async def rerank(self, query: str, documents: Sequence[str]) -> list[float]:
        """对候选文档逐个打分，返回与 documents 等长的 0~1 分数列表。"""
        ...

    async def chat(self, messages: Sequence[dict[str, str]]) -> AsyncIterator[str]:
        """按 OpenAI chat 消息格式生成回答，逐段产出文本增量。"""
        ...

    async def ocr(self, path: str) -> str:
        """对图片或扫描件做文字识别，M1 阶段不启用。"""
        ...


def _tokenize(text: str) -> list[str]:
    """把文本切成可比较的最小单元：中文单字 + 英文/数字词。"""
    return _TOKEN_RE.findall(text.lower())


def _feature_hash_vector(text: str, dim: int) -> list[float]:
    """字符 n-gram 特征哈希。

    做法：把文本切成中文单字与英文词，再补上相邻二元组，逐个哈希到固定维度上
    做带符号累加，最后单位化。这样：
      1. 同一文本 → 同一向量（可断言、可复现）；
      2. 有共同字词的两段文本 → 余弦相似度更高（检索结果可解释）。
    """
    vec = [0.0] * dim
    tokens = _tokenize(text)
    if not tokens:
        # 空文本给一个稳定的非零向量，避免全零向量在余弦计算里除零
        vec[0] = 1.0
        return vec

    grams: list[str] = list(tokens)
    grams.extend(tokens[i] + tokens[i + 1] for i in range(len(tokens) - 1))

    for gram in grams:
        digest = hashlib.blake2b(gram.encode("utf-8"), digest_size=8).digest()
        bucket = int.from_bytes(digest[:4], "big") % dim
        sign = 1.0 if digest[4] & 1 else -1.0
        vec[bucket] += sign

    norm = math.sqrt(sum(v * v for v in vec))
    if norm == 0:
        vec[0] = 1.0
        return vec
    return [v / norm for v in vec]


def cosine_similarity(a: Sequence[float], b: Sequence[float]) -> float:
    """两个已单位化向量的余弦相似度；长度不一致时返回 0。"""
    if not a or not b or len(a) != len(b):
        return 0.0
    return sum(x * y for x, y in zip(a, b, strict=False))


class MockAIClient:
    """零依赖的确定性实现，用于本地开发与演示。"""

    def __init__(self, dim: int | None = None) -> None:
        self._dim = dim or settings.ai_embed_dim

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        # 放到线程池里算，避免长文本阻塞事件循环
        return await asyncio.to_thread(
            lambda: [_feature_hash_vector(t, self._dim) for t in texts]
        )

    async def rerank(self, query: str, documents: Sequence[str]) -> list[float]:
        return await asyncio.to_thread(self._rerank_sync, query, documents)

    def _rerank_sync(self, query: str, documents: Sequence[str]) -> list[float]:
        """按「查询词在文档中的覆盖率」打分，长文档不做长度惩罚。"""
        q_tokens = set(_tokenize(query))
        if not q_tokens:
            return [0.0 for _ in documents]

        scores: list[float] = []
        for doc in documents:
            d_tokens = set(_tokenize(doc))
            if not d_tokens:
                scores.append(0.0)
                continue
            hit = len(q_tokens & d_tokens) / len(q_tokens)
            # 额外奖励连续词组的出现，让函数名/章节名这类精确命中排在前面
            bonus = 0.15 if query.strip() and query.strip() in doc else 0.0
            scores.append(min(1.0, hit + bonus))
        return scores

    async def chat(self, messages: Sequence[dict[str, str]]) -> AsyncIterator[str]:
        answer = self._compose_answer(messages)
        # 按 6 个字一段推流，模拟真实模型的逐 token 输出节奏
        for i in range(0, len(answer), 6):
            await asyncio.sleep(0)
            yield answer[i : i + 6]

    def _compose_answer(self, messages: Sequence[dict[str, str]]) -> str:
        """从最后一条 user 消息里取出问题与检索上下文，拼出带引用角标的回答。"""
        user_text = ""
        for msg in reversed(list(messages)):
            if msg.get("role") == "user":
                user_text = msg.get("content", "")
                break

        question = _extract_section(user_text, "【用户问题】") or user_text.strip()
        context = _extract_section(user_text, "【检索资料】")
        # 上下文由 join_documents 按「[n] 片段」逐行编号；
        # 只数行首编号，避免片段正文里的方括号被误当成引用条目。
        citation_count = len(re.findall(r"(?m)^\[\d+\] ", context)) if context else 0

        if not question:
            return "请先告诉我想查什么，例如「哪个项目做过堆优化的 Dijkstra」。"
        if citation_count == 0:
            return (
                f"关于「{question}」，我在已入库的资料里没有找到足够相关的片段。\n\n"
                "建议先把对应项目的报告或源码投递到审核台，等管理员批准入库后再问一次。"
            )

        head = f"关于「{question}」，从已入库资料里可以这样回答：\n\n"
        body = []
        for idx in range(1, min(citation_count, 3) + 1):
            body.append(f"{idx}. 相关资料片段已命中，详见引用 [{idx}]。")
        tail = "\n\n以上结论均来自引用片段，未使用库外信息；如需细节可点击角标查看原文。"
        return head + "\n".join(body) + tail

    async def ocr(self, path: str) -> str:
        return ""


def _extract_section(text: str, marker: str) -> str:
    """从提示词模板里取出某个小节的内容，取不到返回空串。"""
    if marker not in text:
        return ""
    rest = text.split(marker, 1)[1]
    for stop in ("【用户问题】", "【检索资料】", "【回答要求】"):
        if stop in rest:
            rest = rest.split(stop, 1)[0]
    return rest.strip()


# 供应商注册表：键为 settings.ai_provider 的取值，值为工厂函数。
# 接入真实模型时在这里加一行，业务层无需改动。
PROVIDERS: dict[str, object] = {
    "mock": MockAIClient,
}


def build_client(provider: str | None = None) -> AIClient:
    """按配置构造 AI 客户端；未注册的供应商名直接报错，避免静默退化成 mock。"""
    name = (provider or settings.ai_provider).strip()
    factory = PROVIDERS.get(name)
    if factory is None:
        raise RuntimeError(
            f"未注册的 AI 供应商：{name}。当前可用：{', '.join(PROVIDERS)}"
        )
    return factory()  # type: ignore[operator]


ai_client: AIClient = build_client()


def join_documents(docs: Iterable[str]) -> str:
    """把多个片段拼成带编号的上下文字符串，供 mock 回答模板解析引用。"""
    return "\n".join(f"[{i}] {d}" for i, d in enumerate(docs, start=1))
