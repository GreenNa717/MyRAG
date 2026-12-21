"""FastAPI 公共依赖：取当前用户、校验管理员身份。

所有需要鉴权的路由都从这两个函数拿身份，禁止在业务代码里自己解析 JWT。
"""

from __future__ import annotations

import uuid

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.core.security import decode_access_token
from app.models.entities import User

# auto_error=False：未带 token 时由我们自己抛统一的 401，便于前端处理
_bearer = HTTPBearer(auto_error=False)


async def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    session: AsyncSession = Depends(get_session),
) -> User:
    """解析 Bearer Token 并返回用户。毕业账号一律拒绝访问。"""
    if credentials is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "未登录")

    payload = decode_access_token(credentials.credentials)
    subject = (payload or {}).get("sub")
    if not subject:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "登录状态已失效，请重新登录")

    try:
        user_id = uuid.UUID(str(subject))
    except ValueError:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "令牌内容非法") from None

    user = await session.get(User, user_id)
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "用户不存在")
    if user.status != "active":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "该账号已毕业归档，无法登录")
    return user


async def require_admin(user: User = Depends(get_current_user)) -> User:
    """管理员专用接口的守门人。"""
    if user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "仅管理员可执行该操作")
    return user
