"""流式问答接口（SSE）。

事件顺序与 nas.md 第 9.2 节一致：
    status → citations（累计已核对的引用） → delta（多条） → done

要点：
  * 检索与生成都在生成器内部完成，使用独立数据库会话，
    因此不会因为响应已开始推送而丢失 session；
  * 每条回答结束后落库，记录引用快照、首字延迟与 token 估算；
  * 出错时推 error 事件而不是直接断流，前端可以给出可读提示。
"""

from __future__ import annotations

import json
import logging
import time
import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sse_starlette.sse import EventSourceResponse

from app.api.deps import get_current_user
from app.core.config import settings
from app.core.db import AsyncSessionLocal
from app.models.entities import ChatMessage, ChatSession, User
from app.services.chat_answer import NO_EVIDENCE, answer_lines, build_messages, select_evidence
from app.services.chat_context import citation_ids, prepare_question
from app.services.chat_profiles import resolve_chat_model
from app.services.permissions import allowed_source_ids
from app.services.retrieval import SearchFilters, hybrid_retrieve, visible_chunk_ids

router = APIRouter(prefix="/api/chat", tags=["chat"])
logger = logging.getLogger("myrag.chat")


class ChatFilters(BaseModel):
    """检索过滤条件，前端可只筛某一年或某几个项目。"""

    year: int | None = None
    project_ids: list[uuid.UUID] = Field(default_factory=list)
    doc_types: list[str] = Field(default_factory=list)
    source_ids: list[uuid.UUID] | None = None

    def scope(self, allowed: list[str] | None) -> SearchFilters:
        if self.source_ids is not None:
            allowed = [str(sid) for sid in self.source_ids if allowed is None or str(sid) in allowed]
        return SearchFilters(year=self.year, project_ids=list(map(str, self.project_ids)),
                             doc_types=self.doc_types, source_ids=allowed,
                             include_unassigned=self.source_ids is None)


class ChatRequest(BaseModel):
    """问答入参。session_id 为空时自动新建会话。"""

    query: str = Field(min_length=1, max_length=2000)
    session_id: str | None = None
    mode: str = Field(default="qa", pattern="^(qa|compare|strategy)$")
    filters: ChatFilters | None = None
    # 问答模式：为空时使用全局默认 CHAT_DEFAULT_ANSWER_MODE（默认 grounded）
    answer_mode: Literal["grounded", "strict_quote"] | None = None
    # 对话模型档案：为空时使用默认档案（只影响生成，不触碰向量模型）
    chat_profile_id: uuid.UUID | None = None

    @field_validator("query", mode="before")
    @classmethod
    def trim_query(cls, value):
        return value.strip() if isinstance(value, str) else value


def _sse(event: str, payload: dict | list[dict]) -> dict:
    """统一封装 SSE 事件，避免各分支手拼字符串。"""
    return {"event": event, "data": json.dumps(payload, ensure_ascii=False)}


@router.post("/stream")
async def chat_stream(body: ChatRequest, user: User = Depends(get_current_user)):
    """流式问答。返回 text/event-stream。"""
    user_id = user.id
    # 本次请求的问答模式：请求显式指定优先，否则取全局默认（默认 grounded 归纳引用）
    answer_mode = body.answer_mode or settings.chat_default_answer_mode

    async def event_generator():
        started = time.perf_counter()
        async with AsyncSessionLocal() as session:
            try:
                # 1) 定位或新建会话
                chat_session = await _ensure_session(session, user_id, body)
                await session.commit()
                yield _sse("session", {"session_id": str(chat_session.id)})

                # 1.5) 解析本次使用的对话模型（只切生成模型，不动向量模型）
                try:
                    chat_client, chat_profile = await resolve_chat_model(session, body.chat_profile_id)
                except ValueError as exc:
                    yield _sse("error", {"message": str(exc)})
                    return

                # 2) 在写入本轮问题前读取历史，先校验会话归属和本次筛选范围。
                yield _sse("status", {"step": "retrieving", "message": "正在检索文档与源码…"})
                filters = (body.filters or ChatFilters()).scope(await allowed_source_ids(session, user))
                question = await prepare_question(
                    session, chat_session.id, body.query, filters,
                    continuing=body.session_id == str(chat_session.id),
                )
                session.add(ChatMessage(session_id=chat_session.id, role="user", content=body.query))
                await session.commit()

                # 3) 仅在确认存在正文依据后调用对话模型。生成时释放数据库连接。
                evidence = []
                retrieval = {}
                if (question.focus or question.previous_excerpt) and not question.clarification:
                    if question.pinned:
                        hits = [question.pinned]
                    else:
                        hits = await hybrid_retrieve(session, question.rewritten, question.filters,
                                                     focus=question.focus, metrics=retrieval)
                    evidence = select_evidence(question, hits, answer_mode)
                    await session.commit()
                retrieval["elapsed_ms"] = int((time.perf_counter() - started) * 1000)
                citations: list[dict] = []
                messages: list[dict[str, str]] = []
                first_token_ms: int | None = None
                collected: list[str] = []

                # 4) 每条结论核对完才发送。累计快照覆盖前一份，确保角标在正文出现前就可点击。
                if evidence:
                    yield _sse("status", {"step": "generating", "message": "正在生成并核对回答…"})
                    messages = build_messages(question, evidence, answer_mode)
                    sent = -1
                    async for line in answer_lines(
                        messages, evidence, citations, answer_mode, chat_client=chat_client
                    ):
                        if sent != len(citations):
                            yield _sse("citations", citations)
                            sent = len(citations)
                        if first_token_ms is None:
                            first_token_ms = int((time.perf_counter() - started) * 1000)
                        collected.append(line)
                        yield _sse("delta", {"content": line})
                else:
                    yield _sse("citations", [])
                    collected.append(question.clarification or NO_EVIDENCE)
                    yield _sse("delta", {"content": collected[0]})

                answer = "".join(collected)
                latency_ms = int((time.perf_counter() - started) * 1000)

                # 5) 落库并收尾
                message = ChatMessage(
                    session_id=chat_session.id,
                    role="assistant",
                    content=answer,
                    rewritten_query=question.rewritten,
                    citations=citations,
                    answer_mode=answer_mode,
                    latency_ms=first_token_ms or latency_ms,
                    prompt_tokens=sum(len(m["content"]) for m in messages) // 2,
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
                        "rewritten_query": question.rewritten,
                        "answer_mode": answer_mode,
                        "chat_model": chat_profile.model,
                        "chat_profile_id": str(chat_profile.id),
                        "retrieval": retrieval,
                        "usage": {
                            "prompt_tokens": message.prompt_tokens,
                            "completion_tokens": message.completion_tokens,
                        },
                    },
                )
            except Exception:
                logger.exception("问答处理失败")
                yield _sse("error", {"message": "问答服务暂时不可用，请稍后重试。"})

    return EventSourceResponse(event_generator())


