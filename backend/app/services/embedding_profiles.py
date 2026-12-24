"""向量模型档案与平滑切换。

为什么要做档案与平滑切换：
  * 换 embedding 模型后旧向量无法与新查询混算，必须重建目标模型的向量；
  * 但「必须重建」不等于「必须停服 + 手工全量重跑」：
      - 每个模型的向量按 model_key 隔离保留，切回曾用模型可直接复用，只补增量；
      - 切换新模型时先把目标档案标记 building，后台任务只补缺失分块；
      - 检索继续使用当前 active 档案，目标模型覆盖率达到 100% 后自动原子切换；
  * 环境变量只作为「首次引导 + 变更触发」：把 .env 改成新模型并重启，也会自动走
    后台构建 → 自动切换，而不会把接口里切换过的模型覆盖回去。

数据流：
  1. sync_env_profile()：启动时同步环境变量配置，必要时创建档案并入队重嵌入；
  2. resolve_active_profile()：检索与入库读取当前生效档案；
  3. embed_texts()：严格按档案生成向量，错误交给任务队列重试；
  4. maybe_activate_profile()：重嵌入任务完成后检查覆盖率并切换 active。
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import func, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.ai_client import _build_client
from app.core.config import settings
from app.core.secrets import decrypt_text, encrypt_text
from app.models.entities import EmbeddingProfile, IndexJob

logger = logging.getLogger("myrag.embedding")

# 允许登记的供应商与 _build_client 保持一致
_ALLOWED_PROVIDERS = frozenset({"mock", "openai-compatible", "openai", "ollama"})
_ENV_SETTING_KEY = "embedding.env_model_key"
_ENV_PROFILE_NAME = "环境变量默认"


# ---------------------------------------------------------------------------
# 基础工具
# ---------------------------------------------------------------------------

def make_model_key(provider: str, model: str, dim: int) -> str:
    """生成模型身份串 provider:model:dim，与 Settings.embedding_model_key 规则一致。"""
    provider = (provider or "mock").strip()
    model = (model or "").strip()
    if not model:
        model = "mock-hash" if provider == "mock" else "default"
    return f"{provider}:{model}:{int(dim)}"


def env_profile_spec() -> dict[str, Any]:
    """把当前环境变量里的 embedding 配置转成档案字段（api_key 仍为明文）。"""
    provider = settings.ai_embed_provider_resolved
    model = settings.ai_embed_model or ("mock-hash" if provider == "mock" else "default")
    dim = int(settings.ai_embed_dim)
    base_url = settings.ai_embed_base_url or (
        "http://127.0.0.1:11434/v1" if provider == "ollama" else ""
    )
    return {
        "name": _ENV_PROFILE_NAME,
        "provider": provider,
        "base_url": base_url,
        "api_key": settings.ai_embed_api_key,
        "model": model,
        "dim": dim,
        "model_key": make_model_key(provider, model, dim),
    }


def profile_public(profile: EmbeddingProfile, stats: dict[str, Any] | None = None) -> dict[str, Any]:
    """档案对外结构：绝不返回密钥明文或密文，只告知是否已配置。"""
    data: dict[str, Any] = {
        "id": str(profile.id),
        "name": profile.name,
        "provider": profile.provider,
        "base_url": profile.base_url,
        "model": profile.model,
        "dim": profile.dim,
        "model_key": profile.model_key,
        "is_active": bool(profile.is_active),
        "status": profile.status,
        "last_error": profile.last_error,
        "has_api_key": bool(profile.api_key),
        "created_at": profile.created_at.isoformat() if profile.created_at else None,
        "updated_at": profile.updated_at.isoformat() if profile.updated_at else None,
        "activated_at": profile.activated_at.isoformat() if profile.activated_at else None,
    }
    if stats is not None:
        data["coverage"] = stats
    return data


async def get_active_profile(session: AsyncSession) -> EmbeddingProfile | None:
    """读取当前生效的向量模型档案。"""
    return (
        await session.execute(
            select(EmbeddingProfile).where(EmbeddingProfile.is_active.is_(True)).limit(1)
        )
    ).scalar_one_or_none()


async def get_profile_by_key(session: AsyncSession, model_key: str) -> EmbeddingProfile | None:
    """按模型身份串查找档案。"""
    return (
        await session.execute(
            select(EmbeddingProfile).where(EmbeddingProfile.model_key == model_key).limit(1)
        )
    ).scalar_one_or_none()


async def _get_setting(session: AsyncSession, key: str) -> dict[str, Any]:
    """读取系统设置 JSON（使用 ::text 避免不同驱动对 JSONB 解码不一致）。"""
    row = (
        await session.execute(
            text("SELECT value::text AS value FROM system_settings WHERE key = :key"),
            {"key": key},
        )
    ).first()
    if row is None or not row.value:
        return {}
    try:
        return json.loads(row.value)
    except (TypeError, ValueError):
        return {}


async def _set_setting(session: AsyncSession, key: str, value: dict[str, Any]) -> None:
    """写入系统设置 JSON，存在则覆盖。"""
    await session.execute(
        text(
            """
            INSERT INTO system_settings (key, value, updated_at)
            VALUES (:key, CAST(:value AS jsonb), NOW())
            ON CONFLICT (key) DO UPDATE
            SET value = EXCLUDED.value, updated_at = NOW()
            """
        ),
        {"key": key, "value": json.dumps(value, ensure_ascii=False)},
    )


# ---------------------------------------------------------------------------
# 向量调用与覆盖率统计
# ---------------------------------------------------------------------------

def _client_for_profile(profile: EmbeddingProfile):
    """按档案构造 embedding 客户端；密钥在落库时加密，这里解密使用。"""
    api_key = decrypt_text(profile.api_key) if profile.api_key else ""
    return _build_client(
        purpose="embedding",
        provider=profile.provider,
        base_url=profile.base_url,
        api_key=api_key,
        model=profile.model,
        timeout=settings.ai_embed_timeout,
        dim=profile.dim,
    )


_pending_batches: dict[tuple, list[tuple[list[str], asyncio.Future]]] = {}


async def _batch_index_texts(profile: EmbeddingProfile, texts: list[str]) -> list[list[float]]:
    """合并同一事件循环、档案和连接下的小文件尾批。查询向量不参与等待。"""
    loop = asyncio.get_running_loop()
    key = (loop, profile.id, profile.model_key, profile.base_url, profile.updated_at)
    batch = _pending_batches.get(key)
    if batch is None or sum(len(part) for part, _ in batch) + len(texts) > settings.ai_embed_batch:
        batch = []
        _pending_batches[key] = batch
        client = _client_for_profile(profile)

        async def send() -> None:
            if _pending_batches.get(key) is batch:
                _pending_batches.pop(key)
            try:
                merged = [t for part, _ in batch for t in part]
                vectors = await client.embed(merged)
                if len(vectors) != len(merged):
                    raise RuntimeError("合并向量批次返回数量不匹配")
                start = 0
                for part, future in batch:
                    if not future.done():
                        future.set_result(vectors[start:start + len(part)])
                    start += len(part)
            except Exception as exc:
                for _, future in batch:
                    if not future.done():
                        future.set_exception(exc)

        loop.call_later(settings.index_coalesce_ms / 1000, lambda: loop.create_task(send()))
    future = loop.create_future()
    batch.append((texts, future))
    return await future


async def embed_texts(
    session: AsyncSession,
    texts: list[str],
    *,
    profile: EmbeddingProfile | None = None,
    indexing: bool = False,
) -> list[list[float]]:
    """仅接收档案指定模型的完整结果。一个错误向量即令整批回滚。"""
    if not texts:
        return []
    if profile is None:
        profile = await resolve_active_profile(session)
    if indexing and settings.index_coalesce_ms > 0 and profile.provider != "mock" and len(texts) < settings.ai_embed_batch:
        vectors = await _batch_index_texts(profile, texts)
    else:
        vectors = await _client_for_profile(profile).embed(texts)
    if len(vectors) != len(texts):
        raise RuntimeError(f"向量模型 {profile.model_key} 返回数量不匹配")
    for vector in vectors:
        if len(vector) != profile.dim or not all(map(math.isfinite, vector)):
            raise RuntimeError(f"向量模型 {profile.model_key} 返回维度错误或含非有限数值")
    return vectors


async def count_missing(session: AsyncSession, model_key: str) -> int:
    """统计还没有指定模型向量的分块数量。"""
    row = (
        await session.execute(
            text(
                """
                SELECT COUNT(*) AS cnt
                FROM document_chunks c
                JOIN files f ON f.id = c.file_id AND NOT f.is_deleted AND f.index_status = 'READY'
                LEFT JOIN chunk_embeddings e
                  ON e.chunk_id = c.id AND e.model = :model
                WHERE e.chunk_id IS NULL
                """
            ),
            {"model": model_key},
        )
    ).first()
    return int(row.cnt) if row else 0


async def coverage_stats(session: AsyncSession, model_key: str) -> dict[str, Any]:
    """返回某模型的覆盖率统计，供管理页展示进度。"""
    row = (
        await session.execute(
            text(
                """
                SELECT COUNT(*) AS total,
                       COUNT(e.chunk_id) AS embedded
                FROM document_chunks c
                JOIN files f ON f.id = c.file_id AND NOT f.is_deleted AND f.index_status = 'READY'
                LEFT JOIN chunk_embeddings e
                  ON e.chunk_id = c.id AND e.model = :model
                """
            ),
            {"model": model_key},
        )
    ).first()
    total = int(row.total) if row else 0
    embedded = int(row.embedded) if row else 0
    return {
        "total": total,
        "embedded": embedded,
        "missing": max(0, total - embedded),
        "percent": min(99, round(embedded * 100 / total)) if embedded < total else 100,
    }


# ---------------------------------------------------------------------------
# 重嵌入任务入队
# ---------------------------------------------------------------------------

async def lock_model_publication(session: AsyncSession) -> None:
    """文件发布与模型切换共用事务锁。解析、网络调用和向量化均在锁外执行。"""
    await session.execute(text("SELECT pg_advisory_xact_lock(hashtext('myrag.model.publish'))"))


async def enqueue_reembed_for_profile(
    session: AsyncSession, profile: EmbeddingProfile, *, file_id: uuid.UUID | None = None
) -> tuple[int, int]:
    """一次入队缺向量的就绪文件，复用 idx_jobs_active 去重。可限于刚发布的文件。"""
    result = await session.execute(
        text("""
            WITH missing AS (
                SELECT c.file_id, f.project_id, COUNT(*) AS n
                FROM document_chunks c
                JOIN files f ON f.id = c.file_id AND NOT f.is_deleted AND f.index_status = 'READY'
                LEFT JOIN chunk_embeddings e ON e.chunk_id = c.id AND e.model = :model
                WHERE e.chunk_id IS NULL
                  AND (CAST(:file_id AS uuid) IS NULL OR c.file_id = :file_id)
                GROUP BY c.file_id, f.project_id
            ), queued AS (
                INSERT INTO index_jobs (file_id, project_id, kind, target_model, target_dim, max_attempts)
                SELECT file_id, project_id, 'embed', :model, :dim, :attempts FROM missing
                ON CONFLICT DO NOTHING RETURNING id
            )
            SELECT (SELECT COUNT(*) FROM queued), COALESCE(SUM(n), 0) FROM missing
        """),
        {"model": profile.model_key, "dim": profile.dim, "file_id": file_id,
         "attempts": settings.index_job_max_attempts},
    )
    queued, missing = result.one()
    return int(queued), int(missing)


async def publish_file_embeddings(session: AsyncSession, file_id: uuid.UUID) -> None:
    """发布 READY 与补齐任务同事务提交，兼顾多次抢占期间生效模型改变的情况。"""
    await lock_model_publication(session)
    await session.flush()
    profiles = await session.scalars(
        select(EmbeddingProfile).where(
            EmbeddingProfile.is_active.is_(True) | (EmbeddingProfile.status == "building")
        )
    )
    for profile in profiles:
        await enqueue_reembed_for_profile(session, profile, file_id=file_id)


# ---------------------------------------------------------------------------
# 激活与切换
# ---------------------------------------------------------------------------

async def _activate(
    session: AsyncSession,
    profile: EmbeddingProfile,
    active: EmbeddingProfile | None,
    *,
    commit: bool = True,
) -> None:
    """把档案设为唯一 active，并把它标记为 ready。"""
    now = datetime.now(UTC)
    await session.execute(
        update(EmbeddingProfile)
        .where(
            EmbeddingProfile.id != profile.id,
            EmbeddingProfile.is_active.is_(True),
        )
        .values(is_active=False, updated_at=now)
    )
    profile.is_active = True
    profile.status = "ready"
    profile.last_error = None
    profile.updated_at = now
    profile.activated_at = now
    if commit:
        await session.commit()


async def _reset_other_building(session: AsyncSession, keep_id: uuid.UUID) -> None:
    """切换目标变化时，把其他仍在构建中的档案退回 ready，避免旧任务完成后误切换。"""
    obsolete = select(EmbeddingProfile.model_key).where(
        EmbeddingProfile.id != keep_id, EmbeddingProfile.status == "building",
        EmbeddingProfile.is_active.is_(False),
    )
    await session.execute(
        update(IndexJob).where(
            IndexJob.kind == "embed", IndexJob.status == "pending",
            IndexJob.target_model.in_(obsolete),
        ).values(status="canceled", finished_at=datetime.now(UTC), updated_at=datetime.now(UTC))
    )
    await session.execute(
        update(EmbeddingProfile)
        .where(
            EmbeddingProfile.id != keep_id,
            EmbeddingProfile.status == "building",
        )
        .values(status="ready", updated_at=datetime.now(UTC))
    )


async def maybe_activate_profile(session: AsyncSession, profile: EmbeddingProfile) -> bool:
    """最后一个任务结束时核对覆盖率，补漏或激活。由调用者与任务状态一起提交。"""
    await lock_model_publication(session)
    await session.flush()
    fresh = await session.get(EmbeddingProfile, profile.id, populate_existing=True)
    if fresh is None or fresh.is_active or fresh.status != "building":
        return False
    live = await session.scalar(select(IndexJob.id).where(
        IndexJob.kind == "embed", IndexJob.target_model == fresh.model_key,
        IndexJob.status.in_(("pending", "running")),
    ).limit(1))
    if live is not None:
        return False
    _, missing = await enqueue_reembed_for_profile(session, fresh)
    if missing:
        return False
    active = await get_active_profile(session)
    await _activate(session, fresh, active, commit=False)
    logger.info("向量模型自动切换完成：%s（缺失分块已清零）", fresh.model_key)
    return True


async def mark_profile_failed_async(session: AsyncSession, model_key: str, error: str) -> None:
    """重嵌入任务最终失败时，把构建中的档案标记为 failed（由调用方提交事务）。"""
    await lock_model_publication(session)
    profile = await session.scalar(select(EmbeddingProfile).where(
        EmbeddingProfile.model_key == model_key
    ).execution_options(populate_existing=True))
    if profile is None or profile.is_active:
        return
    if profile.status == "building":
        profile.status = "failed"
        profile.last_error = error[:1000]
        profile.updated_at = datetime.now(UTC)


async def request_switch(session: AsyncSession, profile: EmbeddingProfile) -> dict[str, Any]:
    """请求切换到指定向量模型档案。

    * 历史向量已完整：立即切换，不触发重嵌入；
    * 存在缺失分块：旧模型继续服务，后台只补缺失分块，补齐后自动切换。
    """
    await lock_model_publication(session)
    await session.refresh(profile)
    active = await get_active_profile(session)
    await _reset_other_building(session, profile.id)
    if active is not None and active.id == profile.id:
        if profile.status != "ready":
            profile.status = "ready"
            profile.last_error = None
            profile.updated_at = datetime.now(UTC)
        stats = await coverage_stats(session, profile.model_key)
        await session.commit()
        return {
            "profile": profile,
            "status": "already_active",
            "missing_chunks": stats["missing"],
            "queued_files": 0,
            "message": "当前已在使用该模型",
        }

    missing = await count_missing(session, profile.model_key)
    if active is None:
        # 没有正在服务的模型（全新库）：直接激活，缺失向量后台补齐
        profile.status = "ready"
        profile.last_error = None
        await _activate(session, profile, None, commit=False)
        queued_files = 0
        if missing > 0:
            queued_files, _ = await enqueue_reembed_for_profile(session, profile)
        await session.commit()
        await session.refresh(profile)
        return {
            "profile": profile,
            "status": "activated",
            "missing_chunks": missing,
            "queued_files": queued_files,
            "message": "已切换为当前模型，缺失向量在后台补齐",
        }

    if missing == 0:
        profile.status = "ready"
        profile.last_error = None
        await _activate(session, profile, active, commit=False)
        await session.commit()
        await session.refresh(profile)
        return {
            "profile": profile,
            "status": "activated",
            "missing_chunks": 0,
            "queued_files": 0,
            "message": "该模型历史向量完整，已立即切换",
        }

    # 关键路径：不立即切换，保留旧模型继续服务，后台补齐缺失分块
    profile.status = "building"
    profile.last_error = None
    profile.updated_at = datetime.now(UTC)
    await session.flush()
    queued_files, _ = await enqueue_reembed_for_profile(session, profile)
    await session.commit()
    await session.refresh(profile)
    logger.info(
        "向量模型切换已排队：%s → %s，缺失 %s 个分块 / %s 个文件",
        active.model_key,
        profile.model_key,
        missing,
        queued_files,
    )
    return {
        "profile": profile,
        "status": "building",
        "missing_chunks": missing,
        "queued_files": queued_files,
        "message": (
            f"正在后台补齐 {missing} 个分块（{queued_files} 个文件），"
            "期间继续使用当前模型，完成后自动切换"
        ),
    }


# ---------------------------------------------------------------------------
# 环境变量同步与档案管理
# ---------------------------------------------------------------------------

async def resolve_active_profile(session: AsyncSession) -> EmbeddingProfile:
    """取当前生效档案；极端情况下没有档案时自动按环境变量初始化。"""
    active = await get_active_profile(session)
    if active is not None:
        return active
    return await sync_env_profile(session)


async def _create_env_profile(session: AsyncSession, spec: dict[str, Any]) -> EmbeddingProfile:
    """按环境变量字段创建档案（密钥加密落库）。"""
    profile = EmbeddingProfile(
        name=spec["name"],
        provider=spec["provider"],
        base_url=spec["base_url"],
        api_key=encrypt_text(spec["api_key"]) if spec["api_key"] else "",
        model=spec["model"],
        dim=int(spec["dim"]),
        model_key=spec["model_key"],
        is_active=False,
        status="ready",
    )
    session.add(profile)
    await session.flush()
    return profile


async def _apply_env_spec(profile: EmbeddingProfile, spec: dict[str, Any]) -> None:
    """用环境变量更新档案的连接配置（同一模型换了地址或密钥时生效）。"""
    profile.provider = spec["provider"]
    profile.base_url = spec["base_url"]
    profile.model = spec["model"]
    profile.dim = int(spec["dim"])
    if spec["api_key"]:
        profile.api_key = encrypt_text(spec["api_key"])
    profile.updated_at = datetime.now(UTC)


async def sync_env_profile(session: AsyncSession) -> EmbeddingProfile:
    """启动时同步环境变量 embedding 配置。

    规则：
      * 全新库：创建环境变量档案并立即激活；
      * 环境变量没变：尊重数据库中的 active 档案（不覆盖接口里做过的切换）；
      * 环境变量变了：找到/创建对应档案，向量完整则立即切换，否则后台补齐并自动切换。
    """
    try:
        return await _sync_env_profile_impl(session)
    except IntegrityError:
        # 多进程（API + worker）同时启动时由唯一索引兜底
        await session.rollback()
        active = await get_active_profile(session)
        if active is not None:
            return active
        profile = await get_profile_by_key(session, env_profile_spec()["model_key"])
        if profile is not None:
            return profile
        raise


async def _sync_env_profile_impl(session: AsyncSession) -> EmbeddingProfile:
    await lock_model_publication(session)
    spec = env_profile_spec()
    stored = await _get_setting(session, _ENV_SETTING_KEY)
    stored_key = stored.get("model_key") if isinstance(stored, dict) else None
    total_profiles = (
        await session.execute(select(func.count(EmbeddingProfile.id)))
    ).scalar_one()

    if int(total_profiles) == 0:
        # 全新库：环境变量档案就是当前生效模型
        profile = await _create_env_profile(session, spec)
        await _activate(session, profile, None, commit=False)
        await _set_setting(session, _ENV_SETTING_KEY, {"model_key": spec["model_key"]})
        await session.commit()
        await session.refresh(profile)
        logger.info("已按环境变量初始化向量模型档案：%s", spec["model_key"])
        return profile

    active = await get_active_profile(session)
    if stored_key == spec["model_key"]:
        # 环境变量未变化：保留当前 active（可能是接口切换的结果），
        # 但若档案仍由环境变量管理，则同步地址/密钥变更（例如轮换 API Key）
        env_profile = await get_profile_by_key(session, spec["model_key"])
        if env_profile is not None and env_profile.name == _ENV_PROFILE_NAME:
            new_key = encrypt_text(spec["api_key"]) if spec["api_key"] else env_profile.api_key
            changed = (
                env_profile.provider != spec["provider"]
                or env_profile.base_url != spec["base_url"]
                or env_profile.model != spec["model"]
                or int(env_profile.dim) != int(spec["dim"])
                or env_profile.api_key != new_key
            )
            if changed:
                await _apply_env_spec(env_profile, spec)
        if active is not None:
            # 升级/重启时接续旧版已无任务、仍停在 building 的切换请求。
            building = await session.scalar(select(EmbeddingProfile).where(
                EmbeddingProfile.status == "building", EmbeddingProfile.is_active.is_(False)
            ))
            if building is not None and await maybe_activate_profile(session, building):
                active = building
            await session.commit()
            return active
        profile = await get_profile_by_key(session, spec["model_key"])
        if profile is None:
            profile = await _create_env_profile(session, spec)
        await _activate(session, profile, None, commit=False)
        await session.commit()
        await session.refresh(profile)
        return profile

    # 环境变量发生变化：准备目标档案
    profile = await get_profile_by_key(session, spec["model_key"])
    if profile is None:
        profile = await _create_env_profile(session, spec)
    else:
        await _apply_env_spec(profile, spec)

    await _reset_other_building(session, profile.id)
    if active is not None and active.id == profile.id:
        # 目标已是当前生效模型，仅更新配置与同步标记
        profile.status = "ready"
        profile.last_error = None
        await _set_setting(session, _ENV_SETTING_KEY, {"model_key": spec["model_key"]})
        await session.commit()
        await session.refresh(profile)
        return profile

    missing = await count_missing(session, profile.model_key)
    if missing == 0:
        profile.status = "ready"
        profile.last_error = None
        await _activate(session, profile, active, commit=False)
        await _set_setting(session, _ENV_SETTING_KEY, {"model_key": spec["model_key"]})
        await session.commit()
        await session.refresh(profile)
        logger.info("环境变量向量模型已切换（历史向量完整）：%s", profile.model_key)
        return profile

    profile.status = "building"
    profile.last_error = None
    profile.updated_at = datetime.now(UTC)
    await session.flush()
    queued_files, _ = await enqueue_reembed_for_profile(session, profile)
    await _set_setting(session, _ENV_SETTING_KEY, {"model_key": spec["model_key"]})
    await session.commit()
    await session.refresh(profile)
    logger.info(
        "环境变量向量模型变化：后台补齐 %s 个分块（%s 个文件），当前仍使用 %s",
        missing,
        queued_files,
        active.model_key if active else "无",
    )
    return profile


async def list_embedding_profiles(session: AsyncSession) -> list[dict[str, Any]]:
    """列出全部档案及其覆盖率，active 排在最前。"""
    rows = (
        await session.execute(
            select(EmbeddingProfile).order_by(
                EmbeddingProfile.is_active.desc(),
                EmbeddingProfile.created_at.asc(),
            )
        )
    ).scalars().all()
    result: list[dict[str, Any]] = []
    for profile in rows:
        stats = await coverage_stats(session, profile.model_key)
        result.append(profile_public(profile, stats))
    return result


async def create_profile(
    session: AsyncSession,
    *,
    name: str,
    provider: str,
    base_url: str,
    api_key: str,
    model: str,
    dim: int,
) -> EmbeddingProfile:
    """新建向量模型档案（不自动切换，由调用方再发起切换）。"""
    provider = (provider or "mock").strip()
    if provider not in _ALLOWED_PROVIDERS:
        raise ValueError(f"不支持的向量供应商：{provider}")
    dim = int(dim)
    if dim < 1 or dim > 8192:
        raise ValueError("向量维度必须在 1 到 8192 之间")
    model = (model or "").strip()
    if provider == "mock":
        model = model or "mock-hash"
    if not model:
        raise ValueError("请填写向量模型名称")
    base_url = (base_url or "").strip()
    if provider != "mock" and not base_url:
        if provider == "ollama":
            base_url = "http://127.0.0.1:11434/v1"
        else:
            raise ValueError("请填写模型服务地址 BASE_URL")
    model_key = make_model_key(provider, model, dim)
    existing = await get_profile_by_key(session, model_key)
    if existing is not None:
        raise ValueError(f"相同模型档案已存在：{existing.name}（{model_key}）")

    profile = EmbeddingProfile(
        name=(name or "").strip()[:100] or f"{provider} / {model}",
        provider=provider,
        base_url=base_url,
        api_key=encrypt_text(api_key) if api_key else "",
        model=model,
        dim=dim,
        model_key=model_key,
        is_active=False,
        status="ready",
    )
    session.add(profile)
    await session.commit()
    await session.refresh(profile)
    return profile


async def enqueue_reembed_active(session: AsyncSession) -> tuple[int, int]:
    """为当前生效模型补齐缺失向量（/api/system/reembed 兼容入口）。"""
    await lock_model_publication(session)
    profile = await resolve_active_profile(session)
    return await enqueue_reembed_for_profile(session, profile)
