"""在独立的 CUDA 环境提供本机 Qwen3 向量与重排接口。模型只从指定目录读取。"""

import argparse
import threading
from collections import deque
from contextlib import contextmanager
from pathlib import Path

import torch
import torch.nn.functional as F
import uvicorn
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from transformers import AutoModel, AutoModelForCausalLM, AutoTokenizer

TASK = "Given a search query, retrieve relevant passages that answer the query"
PREFIX = (
    '<|im_start|>system\nJudge whether the Document meets the requirements based on the Query and the Instruct '
    'provided. Note that the answer can only be "yes" or "no".<|im_end|>\n<|im_start|>user\n'
)
SUFFIX = "<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"


class Embeddings(BaseModel):
    model: str
    input: list[str] = Field(min_length=1, max_length=128)


class Rerank(BaseModel):
    model: str
    query: str = Field(min_length=1, max_length=8192)
    documents: list[str] = Field(min_length=1, max_length=128)


class GpuQueue:
    """只在两次前向计算之间切换任务。在线查询优先，每四批至少放行一批等待中的入库请求。"""

    def __init__(self):
        self.condition = threading.Condition()
        self.online = deque()
        self.bulk = deque()
        self.busy = False
        self.streak = 0

    def _next(self):
        if self.online and (not self.bulk or self.streak < 4):
            return self.online[0]
        return self.bulk[0]

    @contextmanager
    def slot(self, online: bool):
        queue = self.online if online else self.bulk
        ticket = object()
        with self.condition:
            queue.append(ticket)
            self.condition.wait_for(lambda: not self.busy and self._next() is ticket)
            queue.popleft()
            self.busy = True
            self.streak = self.streak + 1 if online and self.bulk else 0
        try:
            yield
        finally:
            with self.condition:
                self.busy = False
                self.condition.notify_all()


class Encoder:
    def __init__(self, path: Path, *, rerank: bool):
        self.name = path.name
        self.tokenizer = AutoTokenizer.from_pretrained(path, local_files_only=True)
        cls = AutoModelForCausalLM if rerank else AutoModel
        self.model = cls.from_pretrained(
            path, local_files_only=True, use_safetensors=True, dtype=torch.bfloat16, attn_implementation="sdpa",
        ).eval().cuda()
        self.rerank = rerank
        if rerank:
            self.prefix = self.tokenizer.encode(PREFIX, add_special_tokens=False)
            self.suffix = self.tokenizer.encode(SUFFIX, add_special_tokens=False)
            ids = self.tokenizer.convert_tokens_to_ids(["no", "yes"])
            self.head = self.model.lm_head.weight.detach()[ids].float()

    @torch.inference_mode()
    def predict(self, texts: list[str], token_budget: int, gpu: GpuQueue) -> list:
        tokens = self.tokenizer(texts, padding=False, return_attention_mask=False)["input_ids"]
        if self.rerank:
            tokens = [self.prefix + seq + self.suffix for seq in tokens]
        if any(not seq or len(seq) > 8192 for seq in tokens):
            raise HTTPException(422, "输入必须为 1 至 8192 个 token")
        # 按长度分组并还原原顺序。右侧填充在因果注意力下不影响最后一个有效位置，
        # 无需构建 batch × 序列长度平方的额外掩码，也无需计算整张词表的 logits。
        order = sorted(range(len(tokens)), key=lambda i: len(tokens[i]), reverse=True)
        result = [None] * len(tokens)
        while order:
            width = len(tokens[order[0]])
            count = max(1, token_budget // width)
            indices, order = order[:count], order[count:]
            rows = [tokens[i] + [self.tokenizer.pad_token_id] * (width - len(tokens[i])) for i in indices]
            with gpu.slot(online=self.rerank or len(texts) == 1):
                ids = torch.tensor(rows, device="cuda")
                last = torch.tensor([len(tokens[i]) - 1 for i in indices], device="cuda")
                base = self.model.model if self.rerank else self.model
                hidden = base(input_ids=ids, use_cache=False).last_hidden_state
                pooled = hidden[torch.arange(len(indices), device="cuda"), last].float()
                if self.rerank:
                    values = F.linear(pooled, self.head).softmax(dim=-1)[:, 1].tolist()
                else:
                    values = F.normalize(pooled, dim=-1).tolist()
                del hidden, pooled, last, ids
            for i, value in zip(indices, values, strict=True):
                result[i] = value
        return result


def create_app(embedding: Path, reranker: Path, token_budget: int) -> FastAPI:
    if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
        raise RuntimeError("本机推理需要支持 BF16 的 CUDA 设备")
    embedder = Encoder(embedding, rerank=False)
    ranker = Encoder(reranker, rerank=True)
    gpu = GpuQueue()
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/health")
    def health():
        return {"embedding": embedder.name, "dim": embedder.model.config.hidden_size, "rerank": ranker.name}

    @app.post("/v1/embeddings")
    def embed(body: Embeddings):
        if body.model != embedder.name:
            raise HTTPException(404, "未加载指定向量模型")
        vectors = embedder.predict(body.input, token_budget, gpu)
        return {"data": [{"index": i, "embedding": vector} for i, vector in enumerate(vectors)]}

    @app.post("/v1/rerank")
    def rerank(body: Rerank):
        if body.model != ranker.name:
            raise HTTPException(404, "未加载指定重排模型")
        pairs = [f"<Instruct>: {TASK}\n<Query>: {body.query}\n<Document>: {doc}" for doc in body.documents]
        scores = ranker.predict(pairs, token_budget, gpu)
        return {"results": [{"index": i, "relevance_score": s} for i, s in enumerate(scores)]}

    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--embedding", required=True, type=Path)
    parser.add_argument("--reranker", required=True, type=Path)
    parser.add_argument("--port", required=True, type=int)
    parser.add_argument("--token-budget", default=4096, type=int)
    args = parser.parse_args()
    uvicorn.run(create_app(args.embedding, args.reranker, args.token_budget), host="127.0.0.1",
                port=args.port, access_log=False)
