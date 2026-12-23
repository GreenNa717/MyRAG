"""工具注册表：把可被对话/API 调用的能力显式登记，并统一做权限校验与审计。

新增工具只需：
  1. 写一个 async handler(session, user, args)；
  2. 在 TOOLS 里登记名称、说明、权限要求；
  3. 业务层通过 run_tool 调用，权限与审计自动生效。
"""

from __future__ import annotations

import time
import uuid
from dataclasses import dataclass
from typing import Any, Awaitable, Callable

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import AsyncSessionLocal
from app.models.entities import DocumentChunk, FileAsset, Project, ToolAuditLog, User
from app.services.permissions import allowed_source_ids
from app.services.retrieval import SearchFilters, hybrid_retrieve

Handler = Callable[[AsyncSession, User, dict[str, Any]], Awaitable[dict[str, Any]]]


@dataclass(slots=True)
class ToolSpec:
    """工具描述。admin_only=True 时只有管理员可调用。"""

    name: str
    description: str
    admin_only: bool
    handler: Handler


async def _tool_search_chunks(session: AsyncSession, user: User, args: dict[str, Any]) -> dict[str, Any]:
    """按自然语言检索资料片段。"""
    query = str(args.get("query") or "").strip()
    if not query:
        raise ValueError("query 不能为空")
    top_n = int(args.get("top_n") or 5)
    filters = SearchFilters(source_ids=await allowed_source_ids(session, user))
    hits = await hybrid_retrieve(session, query, filters)
    return {
        "query": query,
        "citations": [hit.to_citation(i) for i, hit in enumerate(hits[:top_n], start=1)],
    }


async def _tool_get_chunk(session: AsyncSession, user: User, args: dict[str, Any]) -> dict[str, Any]:
    """按分块 id 取原文片段。"""
    chunk_id = str(args.get("chunk_id") or "")
    try:
        cid = uuid.UUID(chunk_id)
    except ValueError as exc:
        raise ValueError("chunk_id 格式不正确") from exc
    row = (
        await session.execute(
            select(DocumentChunk, FileAsset)
            .join(FileAsset, FileAsset.id == DocumentChunk.file_id)
            .where(DocumentChunk.id == cid, FileAsset.index_status == "READY", FileAsset.is_deleted.is_(False))
        )
    ).first()
    if row is None:
        raise ValueError("片段不存在")
    chunk, file = row
    allowed = await allowed_source_ids(session, user)
    if allowed is not None and file.source_id is not None and str(file.source_id) not in allowed:
        raise PermissionError("无权访问该片段")
    body = chunk.content.split("-" * 40, 1)[-1].strip()
    return {
        "chunk_id": str(chunk.id),
        "file_name": file.file_name,
        "relative_path": file.relative_path,
        "symbol_name": chunk.symbol_name,
        "start_line": chunk.start_line,
        "end_line": chunk.end_line,
        "page_num": chunk.page_num,
        "content": body,
    }


async def _tool_list_projects(session: AsyncSession, user: User, args: dict[str, Any]) -> dict[str, Any]:
    """列出项目卡片。"""
    limit = min(int(args.get("limit") or 20), 100)
    rows = (
        await session.execute(
            select(Project)
            .where(Project.status.in_(("draft", "archived")))
            .order_by(Project.year.desc().nullslast(), Project.created_at.desc())
            .limit(limit)
        )
    ).scalars().all()
    return {
        "projects": [
            {
                "id": str(p.id),
                "name": p.name,
                "year": p.year,
                "track": p.track,
                "status": p.status,
            }
            for p in rows
        ]
    }


async def _tool_reindex_project(session: AsyncSession, user: User, args: dict[str, Any]) -> dict[str, Any]:
    """把项目的未就绪/失败文件重新排队索引。"""
    project_id = str(args.get("project_id") or "")
    try:
        pid = uuid.UUID(project_id)
    except ValueError as exc:
        raise ValueError("project_id 格式不正确") from exc
    project = await session.get(Project, pid)
    if project is None:
        raise ValueError("项目不存在")
    files = (
        await session.execute(
            select(FileAsset).where(
                FileAsset.project_id == pid,
                FileAsset.is_deleted.is_(False),
                FileAsset.index_status.in_(("PENDING", "FAILED")),
            )
        )
    ).scalars().all()
    # 延迟导入，避免 worker 模块与工具层循环依赖
    from app.services.ingest import enqueue_ingest

    for file in files:
        file.index_status = "PENDING"
        file.error_msg = None
        await enqueue_ingest(session, file)
    return {"project_id": str(pid), "queued": len(files)}


TOOLS: dict[str, ToolSpec] = {
    "search_chunks": ToolSpec(
        name="search_chunks",
        description="按自然语言检索档案馆资料，返回带引用角标的片段",
        admin_only=False,
        handler=_tool_search_chunks,
    ),
    "get_chunk": ToolSpec(
        name="get_chunk",
        description="按分块 id 读取原文片段（含页码/行号）",
        admin_only=False,
        handler=_tool_get_chunk,
    ),
    "list_projects": ToolSpec(
        name="list_projects",
        description="列出档案馆中的项目卡片",
        admin_only=False,
        handler=_tool_list_projects,
    ),
    "reindex_project": ToolSpec(
        name="reindex_project",
        description="重新排队索引某个项目的未就绪/失败文件",
        admin_only=True,
        handler=_tool_reindex_project,
    ),
}


def _is_allowed(user: User, spec: ToolSpec) -> bool:
    """工具级权限判断。"""
    if spec.admin_only and user.role != "admin":
        return False
    return True


async def _write_audit(
    user_id: uuid.UUID | None,
    tool_name: str,
    args: dict[str, Any],
    ok: bool,
    error: str | None,
    duration_ms: int,
) -> None:
    """审计日志使用独立会话，避免被业务事务回滚带走。"""
    try:
        async with AsyncSessionLocal() as audit_session:
            audit_session.add(
                ToolAuditLog(
                    user_id=user_id,
                    tool_name=tool_name,
                    args=args,
                    ok=ok,
                    error=error,
                    duration_ms=duration_ms,
                )
            )
            await audit_session.commit()
    except Exception:
        pass


async def run_tool(
    session: AsyncSession, user: User, name: str, args: dict[str, Any] | None = None
) -> dict[str, Any]:
    """统一入口：校验权限 → 执行 → 写审计日志。"""
    spec = TOOLS.get(name)
    if spec is None:
        raise ValueError(f"未知工具：{name}")
    if not _is_allowed(user, spec):
        raise PermissionError(f"无权调用工具：{name}")
    args = args or {}
    started = time.perf_counter()
    try:
        result = await spec.handler(session, user, args)
    except Exception as exc:
        duration = int((time.perf_counter() - started) * 1000)
        await _write_audit(user.id, name, args, False, str(exc)[:500], duration)
        raise
    duration = int((time.perf_counter() - started) * 1000)
    await _write_audit(user.id, name, args, True, None, duration)
    return result


def list_tools(user: User) -> list[dict[str, Any]]:
    """列出当前用户可用的工具。"""
    return [
        {
            "name": spec.name,
            "description": spec.description,
            "admin_only": spec.admin_only,
            "allowed": _is_allowed(user, spec),
        }
        for spec in TOOLS.values()
    ]
