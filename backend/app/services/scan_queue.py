"""数据源扫描任务队列：入队、后台执行、进度查询与公平抢占。

为什么后台化：
  * 大目录（几十万文件）全量哈希与解压可能耗时很久，同步扫描会占住 HTTP 连接甚至超时；
  * 扫描任务落库后，刷新页面或重启进程都能看到进度并继续；
  * 同一数据源同时只允许一个活跃任务，重复点击扫描复用现有任务，不会重复生成待审批次；
  * 默认直通入库：扫描出的新文件自动去重、归入/创建集合并入队索引；
    数据源开启人工审核（require_review=True）时则只生成待审建议单。

幂等与续跑：
  * 每扫完一个分组就提交一次数据库事务并写 progress；
  * 过滤同源已入库和本分组待审的内容指纹，保留新文件与新增版本。
"""

from __future__ import annotations

import asyncio
import logging
import os
import socket
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.db import AsyncSessionLocal
from app.models.entities import (
    DataSource,
    FileAsset,
    ReviewTask,
    ScanJob,
    UploadBatch,
)
from app.services.review import (
    approve_review_core,
    build_suggestion,
    existing_files,
    find_group_project,
    lock_source_inventory,
    should_require_review,
)
from app.services.sources.base import SourceError
from app.services.sources.registry import (
    get_adapter,
    scan_source_type,
)

logger = logging.getLogger("myrag.scan")

# 工作进程标识，写入 scan_jobs.worker_id，便于排查任务被谁抢走
_WORKER_ID = f"{socket.gethostname()}-{os.getpid()}-{uuid.uuid4().hex[:6]}"

ProgressCallback = Callable[[dict[str, Any]], Awaitable[None]]


def scan_job_public(job: ScanJob) -> dict[str, Any]:
    """扫描任务对外结构，供接口与前端轮询使用。"""
    return {
        "id": str(job.id),
        "source_id": str(job.source_id),
        "status": job.status,
        "progress": job.progress or {},
        "result": job.result or {},
        "error": job.error,
        "attempts": job.attempts,
        "created_at": job.created_at.isoformat() if job.created_at else None,
        "started_at": job.started_at.isoformat() if job.started_at else None,
        "finished_at": job.finished_at.isoformat() if job.finished_at else None,
    }


# ---------------------------------------------------------------------------
# 扫描核心：同步接口与后台 worker 共用
# ---------------------------------------------------------------------------

