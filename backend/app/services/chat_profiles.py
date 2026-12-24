"""对话模型档案管理与按次选择。

只管理问答生成模型（mock / OpenAI 兼容 / Ollama），不触碰向量模型、向量档案或已有向量。
环境变量配置在启动时幂等同步为默认档案；管理员可新增、修改、停用或切换默认档案。
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.ai_client import AIClient, _build_client
from app.core.config import settings
from app.core.secrets import decrypt_text, encrypt_text
from app.models.entities import ChatProfile

_ALLOWED_PROVIDERS = frozenset({"mock", "openai-compatible", "openai", "ollama"})
_ENV_PROFILE_NAME = "环境变量默认"


def env_chat_spec() -> dict[str, Any]:
    """把当前环境变量的对话模型配置转为档案字段（api_key 仍为明文）。"""
    provider = settings.ai_chat_provider_resolved
    model = settings.ai_chat_model or ("mock-chat" if provider == "mock" else "default")
    base_url = settings.ai_chat_base_url or (
        "http://127.0.0.1:11434/v1" if provider == "ollama" else ""
    )
    return {
        "name": _ENV_PROFILE_NAME,
        "provider": provider,
        "base_url": base_url,
        "api_key": settings.ai_chat_api_key,
        "model": model,
        "temperature": float(settings.ai_chat_temperature),
        "max_tokens": int(settings.ai_chat_max_tokens),
        "reasoning_effort": settings.ai_chat_reasoning_effort or "",
    }


def profile_public(profile: ChatProfile) -> dict[str, Any]:
    """对话模型档案对外结构：绝不返回密钥明文或密文，只告知是否已配置。"""
    return {
        "id": str(profile.id),
        "name": profile.name,
        "provider": profile.provider,
        "base_url": profile.base_url,
        "model": profile.model,
        "temperature": float(profile.temperature),
        "max_tokens": int(profile.max_tokens),
        "reasoning_effort": profile.reasoning_effort or "",
        "is_default": bool(profile.is_default),
        "enabled": bool(profile.enabled),
        "has_api_key": bool(profile.api_key),
        "created_at": profile.created_at.isoformat() if profile.created_at else None,
        "updated_at": profile.updated_at.isoformat() if profile.updated_at else None,
    }


async def get_default_profile(session: AsyncSession) -> ChatProfile | None:
    """读取当前默认对话模型档案。"""
    return (
        await session.execute(
            select(ChatProfile).where(ChatProfile.is_default.is_(True)).limit(1)
        )
    ).scalar_one_or_none()


async def list_chat_profiles(session: AsyncSession) -> list[dict[str, Any]]:
    """列出全部对话模型档案，默认档案排在最前。"""
    rows = (
        await session.execute(
            select(ChatProfile).order_by(
                ChatProfile.is_default.desc(),
                ChatProfile.created_at.asc(),
            )
        )
    ).scalars().all()
    return [profile_public(row) for row in rows]


async def _sync_env_profile_impl(session: AsyncSession) -> ChatProfile:
    spec = env_chat_spec()
    profiles = (await session.execute(select(ChatProfile))).scalars().all()
    env_profile = next((item for item in profiles if item.name == _ENV_PROFILE_NAME), None)
    if env_profile is None:
        env_profile = next(
            (
                item
                for item in profiles
                if item.provider == spec["provider"]
                and item.base_url == spec["base_url"]
                and item.model == spec["model"]
            ),
            None,
        )
    if env_profile is None:
        env_profile = ChatProfile(name=spec["name"], is_default=False, enabled=True)
        session.add(env_profile)
    env_profile.provider = spec["provider"]
    env_profile.base_url = spec["base_url"]
    env_profile.model = spec["model"]
    env_profile.temperature = spec["temperature"]
    env_profile.max_tokens = spec["max_tokens"]
    env_profile.reasoning_effort = spec["reasoning_effort"]
    if spec["api_key"]:
        env_profile.api_key = encrypt_text(spec["api_key"])
    env_profile.enabled = True
    env_profile.updated_at = datetime.now(UTC)
    await session.flush()

    current_default = await get_default_profile(session)
    if current_default is None:
        await session.execute(
            update(ChatProfile)
            .where(ChatProfile.id != env_profile.id, ChatProfile.is_default.is_(True))
            .values(is_default=False, updated_at=datetime.now(UTC))
        )
        env_profile.is_default = True
    await session.commit()
    await session.refresh(env_profile)
    return await get_default_profile(session) or env_profile


async def sync_env_profile(session: AsyncSession) -> ChatProfile:
    """启动/首次访问时同步环境变量对话模型，幂等不重复创建。"""
    try:
        return await _sync_env_profile_impl(session)
    except IntegrityError:
        await session.rollback()
        existing = await get_default_profile(session)
        if existing is not None:
            return existing
        found = await session.scalar(
            select(ChatProfile).where(ChatProfile.name == _ENV_PROFILE_NAME).limit(1)
        )
        if found is not None:
            return found
        raise


def _validate_provider(provider: str) -> str:
    provider = (provider or "mock").strip()
    if provider not in _ALLOWED_PROVIDERS:
        raise ValueError(f"不支持的对话模型供应商：{provider}")
    return provider


def _validate_ranges(temperature: float, max_tokens: int, reasoning_effort: str) -> None:
    if not 0 <= float(temperature) <= 2:
        raise ValueError("temperature 必须在 0 到 2 之间")
    if not 1 <= int(max_tokens) <= 32768:
        raise ValueError("max_tokens 必须在 1 到 32768 之间")
    if reasoning_effort not in {"", "high", "max"}:
        raise ValueError("reasoning_effort 仅支持留空、high 或 max")


async def create_chat_profile(
    session: AsyncSession,
    *,
    name: str,
    provider: str,
    base_url: str,
    api_key: str,
    model: str,
    temperature: float = 0.2,
    max_tokens: int = 2048,
    reasoning_effort: str = "",
    enabled: bool = True,
    is_default: bool = False,
) -> ChatProfile:
    """登记对话模型档案；未指定默认且尚无默认档案时自动成为默认。"""
    provider = _validate_provider(provider)
    _validate_ranges(temperature, max_tokens, reasoning_effort)
    model = (model or "").strip()
    if provider == "mock":
        model = model or "mock-chat"
    if not model:
        raise ValueError("请填写对话模型名称")
    base_url = (base_url or "").strip()
    if provider == "ollama" and not base_url:
        base_url = "http://127.0.0.1:11434/v1"
    if provider in {"openai-compatible", "openai"} and not base_url:
        raise ValueError("请填写对话模型服务地址 BASE_URL")
    existing_default = await get_default_profile(session)
    make_default = bool(is_default) or existing_default is None
    if make_default:
        await session.execute(
            update(ChatProfile)
            .where(ChatProfile.is_default.is_(True))
            .values(is_default=False, updated_at=datetime.now(UTC))
        )
    profile = ChatProfile(
        name=(name or "").strip()[:100] or f"{provider} / {model}",
        provider=provider,
        base_url=base_url,
        api_key=encrypt_text(api_key) if api_key else "",
        model=model,
        temperature=float(temperature),
        max_tokens=int(max_tokens),
        reasoning_effort=reasoning_effort,
        is_default=make_default,
        enabled=bool(enabled),
    )
    session.add(profile)
    await session.commit()
    await session.refresh(profile)
    return profile


async def update_chat_profile(
    session: AsyncSession,
    profile: ChatProfile,
    *,
    name: str | None = None,
    provider: str | None = None,
    base_url: str | None = None,
    api_key: str | None = None,
    model: str | None = None,
    temperature: float | None = None,
    max_tokens: int | None = None,
    reasoning_effort: str | None = None,
    enabled: bool | None = None,
) -> ChatProfile:
    """更新档案字段；api_key 为空串视为不修改密钥。"""
    if provider is not None:
        profile.provider = _validate_provider(provider)
    if model is not None:
        profile.model = (model or "").strip()
        if not profile.model:
            raise ValueError("请填写对话模型名称")
    if base_url is not None:
        profile.base_url = (base_url or "").strip()
    if api_key:
        profile.api_key = encrypt_text(api_key)
    new_temp = profile.temperature if temperature is None else float(temperature)
    new_tokens = profile.max_tokens if max_tokens is None else int(max_tokens)
    new_effort = profile.reasoning_effort if reasoning_effort is None else reasoning_effort
    _validate_ranges(new_temp, new_tokens, new_effort)
    profile.temperature = new_temp
    profile.max_tokens = new_tokens
    profile.reasoning_effort = new_effort
    if name is not None and name.strip():
        profile.name = name.strip()[:100]
    if enabled is not None:
        if not enabled and profile.is_default:
            raise ValueError("默认模型不能停用，请先切换其他默认模型")
        profile.enabled = bool(enabled)
    profile.updated_at = datetime.now(UTC)
    await session.commit()
    await session.refresh(profile)
    return profile


async def set_default_chat_profile(session: AsyncSession, profile: ChatProfile) -> ChatProfile:
    """将指定档案设为唯一默认。"""
    if not profile.enabled:
        raise ValueError("已停用的模型不能设为默认")
    await session.execute(
        update(ChatProfile)
        .where(ChatProfile.id != profile.id, ChatProfile.is_default.is_(True))
        .values(is_default=False, updated_at=datetime.now(UTC))
    )
    profile.is_default = True
    profile.updated_at = datetime.now(UTC)
    await session.commit()
    await session.refresh(profile)
    return profile


async def delete_chat_profile(session: AsyncSession, profile: ChatProfile) -> None:
    """删除非默认档案；至少保留一个档案。"""
    if profile.is_default:
        raise ValueError("默认模型不能删除，请先切换其他默认模型")
    remaining = len((await session.execute(select(ChatProfile.id))).scalars().all())
    if remaining <= 1:
        raise ValueError("至少保留一个对话模型")
    await session.delete(profile)
    await session.commit()


def client_for_profile(profile: ChatProfile) -> AIClient:
    """按档案构造对话客户端；密钥落库时加密，这里解密使用。"""
    api_key = decrypt_text(profile.api_key) if profile.api_key else ""
    return _build_client(
        purpose="chat",
        provider=profile.provider,
        base_url=profile.base_url,
        api_key=api_key,
        model=profile.model,
        timeout=settings.ai_chat_timeout,
        temperature=float(profile.temperature),
        max_tokens=int(profile.max_tokens),
        reasoning_effort=profile.reasoning_effort or "",
    )


async def resolve_chat_model(
    session: AsyncSession, profile_id: uuid.UUID | None = None
) -> tuple[AIClient | None, ChatProfile]:
    """解析本次问答使用的对话模型。

    返回 (client, profile)：client 为 None 表示使用全局默认客户端（服务启动时的 env 配置，
    兼容离线回归中对 ai_client.chat 的替换）；指定了档案或默认档案为管理员自定义时返回独立客户端。
    """
    profile: ChatProfile | None = None
    if profile_id is not None:
        profile = await session.get(ChatProfile, profile_id)
        if profile is None:
            raise ValueError("对话模型档案不存在")
    else:
        profile = await get_default_profile(session)
        if profile is None:
            profile = await sync_env_profile(session)
    if not profile.enabled:
        raise ValueError("所选对话模型已停用")
    if profile_id is None and profile.name == _ENV_PROFILE_NAME:
        return None, profile
    return client_for_profile(profile), profile
