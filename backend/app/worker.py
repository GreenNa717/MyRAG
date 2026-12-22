"""独立索引 worker 进程入口。

为什么要独立进程：
  * API 进程只负责 HTTP 请求，重解析/重向量化不会拖慢问答与页面响应；
  * 多个 worker 容器可以通过 PostgreSQL 的 SKIP LOCKED 安全并行消费队列；
  * 容器部署时 API 设 INDEX_WORKER_ENABLED=false，由本进程消费任务。

用法：
    python -m app.worker             # 常驻消费索引任务
    python -m app.worker --once      # 处理完当前待处理任务后退出（调试/定时任务）
    python -m app.worker --max-jobs 5 --once
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import signal

from app.core.config import settings
from app.core.db import AsyncSessionLocal
from app.services.embedding_profiles import sync_env_profile
from app.services.ingest import (
    process_pending_jobs,
    start_workers,
    stop_workers,
)
from app.services.scan_queue import (
    process_pending_scan_jobs,
    start_scan_workers,
    stop_scan_workers,
)
from app.services.sources.registry import dispose_all

logger = logging.getLogger("myrag.worker")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")


def _install_signal_handlers(loop: asyncio.AbstractEventLoop, stop_event: asyncio.Event) -> None:
    """把 SIGINT/SIGTERM 转成停止事件；Windows 不支持 add_signal_handler 时退回 signal.signal。"""
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except (NotImplementedError, RuntimeError):
            signal.signal(sig, lambda *_: loop.call_soon_threadsafe(stop_event.set))


async def _run(*, once: bool, max_jobs: int) -> None:
    """worker 主流程：一次性消费或常驻运行，退出前等待当前任务落检查点。"""
    # 与 API 启动时一致：确保数据源落地与临时目录存在
    settings.upload_root_path.mkdir(parents=True, exist_ok=True)
    settings.temp_root_path.mkdir(parents=True, exist_ok=True)
    settings.nas_root_path.mkdir(parents=True, exist_ok=True)

    # 同步环境变量中的向量模型档案（幂等；与 API 同时启动时由唯一索引兜底）
    try:
        async with AsyncSessionLocal() as session:
            active = await sync_env_profile(session)
            logger.info("worker 使用向量模型档案：%s", active.model_key)
    except Exception as exc:
        logger.warning("worker 同步向量模型档案失败：%s", exc)

    if once:
        count = await process_pending_jobs(max_jobs)
        scan_count = await process_pending_scan_jobs(max_jobs)
        logger.info("单次消费完成：索引任务 %s 个，扫描任务 %s 个", count, scan_count)
        await dispose_all()
        return

    if not settings.index_worker_enabled:
        logger.warning("INDEX_WORKER_ENABLED=false，独立 worker 进程不会消费任务")
        return

    stop_event = asyncio.Event()
    _install_signal_handlers(asyncio.get_running_loop(), stop_event)
    await start_workers()
    await start_scan_workers()
    logger.info(
        "后台 worker 已启动：索引并发 %s（单次让出阈值 %s 个解析单元），扫描并发 %s",
        settings.index_worker_concurrency,
        settings.index_units_per_claim or "不限制",
        settings.scan_worker_concurrency,
    )
    await stop_event.wait()
    logger.info("收到退出信号，等待当前任务落检查点…")
    await stop_workers()
    await stop_scan_workers()
    await dispose_all()


def main() -> None:
    """命令行入口。"""
    parser = argparse.ArgumentParser(description="MyRAG 索引 worker 进程")
    parser.add_argument("--once", action="store_true", help="处理完当前队列后退出")
    parser.add_argument("--max-jobs", type=int, default=1000, help="--once 模式最多处理多少个任务")
    args = parser.parse_args()
    asyncio.run(_run(once=args.once, max_jobs=max(1, args.max_jobs)))


if __name__ == "__main__":
    main()
