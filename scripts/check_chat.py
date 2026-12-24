"""在独立临时库验证中文问答。用法与 check_ingest.py 相同，不读取开发库。"""

from __future__ import annotations

import json
import re
import shutil
import uuid
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

from check_ingest import ROOT, run


def citation_numbers(answer: str) -> set[int]:
    """只检查行末角标，正文中的数组下标须保留为代码。"""
    return {int(n) for suffix in re.findall(r" ((?:\[\d+\])+)$", answer, re.MULTILINE)
            for n in re.findall(r"\[(\d+)\]", suffix)}


async def seed(root: Path, port: int, *, live_models: bool = False):
    from sqlalchemy import select

    from app.api import reviews
    from app.core.config import settings
    from app.core.db import AsyncSessionLocal, engine
    from app.models.entities import DataSource, ReviewTask, User
    from app.services import embedding_profiles, ingest, scan_queue
    from app.services.sources.registry import ensure_builtin_sources

    assert engine.url.port == port and settings.nas_root_path == root / "data"
    providers = (settings.ai_chat_provider_resolved, settings.ai_embed_provider_resolved)
    if live_models:
        if "mock" in providers or settings.ai_fallback_to_mock or not all((settings.ai_chat_model, settings.ai_embed_model)):
            raise RuntimeError("正式评测需要配置非 Mock 对话和向量模型及模型名，并关闭模拟降级")
    else:
        assert providers == ("mock", "mock")
    assert settings.ai_rerank_provider_resolved == "mock"
    settings.index_units_per_claim = 20
    shutil.copytree(ROOT / "mock_nas", root / "data")
    async with AsyncSessionLocal() as session:
        user = User(username="reader", display_name="Reader", role="member", status="active", password_hash="disabled")
        admin = User(username="curator", display_name="Curator", role="admin", status="active", password_hash="disabled")
        session.add_all([admin, user])
        await ensure_builtin_sources(session)
        await embedding_profiles.sync_env_profile(session)
        source = await session.scalar(select(DataSource).where(DataSource.kind == "local"))
        await scan_queue.execute_scan(session, source, admin.id)
        reviews_by_date = await session.scalars(select(ReviewTask.id).order_by(ReviewTask.created_at))
        for rid in reviews_by_date.all():
            review = await session.get(ReviewTask, rid)
            # 默认直通入库的批次已自动批准并留下 approved 记录，只需处理人工审核留下的待审单
            if review is not None and review.status == "pending":
                await reviews.approve_review(rid, reviews.ApproveRequest(), admin, session)
        await ingest.process_pending_jobs(30)
        return user, admin, source.id


async def ask(
    user, query: str, sid: str | None = None, answer_mode: str | None = None, **filters
) -> tuple[dict, str, list[dict]]:
    from app.api import chat
    from app.core.config import settings

    expected_mode = answer_mode or settings.chat_default_answer_mode
    request = chat.ChatRequest(
        query=query,
        session_id=sid,
        filters=chat.ChatFilters(**filters),
        answer_mode=answer_mode,
    )
    response = await chat.chat_stream(request, user)
    events = [(event["event"], json.loads(event["data"])) async for event in response.body_iterator]
    assert events[0][0] == "session" and events[-1][0] == "done", events
    done = events[-1][1]
    assert done["answer_mode"] == expected_mode
    refs = None
    answer = ""
    for kind, data in events:
        if kind == "citations":
            refs = data
        if kind == "delta":
            assert refs is not None
            answer += data["content"]
            assert all(1 <= n <= len(refs) for n in citation_numbers(answer))
    assert answer and refs is not None
    assert citation_numbers(answer) == {r["index"] for r in refs}
    stored = (await chat.list_messages(uuid.UUID(done["session_id"]), user))[-1]
    assert (
        stored["content"] == answer
        and stored["citations"] == refs
        and stored["id"] == done["message_id"]
        and stored["answer_mode"] == expected_mode
    )
    return done, answer, refs


