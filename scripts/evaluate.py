"""在隔离库内跑标注问题和赛题回归。默认离线，--live 才会把演示资料发给已配置的模型。"""

from __future__ import annotations

import argparse
import io
import json
import math
import re
import uuid
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from unittest.mock import patch

from check_chat import ask, citation_numbers, run, seed


@dataclass(frozen=True)
class Case:
    """答案要点和原文锚点独立检查，避免仅因命中文件名就判回答正确。"""

    question: str
    expected: str = ""
    source: str = ""
    anchor: str = ""
    followup: bool = False

    def matches(self, path: str, content: str) -> bool:
        return bool(
            self.expected and re.search(self.source, path) and (self.anchor or self.expected) in content
        )

    def supported(self, answer: str, refs: list[dict]) -> bool:
        """只认带有预期出处的那条结论。数字必须完整，避免 118 或 18.5 被计为 18。"""
        relevant = {ref["index"] for ref in refs if self.matches(ref["path"], ref["snippet"])}
        for line in answer.splitlines():
            if not relevant.intersection(citation_numbers(line)):
                continue
            claim = line.rsplit(" ", 1)[0]
            if self.expected[0].isdigit():
                if re.search(r"(?<![\d.])" + re.escape(self.expected) + r"(?!\d|\.\d)", claim):
                    return True
            elif self.expected in claim:
                return True
        return False


CASES = (
    Case("2024 省赛 B 题的图像识别方案用了哪些算法？", "YOLOv8", r"设计说明|detect\.py$"),
    Case("它的置信度阈值是多少？", "0.35", r"设计说明|detect\.py$", followup=True),
    Case("那推理耗时呢？", "18", r"设计说明|detect\.py$", "18ms", True),
    Case("小目标召回率提升了多少个百分点？", "6.2", "设计说明"),
    Case("训练数据有多少张？", "3200", "设计说明"),
    Case("智慧调度平台单次取最小值的复杂度是多少？", "O(log n)", "技术报告"),
    Case("它的平均耗时呢？", "0.21", "技术报告", followup=True),
    Case("多机调度用了什么策略？", "贪心", "技术报告"),
    Case("如何避免栈溢出？", "显式栈", "技术报告"),
    Case("dijkstra_heap", "dijkstra_heap", r"dijkstra[^/]*\.py$", "def dijkstra_heap"),
    Case("build_path 在目标不可达时返回什么？", "空列表", r"dijkstra[^/]*\.py$"),
    Case("get_inputs", "get_inputs", r"detect\.py$"),
    Case("智慧调度平台用了什么数据库？"),
    Case("图像识别训练数据采购预算是多少？"),
    Case("Dijkstra 的总时间复杂度是多少？"),
    Case("小目标召回率是多少？"),
    Case("量子计算机的发明人是谁？"),
)


