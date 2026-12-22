"""流式问答接口（SSE）。

事件顺序与 nas.md 第 9.2 节一致：
    status → citations → delta（多条） → done

要点：
  * 检索与生成都在生成器内部完成，使用独立数据库会话，
    因此不会因为响应已开始推送而丢失 session；
  * 每条回答结束后落库，记录引用快照、首字延迟与 token 估算；
  * 出错时推 error 事件而不是直接断流，前端可以给出可读提示。
"""

from __future__ import annotations

import json
import time
import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sse_starlette.sse import EventSourceResponse

from app.api.deps import get_current_user
from app.core.ai_client import ai_client, join_documents
from app.core.db import AsyncSessionLocal
from app.models.entities import ChatMessage, ChatSession, User
from app.services.permissions import allowed_source_ids
from app.services.retrieval import SearchFilters, hybrid_retrieve

router = APIRouter(prefix="/api/chat", tags=["chat"])

SYSTEM_PROMPT = (
    "你是竞赛团队的资料助手。只能依据【检索资料】回答，"
    "必须为每个结论标注引用角标，形如 [1]。"
    "资料不足时明确说明没有找到，禁止编造。"
)


class ChatFilters(BaseModel):
    """检索过滤条件，前端可只筛某一年或某几个项目。"""

    year: int | None = None
    project_ids: list[str] = Field(default_factory=list)
    doc_types: list[str] = Field(default_factory=list)
    source_ids: list[str] | None = None


class ChatRequest(BaseModel):
    """问答入参。session_id 为空时自动新建会话。"""

    query: str = Field(min_length=1, max_length=2000)
    session_id: str | None = None
    mode: str = Field(default="qa", pattern="^(qa|compare|strategy)$")
    filters: ChatFilters | None = None


def _sse(event: str, payload: dict) -> dict:
    """统一封装 SSE 事件，避免各分支手拼字符串。"""
    return {"event": event, "data": json.dumps(payload, ensure_ascii=False)}


@router.post("/stream")
async def chat_stream(body: ChatRequest, user: User = Depends(get_current_user)):
    """流式问答。返回 text/event-stream。"""
    user_id = user.id

    async def event_generator():
        started = time.perf_counter()
        async with AsyncSessionLocal() as session:
            try:
                # 1) 定位或新建会话
                chat_session = await _ensure_session(session, user_id, body)
                yield _sse("session", {"session_id": str(chat_session.id)})

                # 2) 记录用户提问
                session.add(
                    ChatMessage(session_id=chat_session.id, role="user", content=body.query)
                )
                await session.commit()

                # 3) 检索（按当前用户可见的数据源过滤）
                yield _sse("status", {"step": "retrieving", "message": "正在检索文档与源码…"})
                allowed = await allowed_source_ids(session, user)
                requested = body.filters.source_ids if body.filters else None
                if requested is not None:
                    if allowed is None:
                        allowed = requested
                    else:
                        allowed = [sid for sid in requested if sid in allowed]
                filters = SearchFilters(
                    year=body.filters.year if body.filters else None,
                    project_ids=body.filters.project_ids if body.filters else [],
                    doc_types=body.filters.doc_types if body.filters else [],
                    source_ids=allowed,
                )
                hits = await hybrid_retrieve(session, body.query, filters)
                citations = [hit.to_citation(i) for i, hit in enumerate(hits, start=1)]
                yield _sse("citations", citations)

                # 4) 组织提示词并流式生成
                yield _sse("status", {"step": "generating", "message": "正在组织回答…"})
                messages = _build_messages(body.query, [h.content for h in hits])

                first_token_ms: int | None = None
                collected: list[str] = []
                async for delta in ai_client.chat(messages):
                    if first_token_ms is None:
                        first_token_ms = int((time.perf_counter() - started) * 1000)
                    collected.append(delta)
                    yield _sse("delta", {"content": delta})

                answer = "".join(collected)
                latency_ms = int((time.perf_counter() - started) * 1000)

                # 5) 落库并收尾
                message = ChatMessage(
                    session_id=chat_session.id,
                    role="assistant",
                    content=answer,
                    rewritten_query=body.query,
                    citations=citations,
                    latency_ms=first_token_ms or latency_ms,
                    prompt_tokens=sum(len(h.content) for h in hits) // 2,
                    completion_tokens=len(answer) // 2,
                )
                session.add(message)
                await session.commit()

                yield _sse(
                    "done",
                    {
                        "message_id": str(message.id),
                        "session_id": str(chat_session.id),
                        "latency_ms": latency_ms,
                        "usage": {
                            "prompt_tokens": message.prompt_tokens,
                            "completion_tokens": message.completion_tokens,
                        },
                    },
                )
            except Exception as exc:  # 任何异常都以事件形式告知前端
                yield _sse("error", {"message": f"问答失败：{exc}"})

    return EventSourceResponse(event_generator())


async def _ensure_session(session, user_id: uuid.UUID, body: ChatRequest) -> ChatSession:
    """取会话；不存在或不属于当前用户时新建，防止越权读别人的历史。"""
    if body.session_id:
        try:
            sid = uuid.UUID(body.session_id)
        except ValueError:
            sid = None
        if sid is not None:
            existing = await session.get(ChatSession, sid)
            if existing is not None and existing.user_id == user_id:
                return existing

    chat_session = ChatSession(
        user_id=user_id,
        title=body.query.strip()[:40] or "新对话",
        mode=body.mode,
    )
    session.add(chat_session)
    await session.flush()
    return chat_session


def _build_messages(query: str, docs: list[str]) -> list[dict[str, str]]:
    """拼装提示词。段落标记供 mock 客户端解析，真实模型同样能读懂。"""
    if docs:
        context_block = join_documents(docs)
    else:
        context_block = "（无命中的资料片段）"
    user_content = (
        f"【检索资料】\n{context_block}\n\n"
        f"【用户问题】\n{query}\n\n"
        "【回答要求】先给结论，再给依据；每个结论后用 [序号] 标注引用。"
    )
    return [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": user_content},
    ]


@router.get("/sessions")
async def list_sessions(
    user: User = Depends(get_current_user),
) -> list[dict]:
    """当前用户的会话列表，按最近活跃排序。"""
    async with AsyncSessionLocal() as session:
        rows = (
            await session.execute(
                select(ChatSession)
                .where(ChatSession.user_id == user.id)
                .order_by(ChatSession.created_at.desc())
                .limit(50)
            )
        ).scalars().all()
        return [
            {
                "id": str(s.id),
                "title": s.title,
                "mode": s.mode,
                "created_at": s.created_at.isoformat(),
            }
            for s in rows
        ]


@router.get("/sessions/{session_id}/messages")
async def list_messages(
    session_id: uuid.UUID,
    user: User = Depends(get_current_user),
) -> list[dict]:
    """某个会话的历史消息，用于打开旧对话时回填。"""
    async with AsyncSessionLocal() as session:
        chat_session = await session.get(ChatSession, session_id)
        if chat_session is None or chat_session.user_id != user.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "会话不存在")

        rows = (
            await session.execute(
                select(ChatMessage)
                .where(ChatMessage.session_id == session_id)
                .order_by(ChatMessage.created_at)
            )
        ).scalars().all()
        return [
            {
                "id": str(m.id),
                "role": m.role,
                "content": m.content,
                "citations": m.citations,
                "created_at": m.created_at.isoformat(),
            }
            for m in rows
        ]
