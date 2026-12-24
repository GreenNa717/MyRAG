"""在审核事务内串起版本。档案显示最近批准的一版，问答只使用已发布的一版。"""

from __future__ import annotations

import re
import uuid

from sqlalchemy import and_, false, func, or_, select, true
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.models.entities import FileAsset


def upload_path(path: str) -> str:
    """只去掉上传入口生成的两段随机标识，保留压缩包名称和全部内部路径。"""
    return re.sub(r"^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/[0-9a-f]{8}_", "", path.replace("\\", "/"))


def _logical_key(file) -> tuple[str, str]:
    if file.source_type == "web_upload":
        return "upload", upload_path(file.relative_path)
    if file.source_type == "db_scan" and (file.locator or {}).get("pk") is not None:
        return "row", str(file.locator["pk"])
    return "path", file.relative_path


def source_scope(allowed: list[str] | None, asset=FileAsset):
    if allowed is None:
        return true()
    if not allowed:
        return false()
    return or_(asset.source_id.in_(allowed), asset.source_id.is_(None))


def version_group(asset=FileAsset):
    return func.coalesce(asset.version_group, asset.id)


def latest_version(asset=FileAsset, *, ready: bool = False):
    """用同一条链内的版本号比较，处理中或失败的新版本不挤掉可检索的旧版。"""
    newer = aliased(FileAsset)
    newer_rows = select(newer.id).where(
        version_group(newer) == version_group(asset), newer.version_no > asset.version_no,
        newer.is_deleted.is_(False), newer.index_status != "SKIPPED",
    ).correlate(asset)
    if ready:
        newer_rows = newer_rows.where(newer.index_status == "READY")
    return and_(asset.is_deleted.is_(False),
                asset.index_status == "READY" if ready else asset.index_status != "SKIPPED",
                ~newer_rows.exists())


async def assign_versions(session: AsyncSession, project_id: uuid.UUID, files: list[FileAsset]) -> None:
    """调用方持有同源审核锁。一次读取旧版本，同批次也用刚分配的版本继续递增。"""
    if not files:
        return
    source_id = files[0].source_id
    rows = await session.execute(select(
        FileAsset.id, FileAsset.source_type, FileAsset.relative_path, FileAsset.locator,
        FileAsset.version_no, FileAsset.version_group,
    ).where(FileAsset.project_id == project_id, FileAsset.source_id == source_id,
            FileAsset.is_deleted.is_(False), FileAsset.index_status != "SKIPPED")
      .order_by(FileAsset.version_no, FileAsset.created_at, FileAsset.id))
    previous = {}
    for row in rows:
        previous[_logical_key(row)] = row
    for file in files:
        file.project_id = project_id
        path = _logical_key(file)
        parent = previous.get(path)
        if parent is not None:
            file.parent_file_id = parent.id
            file.version_group = parent.version_group or parent.id
            file.version_no = parent.version_no + 1
        previous[path] = file