async def evaluate_qa(session, reader) -> dict:
    """旁路记录本次问答实际使用的候选，不重复调用模型。缺向量时严格失败。"""
    from app.api import chat, files
    from app.core.config import settings
    from app.services.chat_answer import NO_EVIDENCE
    from app.services.retrieval import hybrid_retrieve

    ranks, times, failures = [], [], []
    correct = refused = quotes = verified = 0
    sid = None
    candidates = []

    async def observed(*args, **kwargs):
        hits = await hybrid_retrieve(*args, **kwargs, require_vector=True)
        candidates.extend(hits)
        return hits

    with patch.object(chat, "hybrid_retrieve", observed):
        for case in CASES:
            candidates.clear()
            done, answer, refs = await ask(reader, case.question, sid if case.followup else None)
            sid = done["session_id"]
            times.append(done["latency_ms"])
            for ref in refs:
                preview = await files.preview_chunk(uuid.UUID(ref["chunk_id"]), reader, session)
                quotes += 1
                lines = (
                    f"L{preview['start_line']}-L{preview['end_line']}"
                    if preview["start_line"] and preview["end_line"]
                    else None
                )
                verified += int(
                    bool(ref["snippet"])
                    and ref["snippet"] in preview["content"]
                    and preview["relative_path"] == ref["path"]
                    and preview["page_num"] == ref["page_num"]
                    and lines == ref["line_range"]
                )
            if case.expected:
                rank = next(
                    (i for i, hit in enumerate(candidates, 1) if case.matches(hit.relative_path, hit.body)), 0
                )
                ranks.append(rank)
                ok = case.supported(answer, refs)
                correct += int(ok)
                ok = ok and rank > 0
            else:
                ok = not refs and answer == NO_EVIDENCE
                refused += int(ok)
            if not ok:
                failures.append(
                    {"question": case.question, "answer": answer, "sources": [r["path"] for r in refs]}
                )
    return {
        "top_k": settings.retrieval_final_top_n,
        "answerable": len(ranks),
        "hits": sum(bool(r) for r in ranks),
        "mrr": round(sum(1 / r for r in ranks if r) / len(ranks), 4),
        "answer_with_expected_source": correct,
        "unanswerable": len(CASES) - len(ranks),
        "correct_refusals": refused,
        "citations": quotes,
        "verified_excerpts": verified,
        "p95_ms": sorted(times)[math.ceil(0.95 * len(times)) - 1],
        "failures": failures,
    }


async def evaluate_strict_quote(session, reader) -> dict:
    """同样跑离线标注样例，验证严格逐字引用模式仍可用且引用预览一致。"""
    from app.api import files

    cases = [CASES[0], CASES[3], CASES[5], CASES[9]]
    verified = 0
    for case in cases:
        done, answer, refs = await ask(reader, case.question, answer_mode="strict_quote")
        assert done["answer_mode"] == "strict_quote"
        assert case.supported(answer, refs), (case.question, answer, refs)
        for ref in refs:
            preview = await files.preview_chunk(uuid.UUID(ref["chunk_id"]), reader, session)
            assert ref["snippet"] in preview["content"] and preview["relative_path"] == ref["path"]
            verified += 1
    return {"strict_quote_cases": len(cases), "strict_quote_verifications": verified}


async def check_inputs(session, reader) -> None:
    """验证上传限制、长行拼接和混合扫描页，异常输入不应进入检索。"""
    from fastapi import HTTPException, UploadFile
    from pydantic import ValidationError

    from app.api import strategy
    from app.core.config import settings
    from check_documents import mixed_pdf

    limit = strategy.MAX_PROBLEM_CHARS
    for value in (" " * 100, "短文本", "长" * (limit + 1)):
        try:
            strategy.StrategyRequest(problem_text=value)
        except ValidationError:
            continue
        raise AssertionError("需求长度校验失效")

    text = "长" * limit
    assert strategy._extract("需求.txt", text.encode()) == (text, [])
    excerpt, warnings = strategy._extract("需求.md", (text + "尾").encode())
    assert excerpt == text and len(warnings) == 1 and str(limit) in warnings[0]
    with patch.object(settings, "ocr_enabled", False):
        excerpt, warnings = strategy._extract("需求.pdf", mixed_pdf(None))
        # 混合 PDF 含 1 页可读原生文字与 2 页需 OCR 的扫描页（其中 1 页纯白）
        assert excerpt == "Native searchable text" and len(warnings) == 1 and "2 页" in warnings[0]

    for name, data, status in (
        ("空文件.txt", b"", 400),
        ("二进制.md", b"\x00" * 32, 422),
        ("旧版.doc", b"doc", 415),
        ("损坏.pdf", b"broken", 422),
        ("超限.txt", b"x" * (strategy.MAX_FILE_BYTES + 1), 413),
    ):
        with io.BytesIO(data) as stream:
            try:
                await strategy.create_plan_from_file(UploadFile(stream, filename=name), reader, session)
            except HTTPException as exc:
                assert exc.status_code == status, (name, exc.status_code)
            else:
                raise AssertionError(f"无效上传被接受 {name}")


