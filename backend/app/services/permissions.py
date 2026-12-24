"""权限判定：数据源可见性、扫描/管理权限。

规则：
  * 管理员拥有全部权限；
  * 普通成员可读取所有 enabled 且 visibility=public 的数据源，
    以及 visibility=restricted 但被 data_source_acl 授权的数据源；
  * 扫描、管理数据源默认仅管理员；被 ACL 授予 can_scan / can_manage 的成员也可执行；
  * 项目级权限仍由 project_members 负责（成员只能改自己参与的 draft）。
"""

from __future__ import annotations

import uuid

from sqlalchemy import or_, select, true
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.entities import DataSource, DataSourceAcl, FileAsset, Project, ProjectMember, User
from app.services.file_versions import source_scope


def project_scope(user: User, allowed: list[str] | None):
    """不可读来源的项目不展示名称和摘要。保留成员管理自己项目和访问空项目的能力。"""
    if allowed is None:
        return true()
    files = select(FileAsset.id).where(
        FileAsset.project_id == Project.id, FileAsset.is_deleted.is_(False), FileAsset.index_status != "SKIPPED",
    ).correlate(Project)
    member = select(ProjectMember.user_id).where(
        ProjectMember.project_id == Project.id, ProjectMember.user_id == user.id,
    ).correlate(Project).exists()
    return or_(Project.owner_id == user.id, member, ~files.exists(), files.where(source_scope(allowed)).exists())


async def allowed_source_ids(session: AsyncSession, user: User | None) -> list[str] | None:
    """返回用户可读的数据源 id 列表；None 表示不限制（管理员）。"""
    if user is None:
        return []
    if user.role == "admin":
        return None

    acl_subq = select(DataSourceAcl.source_id).where(DataSourceAcl.user_id == user.id)
    rows = (
        await session.execute(
            select(DataSource.id).where(
                DataSource.enabled.is_(True),
                or_(
                    DataSource.visibility == "public",
                    DataSource.id.in_(acl_subq),
                ),
            )
        )
    ).scalars().all()
    return [str(x) for x in rows]


def source_visible(allowed: list[str] | None, source_id: uuid.UUID | None) -> bool:
    """与检索的来源过滤保持一致。无可见来源时也不展示旧库中尚未归属的文件。"""
    return allowed is None or bool(allowed) and (source_id is None or str(source_id) in allowed)


async def _acl_row(
    session: AsyncSession, source_id: uuid.UUID, user_id: uuid.UUID
) -> DataSourceAcl | None:
    return (
        await session.execute(
            select(DataSourceAcl).where(
                DataSourceAcl.source_id == source_id,
                DataSourceAcl.user_id == user_id,
            )
        )
    ).scalar_one_or_none()


async def can_scan_source(session: AsyncSession, user: User, source: DataSource) -> bool:
    """是否允许扫描该数据源。"""
    if user.role == "admin":
        return True
    acl = await _acl_row(session, source.id, user.id)
    return bool(acl and acl.can_scan)


async def can_manage_source(session: AsyncSession, user: User, source: DataSource) -> bool:
    """是否允许修改/删除该数据源。"""
    if user.role == "admin":
        return True
    acl = await _acl_row(session, source.id, user.id)
    return bool(acl and acl.can_manage)


async def can_read_source(session: AsyncSession, user: User, source: DataSource) -> bool:
    """是否允许读取该数据源下的文件。"""
    if user.role == "admin":
        return True
    if not source.enabled:
        return False
    if source.visibility == "public":
        return True
    acl = await _acl_row(session, source.id, user.id)
    return acl is not None