async def execute_scan(
    session: AsyncSession,
    source: DataSource,
    user_id: uuid.UUID | None,
    on_progress: ProgressCallback | None = None,
) -> dict[str, Any]:
    """执行一次完整扫描：列出分组 → 逐组扫描 → 生成批次/文件/审核单。

    on_progress 会在每个分组处理完后被调用（由 worker 用来写进度并提交事务），
    同步调用时传 None 即可。异常统一抛 SourceError 或底层异常，由调用方落状态。
    """
    adapter = await get_adapter(source)
    try:
        groups = await adapter.list_groups()
    except SourceError as exc:
        source.status = "error"
        source.last_error = str(exc)[:500]
        source.updated_at = datetime.now(UTC)
        await session.commit()
        raise

    if not groups:
        source.last_scan_at = datetime.now(UTC)
        source.status = "ready"
        source.last_error = None
        source.updated_at = datetime.now(UTC)
        await session.commit()
        if on_progress is not None:
            await on_progress({"groups_total": 0, "groups_done": 0, "files_scanned": 0, "created_batches": 0})
        return {"created": [], "message": "该数据源下没有可扫描的分组"}

    created: list[dict[str, Any]] = []
    source_type = scan_source_type(source.kind)
    total_files = 0
    unchanged = 0
    total_groups = len(groups)

    for index, group in enumerate(groups, start=1):
        origin = group.key or group.name
        try:
            files, issues = await adapter.scan_group(group)
        except SourceError as exc:
            source.status = "error"
            source.last_error = str(exc)[:500]
            source.updated_at = datetime.now(UTC)
            await session.commit()
            raise

        total_files += len(files)
        if files:
            await lock_source_inventory(session, source.id)
            known = await existing_files(session, source.id, {item.sha256 for item in files}, pending_group=origin)
            before = len(files)
            files = [item for item in files if item.sha256 not in known]
            unchanged += before - len(files)

        if files:
            batch = UploadBatch(
                submitted_by=user_id,
                source_type=source_type,
                source_id=source.id,
                origin_path=origin,
                status="reviewing",
                file_count=len(files),
            )
            session.add(batch)
            await session.flush()

            for item in files:
                session.add(
                    FileAsset(
                        batch_id=batch.id,
                        source_type=source_type,
                        source_id=source.id,
                        locator=item.locator,
                        relative_path=item.relative_path,
                        file_name=item.file_name,
                        file_ext=item.file_ext,
                        doc_type=item.doc_type,
                        language=item.language,
                        sha256_hash=item.sha256,
                        file_size=item.file_size,
                        mtime=item.mtime,
                        uploaded_by=user_id,
                        index_status="PENDING",
                        content_metrics=item.metrics,
                        origin_archive=item.origin_archive,
                    )
                )

            suggestion = await build_suggestion(
                session, source_id=source.id, scan_group=origin, files=files, issues=issues
            )
            need_review = should_require_review(source)
            suggestion["auto_approved"] = not need_review
            review = ReviewTask(
                batch_id=batch.id,
                submitted_by=user_id,
                ai_suggestion=suggestion,
                status="pending",
            )
            session.add(review)
            batch.status = "pending"
            await session.flush()

            if need_review:
                created.append(
                    {
                        "batch_id": str(batch.id),
                        "review_id": str(review.id),
                        "origin_path": origin,
                        "file_count": len(files),
                        "issue_count": len(issues),
                        "project_id": None,
                        "project_name": None,
                        "auto_approved": False,
                    }
                )
            else:
                # 同一数据源同一分组重复扫描时，优先复用之前创建的未归档集合
                existing_project = await find_group_project(session, source.id, origin)
                result = await approve_review_core(
                    session,
                    review.id,
                    actor_id=user_id,
                    project_id=existing_project.id if existing_project is not None else None,
                    auto=True,
                )
                created.append(
                    {
                        "batch_id": str(batch.id),
                        "review_id": str(review.id),
                        "origin_path": origin,
                        "file_count": len(files),
                        "issue_count": len(issues),
                        "project_id": result["project_id"],
                        "project_name": result["project_name"],
                        "auto_approved": True,
                    }
                )

        if on_progress is None:
            # 同步扫描同样逐组提交，不能在下一组读取网络文件时一直占着登记锁。
            await session.commit()
        else:
            await on_progress(
                {
                    "groups_total": total_groups,
                    "groups_done": index,
                    "files_scanned": total_files,
                    "created_batches": len(created),
                    "current_group": origin,
                }
            )

    source.last_scan_at = datetime.now(UTC)
    source.status = "ready"
    source.last_error = None
    source.updated_at = datetime.now(UTC)
    await session.commit()
    auto_count = sum(1 for item in created if item.get("auto_approved"))
    pending_count = len(created) - auto_count
    if auto_count and pending_count:
        message = f"自动入库 {auto_count} 个批次，生成 {pending_count} 条待审核单"
    elif auto_count:
        message = f"自动入库 {auto_count} 个批次并已入队索引"
    elif pending_count:
        message = f"生成 {pending_count} 条待审核单"
    else:
        message = "没有新增待审批次"
    return {
        "created": created,
        "skipped_unchanged": unchanged,
        "message": message,
    }


# ---------------------------------------------------------------------------
# 入队与查询
# ---------------------------------------------------------------------------

