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
import random
import re
import threading
import time
import urllib.error
import urllib.request
from collections.abc import AsyncIterator, Sequence
from typing import Any, Protocol

from app.core.config import settings
from app.core.lexical import lexical_score, terms

logger = logging.getLogger("myrag.ai")

# 保持已有 Mock 向量的分词方式，检索词面分析独立演进。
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


class BillingUnavailable(AIError):
    """服务商因欠费暂停调用，反复消费整个队列无法解决。"""


def _error_code(exc: urllib.error.HTTPError) -> str:
    """只记录分类码，不把供应商可能回显的请求内容持久化。"""
    try:
        data = json.loads(exc.read(8192))
        code = data.get("code") or (data.get("error") or {}).get("code")
        if isinstance(code, str) and re.fullmatch(r"[a-zA-Z0-9_.-]{1,64}", code):
            return code
    except (ValueError, AttributeError, OSError):
        pass
    return "unknown"


def _ordered_results(items: list, count: int, *, require_index: bool = True) -> list[dict]:
    """模型可按分数或任意顺序返回。缺项、重号或越界都不能关联到其它原文。"""
    if not isinstance(items, list) or len(items) != count or not all(isinstance(i, dict) for i in items):
        raise AIError(f"模型返回数量不匹配或格式无效，期望 {count} 项")
    if not require_index and all('index' not in item for item in items):
        return items
    indices = [item.get("index") for item in items]
    if any(type(i) is not int for i in indices) or set(indices) != set(range(count)):
        raise AIError("模型返回的 index 缺失、重复或越界")
    return sorted(items, key=lambda item: item["index"])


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
    """正文匹配优先。只在文件路径或项目名出现的词不能单独支撑回答。"""
    words = terms(query)
    return [lexical_score(words, doc) for doc in documents]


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
        """离线模式返回本轮原文摘录。正文或提问中的 [n] 不参与资料编号。"""
        user_text = next((m["content"] for m in reversed(messages) if m.get("role") == "user"), "")
        try:
            docs = json.loads(user_text)["资料"]
            return "\n".join(f"{doc['摘录']} [{doc['编号']}]" for doc in docs[:2]) or "NO_EVIDENCE"
        except (ValueError, TypeError, KeyError):
            return "NO_EVIDENCE"

    async def ocr(self, path: str) -> str:
        return ""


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
        reasoning_effort: str = "",
    ) -> None:
        self.base_url = (base_url or "").rstrip("/")
        self.api_key = api_key or ""
        self.model = model or ""
        self.timeout = timeout or 120
        self.dim = dim or 1024
        self.temperature = temperature
        self.max_tokens = max_tokens
        self.provider_name = provider_name
        self.reasoning_effort = reasoning_effort or ""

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
                code = _error_code(exc)
                if code == "Arrearage" or exc.code == 402:
                    raise BillingUnavailable(f"{self.provider_name} HTTP {exc.code} ({code})") from exc
                last_error = AIError(f"{self.provider_name} HTTP {exc.code} ({code})")
                capacity = exc.code == 400 and code in {"ServiceUnavailable", "Throttling"}
                if (exc.code not in _RETRYABLE_HTTP_CODES and not capacity) or attempt >= max_retries:
                    raise last_error from exc
                delay = _retry_delay(attempt) * random.uniform(0.85, 1.15)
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
        vectors = []
        size = settings.ai_embed_batch
        for start in range(0, len(texts), size):
            batch = list(texts[start:start + size])
            payload = {"model": self.model, "input": batch}
            data = await asyncio.to_thread(self._post_json, "embeddings", payload)
            for item in _ordered_results(data.get("data"), len(batch), require_index=False):
                vector = list(map(float, item.get("embedding") or []))
                if len(vector) != self.dim or not all(map(math.isfinite, vector)) or not any(vector):
                    raise AIError(f"{self.provider_name} embedding 维度错误、非有限或全零，期望 {self.dim} 维")
                vectors.append(vector)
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
        effort = self.reasoning_effort or settings.ai_chat_reasoning_effort
        if effort and self.base_url in {"https://api.deepseek.com", "https://api.deepseek.com/v1"}:
            payload["thinking"] = {"type": "enabled"}
            payload["reasoning_effort"] = effort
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
                        error = AIError(f"{self.provider_name} HTTP {exc.code} ({_error_code(exc)})")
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
        """兼容协议与百炼原生协议共享响应校验，是否降级统一由 AIService 决定。"""
        if not documents:
            return []
        if not self.model:
            raise AIError("未配置重排模型")
        if self.provider_name == "dashscope":
            payload = {
                "model": self.model,
                "input": {"query": query, "documents": list(documents)},
                "parameters": {"return_documents": False, "top_n": len(documents)},
            }
            data = await asyncio.to_thread(self._post_json, "services/rerank/text-rerank/text-rerank", payload)
            results = (data.get("output") or {}).get("results")
        else:
            payload = {"model": self.model, "query": query, "documents": list(documents)}
            data = await asyncio.to_thread(self._post_json, "rerank", payload)
            results = data.get("results") or data.get("data")
        scores = []
        for item in _ordered_results(results, len(documents)):
            score = item.get("relevance_score", item.get("score"))
            if type(score) not in (int, float) or not math.isfinite(score):
                raise AIError("重排分数缺失或无效")
            if self.provider_name == "dashscope" and not 0 <= score <= 1:
                raise AIError("百炼重排分数超出范围")
            scores.append(float(score))
        return scores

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
    * 对话和重排按配置降级，向量必须来自指定模型，失败直接交由调用方处理；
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
        return await self._embed_client.embed(texts)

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
        async for chunk in self.chat_with(self._chat_client, messages):
            yield chunk

    async def chat_with(
        self, client: AIClient, messages: Sequence[dict[str, str]]
    ) -> AsyncIterator[str]:
        """使用指定对话客户端流式生成；未产出内容前失败可按配置降级到 mock。"""
        emitted = False
        try:
            async for chunk in client.chat(messages):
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
    reasoning_effort: str = "",
) -> AIClient:
    """按供应商名构造单个能力的客户端。"""
    name = (provider or "mock").strip()
    if name == "mock":
        return MockAIClient(dim=dim)
    if name in {"openai-compatible", "openai", "ollama"} or (name == "dashscope" and purpose == "rerank"):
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
            reasoning_effort=reasoning_effort,
        )
    raise RuntimeError(
        f"未注册的 AI 供应商：{name}（{purpose}）。当前可用：mock / openai-compatible / ollama / dashscope（重排）"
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
        reasoning_effort=settings.ai_chat_reasoning_effort,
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
    "dashscope": OpenAICompatibleClient,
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
