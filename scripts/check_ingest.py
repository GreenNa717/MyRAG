"""入库回归。用后端虚拟环境运行，设置 PGBIN 或把 PostgreSQL 工具加入 PATH。

只在临时目录创建集群、样本和投递文件。所有外部模型调用均替换为本地模拟。
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import logging
import os
import socket
import subprocess
import sys
import tempfile
import uuid
import zipfile
from collections.abc import Awaitable, Callable
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))


def pg(tool: str, *args: object) -> None:
    """不让后台数据库继承输出管道，便于 Windows 上正常回收临时进程。"""
    binary = Path(os.getenv("PGBIN", "")) / tool
    subprocess.run([str(binary), *map(str, args)], check=True, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL if tool == "pg_ctl" else None, stdin=subprocess.DEVNULL)


def run(suite: Callable[[Path, int], Awaitable[None]] | None = None, *, live_models: bool = False) -> None:
    """先固定隔离地址，再导入应用，避免复用开发库的连接池和文件目录。"""
    with tempfile.TemporaryDirectory(prefix="myrag_check_") as tmp:
        root = Path(tmp)
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        db = root / "cluster"
        os.environ.update(
            DATABASE_URL=f"postgresql+asyncpg://fixture@127.0.0.1:{port}/postgres",
            NAS_ROOT=str(root / "data"), UPLOAD_ROOT=str(root / "uploads"), TEMP_ROOT=str(root / "tmp"),
            PGCLIENTENCODING="UTF8", VECTOR_BACKEND="fallback", AI_RERANK_PROVIDER="mock",
            INDEX_WORKER_ENABLED="false", INDEX_PAGE_BATCH="1", INDEX_JOB_MAX_ATTEMPTS="2",
            INDEX_UNITS_PER_CLAIM="1", INDEX_MAX_UNITS_PER_FILE="0", UPLOAD_CHUNK_SIZE="8",
            INDEX_COALESCE_MS="0", OCR_ENABLED="false", TIKA_JAR="", AI_RERANK_MODEL="", INDEX_EMBED_BATCH="32",
        )
        # 日常回归始终离线。只有评测脚本的显式 --live 才读取对话和向量模型配置。
        if live_models:
            os.environ['AI_FALLBACK_TO_MOCK'] = 'false'
        else:
            os.environ.update(AI_PROVIDER="mock", AI_EMBED_PROVIDER="mock", AI_EMBED_MODEL="fixture",
                              AI_EMBED_DIM="64", AI_CHAT_PROVIDER="mock", AI_CHAT_MODEL="", AI_FALLBACK_TO_MOCK="true",
                              AI_EMBED_QUERY_INSTRUCTION="", AI_CHAT_REASONING_EFFORT="", AI_MAX_RETRIES="1",
                              AI_EMBED_BATCH="10", AI_EMBED_API_KEY="", AI_CHAT_API_KEY="", AI_RERANK_API_KEY="")
        pg("initdb", "-D", db, "-U", "fixture", "--locale=C", "-E", "UTF8", "--no-sync")
        pg("pg_ctl", "-D", db, "-o", f"-p {port} -h 127.0.0.1 -F", "-w", "-l", root / "db.log", "start")
        try:
            pg("psql", "-X", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-p", port,
               "-U", "fixture", "-d", "postgres", "-f", ROOT / "db/schema.sql")
            asyncio.run((suite or checks)(root, port))
        finally:
            pg("pg_ctl", "-D", db, "-w", "-m", "fast", "stop")


async def checks(root: Path, port: int) -> None:
    """直接使用 API 和任务执行器，按真实的独立事务交替推进队列。"""
    from sqlalchemy import select, text

    from app.api import dashboard, reviews
    from app.core.config import settings
    from app.core.db import AsyncSessionLocal, engine
    from app.models.entities import DataSource, ReviewTask, User
    from app.services import embedding_profiles as models, ingest, retrieval, scan_queue
    from app.services.sources.registry import dispose_all, ensure_builtin_sources, get_adapter

    assert engine.url.port == port and settings.nas_root_path == root / "data"
    assert settings.upload_root_path.parent == settings.temp_root_path.parent == root
    try:
        await check_model_clients()
        async with AsyncSessionLocal() as session:
            user = User(username="fixture", display_name="Fixture", role="admin", status="active", password_hash="disabled")
            session.add(user)
            await ensure_builtin_sources(session)
            source = await session.scalar(select(DataSource).where(DataSource.kind == "local"))
            original = await models.sync_env_profile(session)

            async def scalar(sql: str):
                return await session.scalar(text(sql))

            async def scan() -> list[dict]:
                return (await scan_queue.execute_scan(session, source, user.id))["created"]

            async def approve(batch: dict) -> dict:
                rid = await session.scalar(select(ReviewTask.id).where(ReviewTask.batch_id == uuid.UUID(batch["batch_id"])))
                review = await session.get(ReviewTask, rid)
                if review is not None and review.status == "approved":
                    # 默认直通入库：扫描完成时已自动批准并入队，这里直接汇总结果
                    from sqlalchemy import func
                    from app.models.entities import FileAsset
                    count = await session.scalar(select(func.count(FileAsset.id)).where(
                        FileAsset.batch_id == uuid.UUID(batch["batch_id"]),
                        FileAsset.index_status != "SKIPPED",
                    ))
                    return {
                        "approved_count": int(count or 0),
                        "project_id": str(review.created_project_id) if review.created_project_id else None,
                        "auto_approved": True,
                    }
                return await reviews.approve_review(rid, reviews.ApproveRequest(), user, session)

            base = root / "data" / "Contest"
            base.mkdir(parents=True)
            report = base / "report.md"
            report.write_text("# One\nmarkeralpha\n# Two\nold body\n", encoding="utf-8")
            first_result = await approve((await scan())[0])
            # 默认直通入库：扫描后已自动批准并入队，留下已通过的审核记录
            assert first_result["auto_approved"] is True and first_result["project_id"]
            from app.core.ai_client import BillingUnavailable
            with patch.object(ingest, "_billing_paused_until", 0), patch.object(
                ingest, "embed_texts", side_effect=BillingUnavailable("Arrearage"),
            ):
                assert await ingest.process_pending_jobs(5) == 1
                assert await scalar("SELECT attempts FROM index_jobs WHERE status='pending'") == 0
                assert await scalar("SELECT count(*) FROM document_chunks") == 0
            print("通过：模型欠费暂停领取、保留重试额度且不提交半批向量")
            await ingest.process_pending_jobs(1)
            assert await scalar("SELECT count(*) FROM document_chunks") == 1
            checkpoint = await scalar("SELECT progress FROM index_jobs WHERE status='pending'")
            assert checkpoint["units_done"] == checkpoint["chunks_done"] == 1
            filters = retrieval.SearchFilters()
            assert not await retrieval.keyword_search(session, "markeralpha", filters, 5)
            assert not await retrieval.vector_search(session, "markeralpha", filters, 5)
            report.write_text("# One\nmarkerbravo\n# Two\nnew body\n", encoding="utf-8")
            await ingest.process_pending_jobs(5)
            assert await scalar("SELECT index_status FROM files") == "FAILED"
            assert await scalar("SELECT count(*) FROM document_chunks") == 0
            assert await scalar("SELECT count(*) FROM document_pages") == 0
            second_result = await approve((await scan())[0])
            # 同一数据源同一分组再次扫出新增版本时，复用既有未归档集合而非新建同名集合
            assert second_result["auto_approved"] is True and second_result["project_id"] == first_result["project_id"]
            await ingest.process_pending_jobs(5)
            assert await retrieval.keyword_search(session, "markerbravo", filters, 5)
            assert await retrieval.vector_search(session, "markerbravo", filters, 5)
            print("通过：未完成分块不可见、同长度替换、重新审核与续跑")

            offline = await models.create_profile(session, name="offline", provider="openai-compatible",
                                                  base_url="http://127.0.0.1:1/v1", model="offline", api_key="", dim=32)
            await models.request_switch(session, offline)
            with patch.object(models, "_client_for_profile", side_effect=TimeoutError("模拟模型离线")):
                await ingest.process_pending_jobs(5)
                assert await retrieval.hybrid_retrieve(session, "markerbravo")
            await session.refresh(offline)
            assert not offline.is_active and offline.status == "failed"
            assert (await models.coverage_stats(session, offline.model_key))["embedded"] == 0
            assert (await models.get_active_profile(session)).id == original.id
            assert await scalar("SELECT count(*) FROM files WHERE index_status='READY'") == 1
            print("通过：模型离线不写模拟向量、保留原模型与关键词召回")

            settings.index_units_per_claim = 20
            other = root / "data" / "Second"
            other.mkdir()
            (other / "notes.md").write_text("# A\nfoo\n# B\nbar\n# C\nend\n", encoding="utf-8")
            await approve(next(b for b in await scan() if b["origin_path"] == "Second"))
            target = await models.create_profile(session, name="new", provider="mock", base_url="",
                                                 model="second", api_key="", dim=48)
            await models.request_switch(session, target)
            await ingest.process_pending_jobs(1)
            # 一次领取连续提交三个检查点，最终进度应与文件实际计数一致。
            row = (await session.execute(text(
                "SELECT j.progress, f.pages_done, f.chunks_count FROM index_jobs j "
                "JOIN files f ON f.id=j.file_id WHERE f.file_name='notes.md' AND j.kind='ingest' AND j.status='done'"
            ))).one()
            assert row.progress["units_done"] == row.progress["units_total"] == row.pages_done == 3
            assert row.progress["chunks_done"] == row.chunks_count == 3
            print("通过：轮转检查点、连续检查点的任务进度与实际页数和分块数一致")
            assert await scalar("SELECT count(*) FROM index_jobs WHERE kind='embed' AND status='pending'") == 2
            with patch.object(models, "_client_for_profile", side_effect=TimeoutError("模拟瞬时超时")):
                await ingest.process_pending_jobs(1)
            assert await scalar("SELECT count(*) FROM files WHERE index_status='READY'") == 2
            await ingest.process_pending_jobs(10)
            await session.refresh(target)
            assert target.is_active and (await models.coverage_stats(session, target.model_key))["missing"] == 0
            assert await scalar("SELECT count(*) FROM index_jobs WHERE kind='embed' AND status='done' AND attempts=2") == 1
            print("通过：切换期间新增文件、重嵌入重试、自动切换")

            # 模拟旧版在最后一条任务结束与激活之间退出，重启时应恢复补漏。
            await models.request_switch(session, original)
            await session.execute(text("UPDATE index_jobs SET status='canceled' WHERE status='pending'"))
            await session.commit()
            await models.sync_env_profile(session)
            await ingest.process_pending_jobs(5)
            await session.refresh(original)
            assert original.is_active and (await models.coverage_stats(session, original.model_key))["missing"] == 0
            print("通过：重启补齐停滞的模型切换")

            assert not await scan()
            # 切换到「人工审核入库」分支：验证待审核单、退回、并发批准与心跳
            source.require_review = True
            await session.commit()
            (base / "delta.txt").write_text("delta only", encoding="utf-8")
            delta = await scan()
            assert len(delta) == delta[0]["file_count"] == 1 and not await scan()
            assert delta[0]["auto_approved"] is False and delta[0]["project_id"] is None
            rejected_id = await session.scalar(select(ReviewTask.id).where(ReviewTask.status == "pending"))
            await reviews.reject_review(rejected_id, reviews.RejectRequest(), user, session)
            (base / "delta.txt").unlink()
            # 固定任务耗时，避免执行速度和审核队列等待时间影响断言。
            await session.execute(text("UPDATE index_jobs SET started_at=finished_at-interval '3 seconds' "
                                       "WHERE kind='ingest' AND status='done'"))
            await session.commit()
            stats = await dashboard.summary(user, session)
            # 直通入库复用同分组的既有集合，新版 report.md 与 notes.md 构成 2 个有效文件
            assert stats["index"]["PENDING"] == 0 and stats["assets"]["files"] == 2
            assert stats["indexing"]["indexed_7d"] == 2 and stats["indexing"]["avg_seconds"] == 3
            print("通过：增量扫描、重复扫描、退回不计入队列、真实索引耗时")

            for group in ("Third", "Fourth"):
                new_dir = root / "data" / group
                new_dir.mkdir()
                for name in ("main.py", "copy.py"):
                    (new_dir / name).write_text("print(45)", encoding="utf-8")
            assert len(await scan()) == 2
            pending = (await session.scalars(select(ReviewTask.id).where(ReviewTask.status == "pending"))).all()

            async def concurrent_review(rid: uuid.UUID) -> dict:
                async with AsyncSessionLocal() as other_session:
                    return await reviews.approve_review(rid, reviews.ApproveRequest(), user, other_session)

            results = await asyncio.gather(*(concurrent_review(rid) for rid in pending))
            assert sorted(r["approved_count"] for r in results) == [0, 1]
            assert sum(r["duplicate_count"] for r in results) == 3
            assert sum(r["project_id"] is None for r in results) == 1
            assert not await scan()
            assert await scalar("SELECT count(*) FROM index_jobs WHERE status='pending'") == 1
            await ingest.process_pending_jobs(5)
            print("通过：并发批准两个含重复内容的批次，仅创建一个项目和一份索引")

            packed = io.BytesIO()
            with zipfile.ZipFile(packed, "w") as inner:
                inner.writestr("src\\中文.py", b"print(89)")
            outer_path = base / "outer.zip"
            with zipfile.ZipFile(outer_path, "w") as outer:
                outer.writestr("nested/inner.zip", packed.getvalue())
                outer.writestr("plain.py", b"print(90)")
            local = await get_adapter(source)
            group = next(item for item in await local.list_groups() if item.key == "Contest")
            candidates, issues = await local.scan_group(group)
            assert not issues
            locator = next(f.locator for f in candidates if f.file_name == "中文.py")
            assert await local.read_bytes(locator) == b"print(89)"
            legacy = {k: v for k, v in locator.items() if k != "members"}
            assert await local.read_bytes(legacy) == b"print(89)"
            assert (await approve((await scan())[0]))["approved_count"] == 2
            await ingest.process_pending_jobs(5)
            assert await scalar("SELECT count(*) FROM files WHERE origin_archive IS NOT NULL AND index_status='READY'") == 2
            assert not list(settings.temp_root_path.iterdir())
            print("通过：普通与嵌套 ZIP、新旧定位格式、中文路径、临时文件回收")
            await check_pagination_and_lines(root)
            await check_uploads(session, user)
            await check_heartbeat(session, user)
    finally:
        await dispose_all()
        await engine.dispose()


async def check_uploads(session, user) -> None:
    """校验中断、错误重传、同长度损坏、重复完成都不会产生无效审核单。"""
    from fastapi import HTTPException
    from sqlalchemy import text

    from app.api import files
    from app.core.config import settings

    data = b"hello, upload!"
    meta = await files.init_chunked_upload(files.UploadInitRequest(file_name="test.md", file_size=len(data)), user)
    uid = uuid.UUID(meta["upload_id"])
    directory = files._upload_session_dir(uid)
    body = files.UploadCompleteRequest(total_chunks=2, sha256=hashlib.sha256(data).hexdigest())

    async def put(index: int, payload: bytes, checksum: str | None = None) -> dict:
        class Request:
            async def stream(self):
                yield payload[:2]
                yield payload[2:]
        return await files.upload_chunk(uid, index, Request(), user, checksum)

    async def expect_error(call, status: int = 400) -> None:
        try:
            await call
        except HTTPException as exc:
            assert exc.status_code == status, exc.detail
            await session.rollback()
            await session.refresh(user)
        else:
            raise AssertionError("上传异常必须拒绝")

    await expect_error(put(-1, b""))
    await expect_error(put(2, b""))
    await expect_error(put(0, b"short"))
    await expect_error(put(0, data), 413)
    await expect_error(put(0, data[:8], "a" * 64))
    await put(0, data[:8], hashlib.sha256(data[:8]).hexdigest())
    await expect_error(put(0, b"oops"))
    assert (directory / "00000000.part").read_bytes() == data[:8]
    await expect_error(files.complete_chunked_upload(uid, files.UploadCompleteRequest(total_chunks=1), user, session))
    await expect_error(files.complete_chunked_upload(uid, body, user, session))
    await put(1, data[8:])
    (directory / "00000001.part").write_bytes(b"X" * len(data[8:]))
    await expect_error(files.complete_chunked_upload(uid, body, user, session))
    await put(1, data[8:])
    wrong = files.UploadCompleteRequest(total_chunks=2, sha256="0" * 64)
    await expect_error(files.complete_chunked_upload(uid, wrong, user, session))
    assert not (settings.upload_root_path / str(uid)).exists()
    assert await session.scalar(text("SELECT count(*) FROM upload_batches WHERE source_type='web_upload'")) == 0
    result = await files.complete_chunked_upload(uid, body, user, session)
    repeat = await files.complete_chunked_upload(uid, body, user, session)
    assert result["auto_approved"] is True and result["project_id"]
    assert result["review_id"] == repeat["review_id"] and repeat["auto_approved"] is True and not directory.exists()
    assert next((settings.upload_root_path / str(uid)).iterdir()).read_bytes() == data
    # 直通模式下指定 project_id 应直接挂入既有集合，不新建集合
    from fastapi import UploadFile
    extra = await files.upload_files(
        [UploadFile(io.BytesIO(b"# Extra\ncontent\n"), filename="extra.md")],
        "",
        user,
        session,
        project_id=result["project_id"],
    )
    assert extra["auto_approved"] is True and extra["project_id"] == result["project_id"]
    print("通过：分片越界、长度、缺片、摘要、重传、合并结果和重复完成，直通上传可挂入指定集合")


async def check_model_clients() -> None:
    import urllib.error
    from unittest.mock import AsyncMock
    from app.core.ai_client import AIError, BillingUnavailable, OpenAICompatibleClient
    from app.services import embedding_profiles as models
    from app.models.entities import EmbeddingProfile

    client = OpenAICompatibleClient(base_url="http://127.0.0.1:1", model="test", dim=2)

    def response(path, payload):
        assert path == "embeddings" and len(payload["input"]) <= 10
        return {"data": [{"index": i, "embedding": [1, int(t)]} for i, t in enumerate(payload["input"])][::-1]}

    with patch.object(client, "_post_json", side_effect=response) as post:
        assert await client.embed([str(i) for i in range(22)]) == [[1, i] for i in range(22)]
        assert post.call_count == 3
    for vector in ([0, 0], [1], [1, float('nan')]):
        with patch.object(client, "_post_json", return_value={"data": [{"index": 0, "embedding": vector}]}):
            try:
                await client.embed(["a"])
            except AIError:
                continue
            raise AssertionError("无效向量未拦截")
    client.provider_name = "dashscope"
    results = [{"index": 1, "relevance_score": 0.9}, {"index": 0, "relevance_score": 0.2}]
    with patch.object(client, "_post_json", return_value={"output": {"results": results}}) as post:
        assert await client.rerank("q", ["a", "b"]) == [0.2, 0.9]
        path, payload = post.call_args.args
        assert path == "services/rerank/text-rerank/text-rerank" and payload["parameters"]["top_n"] == 2
        assert payload["input"] == {"query": "q", "documents": ["a", "b"]}
        results[0]["index"] = 0
        try:
            await client.rerank("q", ["a", "b"])
        except AIError:
            pass
        else:
            raise AssertionError("重排重复编号未被拦截")
    errors = [urllib.error.HTTPError("", 400, "", {}, io.BytesIO(data)) for data in (
        b'{"error":{"code":"ServiceUnavailable"}}', b'{"code":"Arrearage"}',
    )]
    with patch("urllib.request.urlopen", side_effect=errors) as post, patch("app.core.ai_client.time.sleep"):
        try:
            await client.embed(["a"])
        except BillingUnavailable:
            assert post.call_count == 2
        else:
            raise AssertionError("欠费应向任务队列传递")
    fake = AsyncMock()
    fake.embed.side_effect = lambda items: [[int(x)] for x in items]
    profiles = [EmbeddingProfile(id=uuid.uuid4(), model_key=k, base_url="local") for k in ("a", "b")]
    with patch.object(models, "_client_for_profile", return_value=fake):
        values = await asyncio.gather(*(models._batch_index_texts(profiles[i % 2], [str(i)]) for i in range(6)))
        assert values == [[[i]] for i in range(6)] and fake.embed.await_count == 2
    print("通过：向量分批、响应乱序、非法向量、百炼原生精排、容量重试和跨档案合批隔离")


async def check_heartbeat(session, user) -> None:
    """让模型稍晚于一次心跳返回，观察独立事务可见的状态，避免真的等待任务过期。"""
    from sqlalchemy import select, text
    from app.api import reviews
    from app.core.config import settings
    from app.models.entities import ReviewTask
    from app.services import ingest

    rid = await session.scalar(select(ReviewTask.id).where(ReviewTask.status == "pending"))
    if rid is not None:
        await reviews.approve_review(rid, reviews.ApproveRequest(), user, session)
    # 默认直通入库时上传已完成自动批准，索引任务应已在队列中等待领取
    pending_ids = (await session.scalars(text(
        "SELECT id FROM index_jobs WHERE kind='ingest' AND status='pending' ORDER BY created_at"
    ))).all()
    assert pending_ids
    if len(pending_ids) > 1:
        # 只保留一个待领取任务，避免其他待处理任务干扰“并发 worker 不重复领取”的断言
        await session.execute(text(
            "UPDATE index_jobs SET status='canceled' WHERE kind='ingest' AND status='pending' AND id <> :keep"
        ), {"keep": pending_ids[0]})
        await session.commit()
    entered, resume = asyncio.Event(), asyncio.Event()
    embed = ingest.embed_texts

    async def slow_embed(*args, **kwargs):
        entered.set()
        await resume.wait()
        return await embed(*args, **kwargs)

    with patch.object(ingest, "embed_texts", new=slow_embed), patch.object(settings, "index_heartbeat_seconds", 1):
        work = asyncio.create_task(ingest.process_pending_jobs(1))
        try:
            await asyncio.wait_for(entered.wait(), 5)
            query = text("SELECT heartbeat_at FROM index_jobs WHERE status='running'")
            initial = await session.scalar(query)
            await asyncio.sleep(1.3)
            assert await session.scalar(query) > initial
            assert await ingest.claim_job(session) is None
        finally:
            resume.set()
            await work
    assert await session.scalar(text("SELECT count(*) FROM index_jobs WHERE status='running'")) == 0
    print("通过：长任务独立更新心跳，其他 worker 不重复领取")


async def check_pagination_and_lines(root: Path) -> None:
    """不用外部 S3，按 ListObjectsV2 分页契约返回两个相邻页面。"""
    from app.services.code_splitter import split_code
    from app.core.config import settings
    from app.services.ingest import _split_unit_drafts
    from app.services.parsers import iter_units
    from app.services.sources.s3 import S3Adapter
    from app.services.sources.base import SourceError

    adapter = S3Adapter({})
    first = ([], [f"{n}/" for n in range(1000)], True, "next-page")
    second = ([], ["999/", "1000/"], False, None)
    with patch.object(adapter, "_list_page", side_effect=[first, second]) as pages:
        groups = await adapter.list_groups()
        assert len(groups) == 1001 and groups[-1].key == "1000/"
        assert pages.call_args.kwargs["continuation"] == "next-page"
    with patch.object(adapter, "_list_page", side_effect=[first, first]):
        try:
            await adapter.list_groups()
        except SourceError:
            pass
        else:
            raise AssertionError("S3 返回重复页时应停止")
    lines = ["" if i % 7 == 0 else f"    // sample line {i:03d} - sample body" for i in range(100)]
    lines[37] = "func foo() {"
    for language in ("go", "java"):
        blocks = split_code("\n".join(lines), language)
        assert len(blocks) > 2
        covered = set()
        for block in blocks:
            assert block.text.splitlines() == lines[block.start_line - 1:block.end_line]
            covered.update(range(block.start_line - 1, block.end_line))
        assert all(not line or i in covered for i, line in enumerate(lines))
    big = root / "stream.go"
    big.write_text("\n".join(lines), encoding="utf-8")
    with patch.object(settings, "parse_max_code_bytes", 1):
        units = list(iter_units(big.name, big, language="go", doc_type="code"))
        assert len(units) >= 2
        for unit in units:
            for draft in _split_unit_drafts(unit):
                assert draft.text.splitlines() == lines[draft.start_line - 1:draft.end_line]
    print("通过：S3 跨页 1001 个目录、令牌异常、Java 和 Go 及超限流式源码行号")


if __name__ == "__main__":
    logging.getLogger("myrag.ingest").setLevel(logging.CRITICAL)
    run()