async def enqueue_scan_job(
    session: AsyncSession, source: DataSource, user_id: uuid.UUID | None
) -> tuple[ScanJob, bool]:
    """创建扫描任务；已有活跃任务时直接返回它。返回 (任务, 是否新建)。"""
    existing = (
        await session.execute(
            select(ScanJob)
            .where(
                ScanJob.source_id == source.id,
                ScanJob.status.in_(("pending", "running")),
            )
            .limit(1)
        )
    ).scalar_one_or_none()
    if existing is not None:
        return existing, False

    job = ScanJob(
        source_id=source.id,
        created_by=user_id,
        status="pending",
        max_attempts=2,
    )
    session.add(job)
    try:
        await session.commit()
    except IntegrityError:
        # 并发点击时唯一索引兜底：回滚后取已存在的活跃任务
        await session.rollback()
        existing = (
            await session.execute(
                select(ScanJob)
                .where(
                    ScanJob.source_id == source.id,
                    ScanJob.status.in_(("pending", "running")),
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        if existing is not None:
            return existing, False
        raise
    await session.refresh(job)
    return job, True


async def claim_scan_job(session: AsyncSession) -> uuid.UUID | None:
    """抢占一个待处理扫描任务；同时回收心跳超时的僵尸任务。"""
    cutoff = datetime.now(UTC) - timedelta(
        seconds=max(settings.index_heartbeat_seconds * 4, 120)
    )
    row = (
        await session.execute(
            text(
                """
                UPDATE scan_jobs
                SET status = 'running',
                    worker_id = :worker,
                    heartbeat_at = NOW(),
                    started_at = COALESCE(started_at, NOW()),
                    attempts = attempts + 1,
                    updated_at = NOW(),
                    error = NULL
                WHERE id = (
                    SELECT id FROM scan_jobs
                    WHERE status = 'pending'
                       OR (status = 'running' AND (heartbeat_at IS NULL OR heartbeat_at < :cutoff))
                    ORDER BY COALESCE(updated_at, created_at) ASC
                    FOR UPDATE SKIP LOCKED
                    LIMIT 1
                )
                RETURNING id
                """
            ),
            {"worker": _WORKER_ID, "cutoff": cutoff},
        )
    ).first()
    await session.commit()
    return row.id if row else None


async def run_scan_job(job_id: uuid.UUID) -> None:
    """执行单个扫描任务，成功写结果，失败落错误原因并标记数据源异常。"""
    async with AsyncSessionLocal() as session:
        job = await session.get(ScanJob, job_id)
        if job is None:
            return
        source = await session.get(DataSource, job.source_id)
        if source is None:
            job.status = "canceled"
            job.finished_at = datetime.now(UTC)
            job.updated_at = datetime.now(UTC)
            await session.commit()
            return

        try:
            job.status = "running"
            job.worker_id = _WORKER_ID
            job.heartbeat_at = datetime.now(UTC)
            job.started_at = job.started_at or datetime.now(UTC)
            job.error = None
            job.updated_at = datetime.now(UTC)
            await session.commit()

            async def on_progress(progress: dict[str, Any]) -> None:
                """每个分组完成时更新进度并提交（同时落库已生成的批次）。"""
                now = datetime.now(UTC)
                job.progress = progress
                job.heartbeat_at = now
                job.updated_at = now
                await session.commit()

            result = await execute_scan(session, source, job.created_by, on_progress)

            now = datetime.now(UTC)
            job.result = result
            job.status = "done"
            job.finished_at = now
            job.updated_at = now
            await session.commit()
        except Exception as exc:
            logger.exception("扫描任务 %s 失败", job_id)
            await session.rollback()
            job = await session.get(ScanJob, job_id)
            if job is not None:
                now = datetime.now(UTC)
                job.status = "failed"
                job.error = str(exc)[:1000]
                job.finished_at = now
                job.updated_at = now
                source = await session.get(DataSource, job.source_id)
                if source is not None:
                    source.status = "error"
                    source.last_error = str(exc)[:500]
                    source.updated_at = now
                await session.commit()


# ---------------------------------------------------------------------------
# worker 循环（与索引 worker 一起随应用或独立进程启动）
# ---------------------------------------------------------------------------

_scan_tasks: list[asyncio.Task] = []
_scan_stop_event: asyncio.Event | None = None


async def _scan_worker_loop(stop_event: asyncio.Event) -> None:
    """扫描 worker 主循环：抢任务、执行、空闲轮询。"""
    while not stop_event.is_set():
        try:
            async with AsyncSessionLocal() as session:
                job_id = await claim_scan_job(session)
            if job_id is not None:
                await run_scan_job(job_id)
                continue
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("扫描 worker 循环异常")
        try:
            await asyncio.wait_for(
                stop_event.wait(), timeout=max(0.2, settings.index_worker_poll_seconds)
            )
        except asyncio.TimeoutError:
            pass


async def start_scan_workers() -> None:
    """启动扫描 worker（与索引 worker 共用总开关与轮询间隔）。"""
    global _scan_stop_event
    if not settings.index_worker_enabled or _scan_tasks:
        return
    _scan_stop_event = asyncio.Event()
    concurrency = max(1, int(settings.scan_worker_concurrency))
    for _ in range(concurrency):
        _scan_tasks.append(asyncio.create_task(_scan_worker_loop(_scan_stop_event)))


async def stop_scan_workers() -> None:
    """停止扫描 worker，等待正在执行的任务结束。"""
    global _scan_stop_event
    if _scan_stop_event is not None:
        _scan_stop_event.set()
    for task in _scan_tasks:
        task.cancel()
    if _scan_tasks:
        await asyncio.gather(*_scan_tasks, return_exceptions=True)
    _scan_tasks.clear()
    _scan_stop_event = None


async def process_pending_scan_jobs(max_jobs: int = 100) -> int:
    """测试/脚本用：同步消费当前待处理扫描任务，返回处理数量。"""
    processed = 0
    while processed < max_jobs:
        async with AsyncSessionLocal() as session:
            job_id = await claim_scan_job(session)
        if job_id is None:
            break
        await run_scan_job(job_id)
        processed += 1
    return processed
