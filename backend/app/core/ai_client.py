"""AI 能力统一出入口。

设计原则（对应「禁止硬编码模型」铁律）：
  * 业务层只依赖本模块暴露的 `ai_client`，不关心背后是 mock、云端 API 还是本地 Ollama。
  * embed / chat / rerank 三套配置完全独立，可以混搭（例如向量用本地 Ollama，
    对话用云端 DeepSeek，重排不配置走轻量词面打分）。
  * 供应商以注册表形式挂在 PROVIDERS 上，接入新模型只需新增一个实现类并注册。

当前实现：
  * MockAIClient           —— 零依赖确定性实现，离线可跑通全链路；
  * OpenAICompatibleClient —— 标准 /v1/embeddings、/v1/chat/completions、/v1/rerank，
                              覆盖 OpenAI、DeepSeek、通义、vLLM、TEI、Ollama 等；
  * OllamaClient           —— 复用 OpenAI 兼容协议，默认指向本机 11434。

HTTP 调用只使用标准库（urllib + 线程 + 队列），不额外引入网络依赖。
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import re
import threading
import time
import urllib.error
import urllib.request
from collections.abc import AsyncIterator, Iterable, Sequence
from typing import Any, Protocol

from app.core.config import settings

logger = logging.getLogger("myrag.ai")

# 中文按字、英文按词切分，用于 mock 的词面重合度计算
_TOKEN_RE = re.compile(r"[a-zA-Z_][a-zA-Z0-9_]*|\d+|[\u4e00-\u9fff]")
# 流式响应结束哨兵
_SENTINEL = object()
# 可重试的 HTTP 状态码：限流、超时与网关类瞬时错误
_RETRYABLE_HTTP_CODES = frozenset({408, 409, 425, 429, 500, 502, 503, 504})


def _retry_delay(attempt: int) -> float:
    """指数退避秒数：base * 2^attempt，并受 ai_retry_max_seconds 封顶。"""
    base = max(0.1, float(settings.ai_retry_base_seconds))
    cap = max(base, float(settings.ai_retry_max_seconds))
    return min(base * (2**attempt), cap)


class AIError(RuntimeError):
    """AI 调用失败。message 面向日志与运维，不直接暴露密钥。"""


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
        """对图片或扫描件做文字识别，未配置时返回空串。"""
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


def _lexical_rerank(query: str, documents: Sequence[str]) -> list[float]:
    """轻量词面重排：查询词覆盖率 + 精确子串奖励。"""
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
        bonus = 0.15 if query.strip() and query.strip() in doc else 0.0
        scores.append(min(1.0, hit + bonus))
    return scores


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
        return await asyncio.to_thread(_lexical_rerank, query, documents)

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


class OpenAICompatibleClient:
    """OpenAI 兼容协议客户端。

    base_url 应包含版本前缀，例如：
      * OpenAI / DeepSeek / 通义：https://api.xxx.com/v1
      * Ollama：http://127.0.0.1:11434/v1
      * TEI：http://127.0.0.1:8080/v1
    """

    def __init__(
        self,
        *,
        base_url: str,
        api_key: str = "",
        model: str = "",
        timeout: int = 120,
        dim: int = 1024,
        temperature: float = 0.2,
        max_tokens: int = 2048,
        provider_name: str = "openai-compatible",
    ) -> None:
        self.base_url = (base_url or "").rstrip("/")
        self.api_key = api_key or ""
        self.model = model or ""
        self.timeout = timeout or 120
        self.dim = dim or 1024
        self.temperature = temperature
        self.max_tokens = max_tokens
        self.provider_name = provider_name

    def _headers(self) -> dict[str, str]:
        """构造请求头；未配置 Key 时仍允许本地服务（如 Ollama）调用。"""
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        return headers

    def _url(self, path: str) -> str:
        if not self.base_url:
            raise AIError(f"{self.provider_name} 未配置 base_url")
        return f"{self.base_url}/{path.lstrip('/')}"

    def _post_json(self, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        """同步 POST JSON，放到线程里调用；429/5xx 与网络错误按指数退避重试。"""
        url = self._url(path)
        body = json.dumps(payload).encode("utf-8")
        max_retries = max(0, int(settings.ai_max_retries))
        last_error: AIError | None = None

        for attempt in range(max_retries + 1):
            request = urllib.request.Request(
                url,
                data=body,
                headers=self._headers(),
                method="POST",
            )
            try:
                with urllib.request.urlopen(request, timeout=self.timeout) as response:
                    return json.loads(response.read().decode("utf-8"))
            except urllib.error.HTTPError as exc:
                detail = exc.read().decode("utf-8", errors="ignore")[:500]
                last_error = AIError(f"{self.provider_name} HTTP {exc.code}: {detail}")
                if exc.code not in _RETRYABLE_HTTP_CODES or attempt >= max_retries:
                    raise last_error from exc
                delay = _retry_delay(attempt)
                # 服务端给了 Retry-After 时优先尊重，但不低于本次退避时长
                retry_after = exc.headers.get("Retry-After") if exc.headers else None
                if retry_after and str(retry_after).isdigit():
                    delay = min(
                        max(delay, float(retry_after)),
                        max(delay, float(settings.ai_retry_max_seconds)),
                    )
                logger.warning(
                    "%s HTTP %s，%.1fs 后重试（%s/%s）",
                    self.provider_name,
                    exc.code,
                    delay,
                    attempt + 1,
                    max_retries,
                )
                time.sleep(delay)
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                last_error = AIError(f"{self.provider_name} 请求失败：{exc}")
                if attempt >= max_retries:
                    raise last_error from exc
                delay = _retry_delay(attempt)
                logger.warning(
                    "%s 网络异常，%.1fs 后重试（%s/%s）：%s",
                    self.provider_name,
                    delay,
                    attempt + 1,
                    max_retries,
                    exc,
                )
                time.sleep(delay)
            except Exception as exc:
                raise AIError(f"{self.provider_name} 请求失败：{exc}") from exc

        raise last_error or AIError(f"{self.provider_name} 请求失败")

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        if not texts:
            return []
        payload = {"model": self.model, "input": list(texts)}
        data = await asyncio.to_thread(self._post_json, "embeddings", payload)
        items = data.get("data") or []
        if not items:
            raise AIError(f"{self.provider_name} embedding 返回为空")
        # 按 index 排序，保证与输入顺序一致
        items = sorted(items, key=lambda item: item.get("index", 0))
        vectors = [list(map(float, item.get("embedding") or [])) for item in items]
        if len(vectors) != len(texts):
            raise AIError(
                f"{self.provider_name} embedding 返回数量不匹配：期望 {len(texts)}，实际 {len(vectors)}"
            )
        for vector in vectors:
            if len(vector) != self.dim:
                raise AIError(
                    f"{self.provider_name} embedding 维度不匹配：配置 {self.dim}，实际 {len(vector)}"
                )
        return vectors

    async def chat(self, messages: Sequence[dict[str, str]]) -> AsyncIterator[str]:
        """流式对话：标准库线程读取 SSE 行，通过队列转成异步迭代器。"""
        payload = {
            "model": self.model,
            "messages": list(messages),
            "stream": True,
            "temperature": self.temperature,
            "max_tokens": self.max_tokens,
        }
        url = self._url("chat/completions")
        queue: asyncio.Queue[Any] = asyncio.Queue()
        loop = asyncio.get_running_loop()

        def worker() -> None:
            try:
                body = json.dumps(payload).encode("utf-8")
                max_retries = max(0, int(settings.ai_max_retries))
                response = None
                # 首字节前允许重试；一旦开始流式输出就不再重连，避免重复回答
                for attempt in range(max_retries + 1):
                    request = urllib.request.Request(
                        url,
                        data=body,
                        headers=self._headers(),
                        method="POST",
                    )
                    try:
                        response = urllib.request.urlopen(request, timeout=self.timeout)
                        break
                    except urllib.error.HTTPError as exc:
                        detail = exc.read().decode("utf-8", errors="ignore")[:500]
                        error = AIError(f"{self.provider_name} HTTP {exc.code}: {detail}")
                        if exc.code not in _RETRYABLE_HTTP_CODES or attempt >= max_retries:
                            raise error from exc
                        delay = _retry_delay(attempt)
                        logger.warning(
                            "%s 对话 HTTP %s，%.1fs 后重试（%s/%s）",
                            self.provider_name,
                            exc.code,
                            delay,
                            attempt + 1,
                            max_retries,
                        )
                        time.sleep(delay)
                    except (urllib.error.URLError, TimeoutError, OSError) as exc:
                        if attempt >= max_retries:
                            raise AIError(f"{self.provider_name} 对话失败：{exc}") from exc
                        delay = _retry_delay(attempt)
                        logger.warning(
                            "%s 对话网络异常，%.1fs 后重试（%s/%s）：%s",
                            self.provider_name,
                            delay,
                            attempt + 1,
                            max_retries,
                            exc,
                        )
                        time.sleep(delay)
                if response is None:
                    raise AIError(f"{self.provider_name} 对话失败：无响应")

                with response:
                    for raw_line in response:
                        line = raw_line.decode("utf-8", errors="ignore").strip()
                        if not line or not line.startswith("data:"):
                            continue
                        data = line[5:].strip()
                        if data == "[DONE]":
                            break
                        try:
                            obj = json.loads(data)
                        except json.JSONDecodeError:
                            continue
                        choices = obj.get("choices") or []
                        if not choices:
                            continue
                        delta = (choices[0].get("delta") or {}).get("content")
                        if delta:
                            loop.call_soon_threadsafe(queue.put_nowait, delta)
            except Exception as exc:  # 把异常交回事件循环
                loop.call_soon_threadsafe(queue.put_nowait, exc)
            finally:
                loop.call_soon_threadsafe(queue.put_nowait, _SENTINEL)

        threading.Thread(target=worker, daemon=True).start()
        while True:
            item = await queue.get()
            if item is _SENTINEL:
                break
            if isinstance(item, Exception):
                raise AIError(f"{self.provider_name} 对话失败：{item}")
            yield item

    async def rerank(self, query: str, documents: Sequence[str]) -> list[float]:
        """调用 /rerank；服务不支持时退回轻量词面打分。"""
        if not documents:
            return []
        if not self.model:
            return await asyncio.to_thread(_lexical_rerank, query, documents)
        payload = {"model": self.model, "query": query, "documents": list(documents)}
        try:
            data = await asyncio.to_thread(self._post_json, "rerank", payload)
            results = data.get("results") or data.get("data") or []
            if not results:
                return await asyncio.to_thread(_lexical_rerank, query, documents)
            scores = [0.0] * len(documents)
            for item in results:
                index = int(item.get("index", 0))
                if 0 <= index < len(scores):
                    scores[index] = float(
                        item.get("relevance_score", item.get("score", 0.0))
                    )
            return scores
        except AIError:
            return await asyncio.to_thread(_lexical_rerank, query, documents)

    async def ocr(self, path: str) -> str:
        return ""


class OllamaClient(OpenAICompatibleClient):
    """Ollama 客户端：复用 OpenAI 兼容端点，默认指向本机 11434。"""

    def __init__(self, **kwargs: Any) -> None:
        kwargs.setdefault("base_url", "http://127.0.0.1:11434/v1")
        kwargs.setdefault("provider_name", "ollama")
        super().__init__(**kwargs)


class AIService:
    """把三套模型能力组合成一个门面，供业务层调用。

    * 每个能力独立选供应商；
    * 任一真实模型调用失败时，若开启 fallback，则退回 mock，保证链路不中断；
    * describe() 给管理页展示当前配置，不包含密钥。
    """

    def __init__(
        self,
        *,
        embed_client: AIClient,
        chat_client: AIClient,
        rerank_client: AIClient,
        fallback_client: AIClient,
        fallback_enabled: bool,
    ) -> None:
        self._embed_client = embed_client
        self._chat_client = chat_client
        self._rerank_client = rerank_client
        self._fallback_client = fallback_client
        self._fallback_enabled = fallback_enabled

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        try:
            return await self._embed_client.embed(texts)
        except Exception as exc:
            if not self._fallback_enabled:
                raise
            logger.warning("embedding 调用失败，已回退 mock：%s", exc)
            return await self._fallback_client.embed(texts)

    async def rerank(self, query: str, documents: Sequence[str]) -> list[float]:
        try:
            return await self._rerank_client.rerank(query, documents)
        except Exception as exc:
            if not self._fallback_enabled:
                raise
            logger.warning("rerank 调用失败，已回退词面打分：%s", exc)
            return await self._fallback_client.rerank(query, documents)

    async def chat(self, messages: Sequence[dict[str, str]]) -> AsyncIterator[str]:
        """流式对话；仅在尚未产出任何内容时失败才退回 mock，避免拼接出重复回答。"""
        emitted = False
        try:
            async for chunk in self._chat_client.chat(messages):
                emitted = True
                yield chunk
        except Exception as exc:
            if emitted or not self._fallback_enabled:
                raise
            logger.warning("对话模型调用失败，已回退 mock：%s", exc)
            async for chunk in self._fallback_client.chat(messages):
                yield chunk

    async def ocr(self, path: str) -> str:
        try:
            return await self._embed_client.ocr(path)
        except Exception:
            return ""

    def describe(self) -> dict[str, Any]:
        """当前生效的模型配置摘要（不含密钥），供管理页与健康检查展示。"""
        return {
            "embed": {
                "provider": settings.ai_embed_provider_resolved,
                "model": settings.ai_embed_model
                or ("mock-hash" if settings.ai_embed_provider_resolved == "mock" else ""),
                "dim": settings.ai_embed_dim,
                "model_key": settings.embedding_model_key,
            },
            "chat": {
                "provider": settings.ai_chat_provider_resolved,
                "model": settings.ai_chat_model or "",
            },
            "rerank": {
                "provider": settings.ai_rerank_provider_resolved,
                "model": settings.ai_rerank_model or "",
            },
            "fallback_to_mock": self._fallback_enabled,
        }


def _build_client(
    *,
    purpose: str,
    provider: str,
    base_url: str,
    api_key: str,
    model: str,
    timeout: int,
    dim: int = 1024,
    temperature: float = 0.2,
    max_tokens: int = 2048,
) -> AIClient:
    """按供应商名构造单个能力的客户端。"""
    name = (provider or "mock").strip()
    if name == "mock":
        return MockAIClient(dim=dim)
    if name in {"openai-compatible", "openai", "ollama"}:
        if not base_url and name == "ollama":
            base_url = "http://127.0.0.1:11434/v1"
        if not base_url:
            raise RuntimeError(f"{purpose} 模型配置了 {name} 但缺少 BASE_URL")
        cls = OllamaClient if name == "ollama" else OpenAICompatibleClient
        return cls(
            base_url=base_url,
            api_key=api_key,
            model=model,
            timeout=timeout,
            dim=dim,
            temperature=temperature,
            max_tokens=max_tokens,
            provider_name=name,
        )
    raise RuntimeError(
        f"未注册的 AI 供应商：{name}（{purpose}）。当前可用：mock / openai-compatible / ollama"
    )


def build_ai_service() -> AIService:
    """按配置组装三套能力；配置不完整时直接报错，避免静默退化。"""
    embed_provider = settings.ai_embed_provider_resolved
    chat_provider = settings.ai_chat_provider_resolved
    rerank_provider = settings.ai_rerank_provider_resolved

    embed_client = _build_client(
        purpose="embedding",
        provider=embed_provider,
        base_url=settings.ai_embed_base_url,
        api_key=settings.ai_embed_api_key,
        model=settings.ai_embed_model,
        timeout=settings.ai_embed_timeout,
        dim=settings.ai_embed_dim,
    )
    chat_client = _build_client(
        purpose="chat",
        provider=chat_provider,
        base_url=settings.ai_chat_base_url,
        api_key=settings.ai_chat_api_key,
        model=settings.ai_chat_model,
        timeout=settings.ai_chat_timeout,
        temperature=settings.ai_chat_temperature,
        max_tokens=settings.ai_chat_max_tokens,
    )
    rerank_client = _build_client(
        purpose="rerank",
        provider=rerank_provider,
        base_url=settings.ai_rerank_base_url,
        api_key=settings.ai_rerank_api_key,
        model=settings.ai_rerank_model,
        timeout=settings.ai_rerank_timeout,
    )
    fallback = MockAIClient(dim=settings.ai_embed_dim)
    return AIService(
        embed_client=embed_client,
        chat_client=chat_client,
        rerank_client=rerank_client,
        fallback_client=fallback,
        fallback_enabled=settings.ai_fallback_to_mock,
    )


# 供应商注册表：保留给外部扩展与测试使用
PROVIDERS: dict[str, object] = {
    "mock": MockAIClient,
    "openai-compatible": OpenAICompatibleClient,
    "openai": OpenAICompatibleClient,
    "ollama": OllamaClient,
}


def build_client(provider: str | None = None) -> AIClient:
    """兼容旧调用：按单一供应商名构造客户端（仅支持 mock / OpenAI 兼容）。"""
    name = (provider or settings.ai_provider).strip()
    if name == "mock":
        return MockAIClient()
    if name in {"openai-compatible", "openai", "ollama"}:
        return _build_client(
            purpose="legacy",
            provider=name,
            base_url=settings.ai_chat_base_url,
            api_key=settings.ai_chat_api_key,
            model=settings.ai_chat_model,
            timeout=settings.ai_chat_timeout,
        )
    raise RuntimeError(
        f"未注册的 AI 供应商：{name}。当前可用：{', '.join(PROVIDERS)}"
    )


ai_client: AIService = build_ai_service()


def join_documents(docs: Iterable[str]) -> str:
    """把多个片段拼成带编号的上下文字符串，供 mock 回答模板解析引用。"""
    return "\n".join(f"[{i}] {d}" for i, d in enumerate(docs, start=1))