async def checks(root: Path, port: int) -> None:
    from sqlalchemy import select

    from app.api import chat, files
    from app.core.ai_client import ai_client
    from app.core.db import AsyncSessionLocal, engine
    from app.models.entities import ChatMessage, DataSource
    from app.services import retrieval
    from app.services.sources.registry import dispose_all

    try:
        reader, admin, source_id = await seed(root, port)
        examples = [
            ("2024 省赛 B 题的图像识别方案用了哪些算法？", "YOLOv8"),
            ("智慧调度平台单次取最小值的复杂度是多少？", "O(log n)"),
            ("置信度阈值是多少？", "0.35"),
            ("小目标召回率提升了多少个百分点？", "6.2"),
            ("训练数据有多少张？", "3200"),
            ("多机调度用了什么策略？", "贪心"),
            ("如何避免栈溢出？", "显式栈"),
            ("怎么提前终止搜索？", "提前终止"),
            ("dijkstra_heap", "def dijkstra_heap"),
            ("build_path 在目标不可达时返回什么？", "空列表"),
            ("get_inputs", "get_inputs()[0].name"),
            ("推理耗时是多少ms？", "18ms"),
            ("小目标召回率提高了多少？", "6.2 个百分点"),
        ]
        async with AsyncSessionLocal() as session:
            for question, expected in examples:
                _, answer, refs = await ask(reader, question)
                assert expected in answer and refs, (question, answer)
                for ref in refs:
                    preview = await files.preview_chunk(uuid.UUID(ref["chunk_id"]), reader, session)
                    assert ref["snippet"] in preview["content"] and preview["relative_path"] == ref["path"]
                    if ref["line_range"]:
                        assert ref["line_range"] == f"L{preview['start_line']}-L{preview['end_line']}"
            print(f"通过：{len(examples)} 个中文、英文函数名和数字问题，逐条核对引用正文、路径、行号和历史记录")

            with patch.object(retrieval, "embed_texts", side_effect=RuntimeError("模拟向量服务离线")):
                _, answer, _ = await ask(reader, "怎么提前终止搜索？")
                assert "提前终止" in answer
            print("通过：向量离线时中文短语仍可命中")

            first, _, _ = await ask(reader, examples[0][0])
            sid = first["session_id"]
            with patch.object(ai_client, "chat", wraps=ai_client.chat) as generate:
                for query, value in [("它的置信度阈值是多少？", "0.35"), ("那推理耗时呢？", "18ms")]:
                    result, answer, refs = await ask(reader, query, sid)
                    assert result["session_id"] == sid and "图像识别" in result["rewritten_query"]
                    assert value in answer and all("图像识别" in ref["project"] for ref in refs), answer
                roles = [m["role"] for m in generate.call_args.args[0]]
                assert roles == ["system", "user", "assistant", "user", "assistant", "user"]
            switched, answer, _ = await ask(reader, examples[1][0], sid)
            assert "图像识别" not in switched["rewritten_query"] and "O(log n)" in answer
            _, answer, refs = await ask(reader, "它的平均耗时呢？", sid)
            assert "0.21" in answer and all("智慧调度" in r["project"] for r in refs)
            assert (await chat.list_sessions(reader))[0]["id"] == sid
            print("通过：连续追问、历史上下文、显式换项目、最近活跃排序")

            first, _, refs = await ask(reader, examples[2][0])
            _, answer, pinned = await ask(reader, "解释一下引用 [2]", first["session_id"])
            assert pinned[0]["chunk_id"] == refs[1]["chunk_id"] and "CONF_THRESHOLD" in answer
            for query, index in [("前者的阈值是多少？", 0), ("后者的原文是什么？", 1)]:
                first, _, refs = await ask(reader, examples[2][0], source_ids=[source_id])
                _, answer, pinned = await ask(reader, query, first["session_id"], source_ids=[source_id])
                assert len(pinned) == 1 and pinned[0]["chunk_id"] == refs[index]["chunk_id"], answer
            first, _, refs = await ask(reader, "图像识别项目用了什么模型？")
            _, answer, more = await ask(reader, "继续", first["session_id"])
            assert more[0]["chunk_id"] == refs[0]["chunk_id"] and "3200" in answer
            first, _, refs = await ask(reader, "dijkstra_heap")
            for query, expected in [("这个函数有什么作用？", "最短距离"), ("它的返回值是什么？", "return dist, prev")]:
                _, answer, pinned = await ask(reader, query, first["session_id"])
                assert pinned[0]["chunk_id"] == refs[0]["chunk_id"] and expected in answer, answer
            print("通过：指定第二条引用、前者与后者、同段续读、源码函数说明与返回值")

            # 模拟早期整篇入库的索引，确保同一分块中的其他小节不会串入本节答案。
            allocation, _, refs = await ask(reader, "多机调度用了什么策略？")
            chunks = await retrieval.visible_chunks(session, [uuid.UUID(refs[0]["chunk_id"])], retrieval.SearchFilters())
            report = next(iter(chunks.values()))
            legacy = replace(report, section_path=None, content=(root / "data" / report.relative_path).read_text(encoding="utf-8"))
            with patch.object(chat, "hybrid_retrieve", return_value=[legacy]):
                _, answer, _ = await ask(reader, "多机调度怎么做的？")
                assert "贪心" in answer
                with patch.object(ai_client, "chat", side_effect=AssertionError("不能用最短路耗时回答多机调度问题")):
                    assert not (await ask(reader, "多机调度的平均耗时是多少？"))[2]
                    assert not (await ask(reader, "它的平均耗时呢？", allocation["session_id"]))[2]
            print("通过：旧报告整篇分块时，按章节提取原句，不把其他章节的指标用于当前话题")

            # 构造历史中同时引用两个项目、生成被取消和本轮缩小筛选范围的情况。
            mixed, _, left = await ask(reader, examples[2][0])
            _, _, right = await ask(reader, examples[1][0])
            last = await session.get(ChatMessage, uuid.UUID(mixed["message_id"]))
            last.citations = [left[0], {**right[0], "index": 2}]
            await session.commit()
            interrupted, _, _ = await ask(reader, examples[2][0])
            stream = await chat.chat_stream(chat.ChatRequest(query=examples[1][0], session_id=interrupted["session_id"]), reader)
            async for event in stream.body_iterator:
                if event["event"] == "status" and json.loads(event["data"])["step"] == "generating":
                    await stream.body_iterator.aclose()
                    break
            else:
                raise AssertionError("没有进入可中断的生成阶段")
            narrowed, _, _ = await ask(reader, examples[2][0])
            with patch.object(ai_client, "chat", side_effect=AssertionError("不应调用生成模型")):
                _, answer, refs = await ask(reader, "它的耗时呢？", mixed["session_id"])
                assert not refs and "多个集合" in answer
                assert not (await ask(reader, "它的阈值呢？", interrupted["session_id"]))[2]
                assert not (await ask(reader, "解释引用[2]", narrowed["session_id"], source_ids=[]))[2]
                for query in ["量子计算机的发明人是谁？", "图像识别项目的采购预算是多少？", "智慧调度平台获奖奖金是多少？",
                              "Dijkstra 的发明人是谁？", "该项目负责人是谁？", "[99] 说了什么？",
                              "图像识别训练数据采购预算是多少？", "智慧调度平台用了什么数据库？",
                              "图像识别项目的置信度阈值由谁决定？", "Dijkstra 的论文使用了哪些算法？",
                              "Dijkstra 的总时间复杂度是多少？", "智慧调度平台的调度算法复杂度是多少？",
                              "小目标召回率是多少？", "小目标召回率下降了多少？"]:
                    _, answer, refs = await ask(reader, query, sid)
                    assert not refs, (query, answer)
                assert not (await ask(reader, "它的平均耗时呢？"))[2]
                assert not (await ask(reader, "那推理耗时呢？"))[2]
                assert not (await ask(reader, "它的平均耗时呢？", sid, source_ids=[]))[2]
                assert not (await ask(reader, "YOLOv8", year=2025))[2]
                assert not (await ask(reader, "YOLOv8", source_ids=[uuid.uuid4()]))[2]
                other, _, refs = await ask(admin, "它的平均耗时呢？", sid)
                assert not refs and other["session_id"] != sid
            _, answer, refs = await ask(reader, "解释一下引用[2]", mixed["session_id"])
            assert len(refs) == 1 and refs[0]["chunk_id"] == right[0]["chunk_id"] and "O(log n)" in answer
            print("通过：无关问题、缺失事实、无效引用、空范围、新会话和跨用户隔离均不调用生成模型")

            async def bad_model(messages):
                for delta in ["没有角标的断言\n", "阈值为 0.99 [1]\n", "阈值为 0.35 [", "99]\n"]:
                    yield delta

            from app.services.chat_answer import NO_EVIDENCE

            with patch.object(ai_client, "chat", new=bad_model):
                _, answer, refs = await ask(reader, examples[2][0])
                # grounded 模式下没有通过核对的引用时统一拒答
                assert not refs and "0.99" not in answer and answer == NO_EVIDENCE

            async def second_only(messages):
                entry = json.loads(messages[-1]["content"])["资料"][1]
                yield entry["摘录"] + " ["
                yield "2"
                yield "]\n错误引用 [71]"

            with patch.object(ai_client, "chat", new=second_only):
                _, answer, refs = await ask(reader, examples[2][0])
                assert len(refs) == 1 and refs[0]["index"] == 1 and "[1]" in answer and "错误引用" not in answer

            async def paraphrase(messages):
                yield "置信度阈值为 0.35 [1]["
                yield "2]。\n置信度阈值取 0.35，获得冠军。 [1]"

            with patch.object(ai_client, "chat", new=paraphrase):
                _, answer, refs = await ask(reader, examples[2][0])
                assert answer == "置信度阈值为 0.35 [1][2]" and len(refs) == 2, answer

            async def mixed_numbers(messages):
                yield "平均耗时从 1.8 秒上升到 0.21 秒。 [1]\n平均耗时从 0.21 秒下降到 1.8 秒。 [1]\n"
                yield "平均耗时为 2000。 [1]\n平均耗时为 1.8 秒。 [1]\n平均耗时下降到 1.8 秒。 [1]\n"
                yield "平均耗时为 0.21 毫秒。 [1]\n平均耗时为 0.21 秒。 [1]"

            with patch.object(ai_client, "chat", new=mixed_numbers):
                _, answer, refs = await ask(reader, "智慧调度平台的平均耗时是多少？")
                assert answer == "平均耗时为 0.21 秒 [1]", answer

            async def mixed_rates(messages):
                yield "小目标召回率为 6.2 个百分点。 [1]\n小目标召回率提升 6.2%。 [1]\n小目标召回率提升 6.2 个百分点。 [1]"

            with patch.object(ai_client, "chat", new=mixed_rates):
                _, answer, _ = await ask(reader, "小目标召回率提高了多少？")
                assert answer == "小目标召回率提升 6.2 个百分点 [1]", answer

            async def grounded_summary(messages):
                yield "图像识别方案采用 YOLOv8 做目标检测。 [1]\n"
                yield "训练数据由队员自行标注 3200 张，并使用余弦退火学习率。 [1]\n"
                yield "平均耗时从 1.8 秒上升到 0.21 秒。 [1]\n"

            with patch.object(ai_client, "chat", new=grounded_summary):
                done, answer, refs = await ask(reader, "2024 省赛 B 题的图像识别方案用了哪些算法？")
                assert done["answer_mode"] == "grounded"
                assert "YOLOv8" in answer and "3200" in answer and "上升到" not in answer, answer
                assert refs and [r["index"] for r in refs] == list(range(1, len(refs) + 1))
            with patch.object(ai_client, "chat", new=grounded_summary):
                done, answer, refs = await ask(
                    reader, "2024 省赛 B 题的图像识别方案用了哪些算法？", answer_mode="strict_quote"
                )
                assert done["answer_mode"] == "strict_quote"
                # 严格逐字模式不接受归纳性改写，整句被拒绝时返回未能核对提示
                assert "YOLOv8 做目标检测" not in answer and answer and "0.21" not in answer, answer

            _, _, refs = await ask(reader, "推理耗时是多少ms？")
            chunks = await retrieval.visible_chunks(session, [uuid.UUID(refs[0]["chunk_id"])], retrieval.SearchFilters())
            base = next(iter(chunks.values()))
            single_value = replace(
                base,
                section_path=None,
                content="单张推理耗时从 42ms 降到 18ms，显存占用为 1.2GB。",
            )

            async def single_number(messages):
                yield "优化后单张推理耗时为 18。 [1]\n"
                yield "优化前单张推理耗时为 42。 [1]\n"
                yield "优化后单张推理耗时为 42。 [1]\n"
                yield "优化后单张推理耗时为 18s。 [1]\n"

            with patch.object(chat, "hybrid_retrieve", return_value=[single_value]):
                with patch.object(ai_client, "chat", new=single_number):
                    done, answer, refs = await ask(reader, "推理耗时是多少ms？")
                    assert done["answer_mode"] == "grounded"
                    assert answer == "优化后单张推理耗时为 18 [1]\n\n优化前单张推理耗时为 42 [1]", answer
                    assert refs and len(refs) == 1
            print("通过：拒绝无角标、越界和原文数值不符的结论，跨包角标仅保留实际引用并重编号")
            print("通过：grounded 归纳总结接纳合理改写、拒绝颠倒方向，strict_quote 维持逐字严格核对")
            print("通过：grounded 单值变化纯数字可匹配带单位同值，拒绝变化前值与单位不符")

            latest, _, _ = await ask(reader, examples[1][0])
            source = await session.scalar(select(DataSource).where(DataSource.id == source_id))
            source.visibility = "restricted"
            await session.commit()
            rows = await chat.list_messages(uuid.UUID(sid), reader)
            assert all(not m["citations"] and "0.21" not in m["content"] for m in rows)
            assert not (await ask(reader, "它的平均耗时呢？", latest["session_id"]))[2]
            print("通过：可见范围变化后旧引用不会传入追问或展示旧正文")
    finally:
        await dispose_all()
        await engine.dispose()


if __name__ == "__main__":
    run(checks)