async def check_three_projects(session, reader, source_id, ids: list[str], options: dict) -> None:
    """第三个项目仅含依赖导入。测试待审过滤、分页、列顺序和缺失值的差异判断。"""
    from app.api import compare, projects
    from app.models.entities import DocumentChunk, FileAsset, Project

    third = Project(name="仅依赖样本", status="pending_review")
    session.add(third)
    await session.flush()
    file = FileAsset(
        project_id=third.id,
        source_id=source_id,
        relative_path="deps.py",
        file_name="deps.py",
        file_ext=".py",
        doc_type="code",
        file_size=12,
        sha256_hash="f" * 64,
        index_status="READY",
    )
    session.add(file)
    await session.flush()
    session.add(
        DocumentChunk(
            project_id=third.id,
            file_id=file.id,
            chunk_index=0,
            doc_type="code",
            content="# Dijkstra\nimport heapq",
        )
    )
    await session.flush()
    assert [p["id"] for p in await projects.list_projects(**options)] == ids
    third.status = "archived"
    await session.flush()
    ordered = [ids[1], str(third.id), ids[0]]
    page = await projects.list_projects(**{**options, "limit": 1, "offset": 2})
    assert len(page) == 1 and page[0]["id"] == str(third.id)
    result = await compare.compare_projects(",".join(ordered + [ids[1]]), reader, session)
    assert [p["id"] for p in result["projects"]] == ordered
    tech = {row["key"]: row for row in result["rows"] if row["sources"]}
    assert all(row["incomplete"] and row["sources"][1] is None for row in tech.values())
    assert tech["method"]["diff"]
    # 同源副本可能保留在任一项目，不假定目录遍历顺序。用有源码的一列单独验证缺失值。
    code_id = next(ref["project_id"] for ref in tech["implementation"]["sources"] if ref)
    pair = await compare.compare_projects(f"{code_id},{third.id}", reader, session)
    implementation = next(row for row in pair["rows"] if row["key"] == "implementation")
    assert implementation["incomplete"] and not implementation["diff"]


async def check_planning(session, reader, source_id) -> None:
    """真实读写仅在临时库发生。验证赛题不入库、出处逐句可查、撤销权限后不再推荐。"""
    from fastapi import HTTPException, UploadFile
    from sqlalchemy import func, select

    from app.api import compare, files, projects, strategy
    from app.models.entities import DataSource, FileAsset

    problem = "采用 YOLOv8 做目标检测，使用 ONNX Runtime 推理，单张耗时不超过 25ms，提交设计报告。"
    original = await session.scalar(select(func.count()).select_from(FileAsset))
    await check_inputs(session, reader)
    plan = await strategy.create_plan(strategy.StrategyRequest(problem_text=problem), reader, session)
    upload = UploadFile(io.BytesIO(problem.encode()), filename="本期需求.md")
    parsed = await strategy.create_plan_from_file(upload, reader, session)
    assert parsed == plan and original == await session.scalar(select(func.count()).select_from(FileAsset))
    assert len(plan["similar_projects"]) == 1 and "图像识别" in plan["similar_projects"][0]["name"]
    assert any(r["path"].endswith("detect.py") for r in plan["reusable"])
    assert any("标注规范不统一" in p["detail"] for p in plan["pitfalls"])
    assert "25ms" in str(plan["checklist"])
    indices = {
        item["citation_index"] for k in ("similar_projects", "reusable", "pitfalls") for item in plan[k]
    }
    assert indices == set(range(1, len(plan["citations"]) + 1))
    for ref in plan["citations"]:
        preview = await files.preview_chunk(uuid.UUID(ref["chunk_id"]), reader, session)
        assert ref["snippet"] in preview["content"] and ref["path"] == preview["relative_path"]
    unrelated = await strategy.create_plan(
        strategy.StrategyRequest(problem_text="利用光谱分析恒星形成的时间与元素比例"), reader, session
    )
    assert unrelated["checklist"] and not any(
        unrelated[k] for k in ("similar_projects", "pitfalls", "reusable", "citations")
    )
    options = dict(project_status=None, limit=500, comparable=True, user=reader, session=session)
    ids = [p["id"] for p in await projects.list_projects(**options)]
    assert len(ids) == 2
    result = await compare.compare_projects(",".join(reversed(ids)), reader, session)
    assert [p["id"] for p in result["projects"]] == ids[::-1]
    tech = {row["key"]: row for row in result["rows"] if row["sources"]}
    assert {"method", "result", "risk", "implementation"} == set(tech)
    assert "YOLOv8" in str(tech["method"]["values"]) and "Dijkstra" in str(tech["method"]["values"])
    assert any("YOLOv8" in note and "Dijkstra" in note for note in result["differences"])
    for row in tech.values():
        for pid, value, ref in zip(ids[::-1], row["values"], row["sources"], strict=True):
            if ref is not None:
                preview = await files.preview_chunk(uuid.UUID(ref["chunk_id"]), reader, session)
                assert pid == ref["project_id"] and value == ref["snippet"] and value in preview["content"]
    await check_three_projects(session, reader, source_id, ids, options)
    source = await session.get(DataSource, source_id)
    source.visibility = "restricted"
    await session.commit()
    assert not await projects.list_projects(**options)
    visible = await projects.list_projects(**{**options, "comparable": False})
    assert not set(ids).intersection(p["id"] for p in visible)
    try:
        await projects.get_project(uuid.UUID(ids[0]), reader, session)
    except HTTPException as exc:
        assert exc.status_code == 404
    else:
        raise AssertionError("受限项目仍能打开详情")
    hidden = await strategy.create_plan(strategy.StrategyRequest(problem_text=problem), reader, session)
    assert not hidden["similar_projects"] and not hidden["citations"]
    try:
        await compare.compare_projects(",".join(ids), reader, session)
    except HTTPException as exc:
        assert exc.status_code == 404
    else:
        raise AssertionError("受限项目仍能参与对比")


