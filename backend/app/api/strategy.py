"""专题规划只读取输入，不登记文件或写入索引。"""

from __future__ import annotations

import asyncio
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.db import get_session
from app.models.entities import User
from app.services.parsers import DocumentParseError, LEGACY_OFFICE_EXTS, iter_units
from app.services.permissions import allowed_source_ids
from app.services.strategy import build_strategy_plan

router = APIRouter(prefix="/api/strategy", tags=["strategy"])
MAX_PROBLEM_CHARS = 20000
MAX_FILE_BYTES = 20 * 1024 * 1024
FORMATS = {".pdf", ".docx", ".pptx", ".md", ".txt"}


class StrategyRequest(BaseModel):
    """专题规划入参：课题、工程需求或业务目标正文。"""

    problem_text: str = Field(min_length=10, max_length=MAX_PROBLEM_CHARS)

    @field_validator("problem_text", mode="before")
    @classmethod
    def clean_problem(cls, value):
        return value.strip() if isinstance(value, str) else value


def _extract(name: str, raw: bytes) -> tuple[str, list[str]]:
    """在工作线程逐页提取，显式告知跳过的页和截断范围，避免误以为分析了全文。"""
    if Path(name).suffix.lower() in (".txt", ".md") and b"\x00" in raw:
        raise DocumentParseError("文件不是可读的纯文本，请另存为 UTF-8 文件")
    parts, warnings = [], []
    length = skipped = 0
    reason = ""
    continued = False
    for unit in iter_units(name, raw):
        if unit.status in ("FAILED", "OCR_NEEDED"):
            skipped += 1
            reason = (
                reason
                or unit.error
                or ("扫描页需要启用 OCR" if unit.status == "OCR_NEEDED" else "无法提取文字")
            )
            continue
        # 文本解析器会切开超长单行。接续时保留分界处的空格，不额外插入换行或占用字数。
        joiner = "\n" if parts and not continued else ""
        text = unit.text if continued else unit.text.lstrip()
        continued = bool(unit.text_cursor and unit.text_cursor.get("continued"))
        if not continued:
            text = text.rstrip()
        if not text:
            continue
        remaining = MAX_PROBLEM_CHARS - length
        part = joiner + text
        parts.append(part[:remaining])
        length += len(parts[-1])
        if len(part) > remaining:
            warnings.append(f"正文较长，只分析了前 {MAX_PROBLEM_CHARS} 字。请核对末尾要求。")
            break
    if skipped:
        warnings.append(f"有 {skipped} 页未能提取，首个原因是{reason[:120]}。")
    text = "".join(parts).strip()
    if len(text) < 10:
        raise DocumentParseError("未读到至少 10 字有效正文。" + "".join(warnings))
    return text, warnings


@router.post("/plan")
async def create_plan(
    body: StrategyRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """根据粘贴的课题或需求生成专题规划与调研清单。"""
    return await build_strategy_plan(
        session, body.problem_text, source_ids=await allowed_source_ids(session, user)
    )


@router.post("/plan/file")
async def create_plan_from_file(
    file: UploadFile = File(...),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """限定格式和读取字节数，复用与粘贴一致的分析流程。"""
    name = file.filename or ""
    ext = Path(name).suffix.lower()
    if ext not in FORMATS:
        raise HTTPException(415, LEGACY_OFFICE_EXTS.get(ext, "仅支持 PDF、DOCX、PPTX、MD 和 TXT"))
    if file.size is not None and file.size > MAX_FILE_BYTES:
        raise HTTPException(413, "文件超过 20 MB 上限")
    raw = await file.read(MAX_FILE_BYTES + 1)
    if not raw:
        raise HTTPException(400, "文件是空的")
    if len(raw) > MAX_FILE_BYTES:
        raise HTTPException(413, "文件超过 20 MB 上限")
    try:
        text, warnings = await asyncio.to_thread(_extract, name, raw)
    except DocumentParseError as exc:
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(422, "文档解析失败，请检查格式、加密或损坏情况") from exc
    plan = await build_strategy_plan(session, text, source_ids=await allowed_source_ids(session, user))
    return {**plan, "warnings": warnings}
