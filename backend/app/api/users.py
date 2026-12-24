"""成员管理。仅管理员可建号、改角色、停用/恢复账号。"""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import user_public
from app.api.deps import require_admin
from app.core.db import get_session
from app.core.security import hash_password
from app.models.entities import User

router = APIRouter(prefix="/api/users", tags=["users"])


class CreateUserRequest(BaseModel):
    """管理员新建成员。"""

    username: str = Field(min_length=2, max_length=64)
    password: str = Field(min_length=6, max_length=128)
    display_name: str = Field(min_length=1, max_length=64)
    role: str = Field(default="member", pattern="^(member|admin)$")
    cohort_year: int | None = None


class UpdateUserRequest(BaseModel):
    """改角色 / 改状态 / 重置密码，字段全部可选。"""

    display_name: str | None = None
    role: str | None = Field(default=None, pattern="^(member|admin)$")
    status: str | None = Field(default=None, pattern="^(active|graduated)$")
    password: str | None = Field(default=None, min_length=6, max_length=128)
    cohort_year: int | None = None


@router.get("")
async def list_users(
    _: User = Depends(require_admin), session: AsyncSession = Depends(get_session)
) -> list[dict]:
    """列出全部成员，包含已停用账号（历史署名需要）。"""
    rows = (await session.execute(select(User).order_by(User.created_at))).scalars().all()
    return [user_public(u) for u in rows]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_user(
    body: CreateUserRequest,
    _: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """建号。用户名重复时返回 409。"""
    exists = (
        await session.execute(select(User.id).where(User.username == body.username))
    ).scalar_one_or_none()
    if exists:
        raise HTTPException(status.HTTP_409_CONFLICT, "用户名已存在")

    user = User(
        username=body.username,
        password_hash=hash_password(body.password),
        display_name=body.display_name,
        role=body.role,
        cohort_year=body.cohort_year,
    )
    session.add(user)
    await session.commit()
    return user_public(user)


@router.patch("/{user_id}")
async def update_user(
    user_id: uuid.UUID,
    body: UpdateUserRequest,
    _: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """修改成员信息。状态设为 graduated（已停用）后立即无法登录，但历史署名保留。"""
    user = await session.get(User, user_id)
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "成员不存在")

    if body.display_name is not None:
        user.display_name = body.display_name
    if body.role is not None:
        user.role = body.role
    if body.status is not None:
        user.status = body.status
    if body.cohort_year is not None:
        user.cohort_year = body.cohort_year
    if body.password:
        user.password_hash = hash_password(body.password)

    await session.commit()
    return user_public(user)