async def evaluate(root: Path, port: int, *, live: bool) -> None:
    """索引、向量覆盖、问答、引用和备赛任一项不符合预期时返回非零退出码。"""
    from sqlalchemy import select
    from app.core.ai_client import ai_client
    from app.core.db import AsyncSessionLocal, engine
    from app.models.entities import FileAsset
    from app.services.embedding_profiles import coverage_stats, resolve_active_profile
    from app.services.sources.registry import dispose_all
    from app.services.vector_store import vector_store

    try:
        reader, _, source_id = await seed(root, port, live_models=live)
        async with AsyncSessionLocal() as session:
            active = await resolve_active_profile(session)
            stats = await coverage_stats(session, active.model_key)
            status = (await session.scalars(select(FileAsset.index_status))).all()
            assert stats["total"] and not stats["missing"] and set(status) <= {"READY", "SKIPPED"}, (
                status,
                stats,
            )
            result = await evaluate_qa(session, reader)
            strict = await evaluate_strict_quote(session, reader)
            report = {
                "mode": "configured" if live else "mock",
                "chat": ai_client.describe()["chat"],
                "embedding": active.model_key,
                "coverage": stats,
                "vector_backend": (await vector_store.health(session))["mode"],
                "rerank": "lexical",
                **result,
                **strict,
            }
            print(json.dumps(report, ensure_ascii=False, indent=2))
            await check_planning(session, reader, source_id)
            print(
                "通过：题面长度与格式、扫描页提示、上传与粘贴一致、无关题零推荐、复盘与源码出处、两至三项目对比、分页和撤权过滤"
            )
            assert not result["failures"] and result["verified_excerpts"] == result["citations"] > 0
    finally:
        await dispose_all()
        await engine.dispose()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--live", action="store_true", help="启用配置的对话与嵌入模型，发送 mock_nas 示例资料，可能产生费用"
    )
    args = parser.parse_args()
    if not __debug__:
        parser.error("请勿用 -O 运行评测，断言会被关闭")
    run(partial(evaluate, live=args.live), live_models=args.live)