async def _ensure_session(session: AsyncSession, user_id: uuid.UUID, body: ChatRequest) -> ChatSession:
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


@router.get("/sessions")
async def list_sessions(
    user: User = Depends(get_current_user),
    q: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> list[dict]:
    """当前用户的会话列表，按最近活跃排序；支持关键词与分页加载。"""
    limit = max(1, min(200, int(limit)))
    offset = max(0, int(offset))
    async with AsyncSessionLocal() as session:
        latest = select(func.max(ChatMessage.created_at)).where(ChatMessage.session_id == ChatSession.id).scalar_subquery()
        stmt = select(ChatSession).where(ChatSession.user_id == user.id)
        keyword = (q or "").strip()[:100]
        if keyword:
            pattern = f"%{keyword}%"
            message_match = select(ChatMessage.id).where(
                ChatMessage.session_id == ChatSession.id,
                ChatMessage.content.ilike(pattern),
            ).exists()
            stmt = stmt.where(ChatSession.title.ilike(pattern) | message_match)
        rows = (
            await session.execute(
                stmt.order_by(func.coalesce(latest, ChatSession.created_at).desc(), ChatSession.id)
                .offset(offset)
                .limit(limit)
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


class SessionUpdateRequest(BaseModel):
    """会话重命名入参。"""

    title: str = Field(min_length=1, max_length=255)


@router.patch("/sessions/{session_id}")
async def rename_session(
    session_id: uuid.UUID,
    body: SessionUpdateRequest,
    user: User = Depends(get_current_user),
) -> dict:
    """重命名自己的会话。"""
    title = body.title.strip()
    if not title:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "会话标题不能为空")
    async with AsyncSessionLocal() as session:
        chat_session = await session.get(ChatSession, session_id)
        if chat_session is None or chat_session.user_id != user.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "会话不存在")
        chat_session.title = title[:255]
        await session.commit()
        return {
            "id": str(chat_session.id),
            "title": chat_session.title,
            "mode": chat_session.mode,
            "created_at": chat_session.created_at.isoformat(),
        }


@router.delete("/sessions/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_session(
    session_id: uuid.UUID,
    user: User = Depends(get_current_user),
) -> Response:
    """删除自己的会话及其消息。"""
    async with AsyncSessionLocal() as session:
        chat_session = await session.get(ChatSession, session_id)
        if chat_session is None or chat_session.user_id != user.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "会话不存在")
        await session.delete(chat_session)
        await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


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
                .order_by(ChatMessage.created_at, ChatMessage.id)
            )
        ).scalars().all()
        filters = SearchFilters(source_ids=await allowed_source_ids(session, user))
        ids = list({cid for m in rows for cid in citation_ids(m)})
        live = await visible_chunk_ids(session, ids, filters)
        result = []
        for m in rows:
            # 旧快照里可能直接包含已撤掉的正文，失效时不能继续展示回答或检索改写。
            refs = citation_ids(m)
            hidden = bool(m.citations) and (not refs or any(cid not in live for cid in refs))
            result.append({
                "id": str(m.id),
                "role": m.role,
                "content": "引用资料已更新或当前不可访问，请重新提问。" if hidden else m.content,
                "citations": [] if hidden else m.citations,
                "rewritten_query": None if hidden or not refs else m.rewritten_query,
                "answer_mode": m.answer_mode,
                "created_at": m.created_at.isoformat(),
            })
        return result
