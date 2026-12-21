"""登录与身份查询。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.db import get_session
from app.core.security import create_access_token, verify_password
from app.models.entities import User

router = APIRouter(prefix="/api/auth", tags=["auth"])


class LoginRequest(BaseModel):
    """登录入参。"""

    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


def user_public(user: User) -> dict:
    """用户信息的对外投影，绝不包含密码哈希。"""
    return {
        "id": str(user.id),
        "username": user.username,
        "display_name": user.display_name,
        "role": user.role,
        "status": user.status,
        "cohort_year": user.cohort_year,
    }


@router.post("/login")
async def login(body: LoginRequest, session: AsyncSession = Depends(get_session)) -> dict:
    """账号密码登录，成功返回 JWT 与用户信息。"""
    user = (
        await session.execute(select(User).where(User.username == body.username))
    ).scalar_one_or_none()

    # 用户名不存在与密码错误返回同一句提示，避免账号探测
    if user is None or not verify_password(body.password, user.password_hash):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "用户名或密码不正确")
    if user.status != "active":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "该账号已毕业归档，无法登录")

    token = create_access_token(str(user.id), {"role": user.role})
    return {"token": token, "user": user_public(user)}


@router.get("/me")
async def me(user: User = Depends(get_current_user)) -> dict:
    """前端进入应用时用它确认登录是否仍然有效。"""
    return user_public(user)
