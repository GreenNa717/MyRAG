"""备赛军师接口。

两个入口共用同一套生成逻辑（`services.strategy.build_strategy_plan`）：
  * POST /api/strategy/plan        —— 粘贴赛题文字
  * POST /api/strategy/plan/file   —— 直接传赛题文件（PDF / Word / PPT / 纯文本）

文件入口只做「解析出正文」，不生成审核单、不落库，属于纯只读分析。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.db import get_session
from app.models.entities import User
from app.services.classify import decode_text
from app.services.parsers import DocumentParseError, parse_document
from app.services.permissions import allowed_source_ids
from app.services.strategy import build_strategy_plan

router = APIRouter(prefix="/api/strategy", tags=["strategy"])

# 赛题正文长度上限，防止误贴整本手册
MAX_PROBLEM_CHARS = 20000
# 上传解析后截断长度，避免超长赛题把清单算爆
MAX_FILE_BYTES = 20 * 1024 * 1024


class StrategyRequest(BaseModel):
    """粘贴赛题文本的入参。"""

    problem_text: str = Field(min_length=10, max_length=MAX_PROBLEM_CHARS)


@router.post("/plan")
async def create_plan(
    body: StrategyRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """根据粘贴的赛题文字生成《备赛开局清单》。"""
    allowed = await allowed_source_ids(session, user)
    return await build_strategy_plan(session, body.problem_text, source_ids=allowed)


@router.post("/plan/file")
async def create_plan_from_file(
    file: UploadFile = File(..., description="赛题文件：pdf / docx / pptx / md / txt"),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """上传赛题文件生成清单。文件只在内存里解析，不写入磁盘。"""
    raw = await file.read()
    if not raw:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "文件是空的")
    if len(raw) > MAX_FILE_BYTES:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "文件超过 20MB 上限")

    name = file.filename or "problem.txt"
    try:
        parsed = parse_document(name, raw)
    except DocumentParseError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc

    if parsed is None:
        problem_text = decode_text(raw)
    else:
        problem_text = "\n\n".join(block.text for block in parsed)

    problem_text = problem_text.strip()[:MAX_PROBLEM_CHARS]
    if len(problem_text) < 10:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, "没能从文件里读到足够的赛题文字"
        )

    allowed = await allowed_source_ids(session, user)
    return await build_strategy_plan(session, problem_text, source_ids=allowed)
