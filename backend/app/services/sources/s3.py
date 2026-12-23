"""S3 兼容对象存储数据源（阿里云 OSS / AWS S3 / MinIO 等）。

使用标准库实现 AWS SigV4 签名，不引入 boto3 等额外依赖。
支持：
  * 按前缀分组（虚拟目录）扫描；
  * 流式读取对象计算哈希与预览，不整对象入内存；
  * 大文件按需下载到临时目录，供流式解析器逐页读取。
"""

from __future__ import annotations

import asyncio
import datetime as dt
import hashlib
import hmac
import ssl
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections.abc import Iterator
from pathlib import Path
from typing import Any

from app.core.config import settings
from app.core.secrets import mask_config
from app.services.classify import (
    decode_text,
    detect_doc_type,
    detect_language,
    is_ignored_dir,
    should_skip_file,
)
from app.services.scanner import (
    PREVIEW_LIMIT,
    TEXT_EXTS,
    ScanIssue,
    ScannedFile,
    scan_zip_file,
)
from app.services.sources.base import (
    Materialized,
    SourceError,
    SourceGroup,
    extract_archive_member,
    new_temp_path,
)


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _hmac(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _quote(value: str, safe: str = "-_.~") -> str:
    return urllib.parse.quote(value, safe=safe)


class S3Adapter:
    """S3 兼容对象存储适配器。"""

    kind = "s3"

    def __init__(self, config: dict[str, Any]) -> None:
        self.config = config or {}
        self.endpoint = str(self.config.get("endpoint_url") or "").rstrip("/")
        self.region = str(self.config.get("region") or "us-east-1")
        self.bucket = str(self.config.get("bucket") or "")
        self.prefix = str(self.config.get("prefix") or "").lstrip("/")
        self.access_key = str(self.config.get("access_key") or "")
        self.secret_key = str(self.config.get("secret_key") or "")
        self.session_token = str(self.config.get("session_token") or "")
        self.path_style = bool(self.config.get("path_style", True))
        self.verify_ssl = bool(self.config.get("verify_ssl", True))
        self.timeout = int(self.config.get("timeout") or 60)

    # ------------------------------------------------------------------
    # SigV4 签名与基础请求
    # ------------------------------------------------------------------
    def _split_endpoint(self) -> tuple[str, str, int | None, str]:
        if not self.endpoint:
            raise SourceError("S3 数据源未配置 endpoint_url")
        parsed = urllib.parse.urlsplit(self.endpoint)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            raise SourceError(f"S3 endpoint_url 格式不正确：{self.endpoint}")
        return parsed.scheme, parsed.hostname, parsed.port, parsed.path.rstrip("/")

    def _build_url_and_headers(
        self,
        method: str,
        key: str,
        query: dict[str, str] | None,
        body: bytes | None,
    ) -> tuple[str, dict[str, str]]:
        """构造带 SigV4 签名的 URL 与请求头。"""
        if not self.bucket:
            raise SourceError("S3 数据源未配置 bucket")
        scheme, host, port, base_path = self._split_endpoint()
        encoded_key = _quote(key, safe="/-_.~")
        if self.path_style:
            netloc = host if port is None else f"{host}:{port}"
            request_path = f"{base_path}/{_quote(self.bucket)}"
            if key:
                request_path += f"/{encoded_key}"
        else:
            netloc = f"{self.bucket}.{host}" if port is None else f"{self.bucket}.{host}:{port}"
            request_path = f"{base_path}/{encoded_key}" if key else (base_path or "/")
        if not request_path:
            request_path = "/"

        query = query or {}
        canonical_query = "&".join(
            f"{_quote(k)}={_quote(str(v))}" for k, v in sorted(query.items())
        )
        now = dt.datetime.now(dt.UTC)
        amz_date = now.strftime("%Y%m%dT%H%M%SZ")
        date_stamp = now.strftime("%Y%m%d")
        payload_hash = hashlib.sha256(body or b"").hexdigest()

        headers = {
            "host": netloc,
            "x-amz-date": amz_date,
            "x-amz-content-sha256": payload_hash,
        }
        if self.session_token:
            headers["x-amz-security-token"] = self.session_token
        canonical_headers = "".join(
            f"{k}:{v.strip()}\n" for k, v in sorted(headers.items())
        )
        signed_headers = ";".join(k for k, _ in sorted(headers.items()))
        canonical_request = "\n".join(
            [
                method,
                request_path,
                canonical_query,
                canonical_headers,
                signed_headers,
                payload_hash,
            ]
        )
        scope = f"{date_stamp}/{self.region}/s3/aws4_request"
        string_to_sign = "\n".join(
            [
                "AWS4-HMAC-SHA256",
                amz_date,
                scope,
                hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
            ]
        )
        signing_key = _hmac(
            _hmac(
                _hmac(_hmac(("AWS4" + self.secret_key).encode("utf-8"), date_stamp), self.region),
                "s3",
            ),
            "aws4_request",
        )
        signature = hmac.new(
            signing_key, string_to_sign.encode("utf-8"), hashlib.sha256
        ).hexdigest()
        authorization = (
            f"AWS4-HMAC-SHA256 Credential={self.access_key}/{scope}, "
            f"SignedHeaders={signed_headers}, Signature={signature}"
        )
        request_headers = {
            "Authorization": authorization,
            "x-amz-date": amz_date,
            "x-amz-content-sha256": payload_hash,
        }
        if self.session_token:
            request_headers["x-amz-security-token"] = self.session_token
        if body is not None:
            request_headers["Content-Type"] = "application/octet-stream"
        url = f"{scheme}://{netloc}{request_path}"
        if canonical_query:
            url += f"?{canonical_query}"
        return url, request_headers

    def _ssl_context(self) -> ssl.SSLContext | None:
        if self.endpoint.startswith("https://"):
            if self.verify_ssl:
                return ssl.create_default_context()
            return ssl._create_unverified_context()  # noqa: SLF001
        return None

    def _open(
        self,
        method: str,
        key: str,
        query: dict[str, str] | None = None,
        body: bytes | None = None,
    ):
        """发起请求并返回可流式读取的响应对象。"""
        url, headers = self._build_url_and_headers(method, key, query, body)
        request = urllib.request.Request(
            url, data=body, headers=headers, method=method
        )
        try:
            return urllib.request.urlopen(
                request, timeout=self.timeout, context=self._ssl_context()
            )
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="ignore")[:400]
            raise SourceError(f"S3 HTTP {exc.code}: {detail}") from exc
        except Exception as exc:
            raise SourceError(f"S3 请求失败：{exc}") from exc

    def _list_page(
        self,
        prefix: str,
        delimiter: str | None = None,
        continuation: str | None = None,
        max_keys: int = 1000,
    ) -> tuple[list[tuple[str, int]], list[str], bool, str | None]:
        """调用 ListObjectsV2，返回 (对象列表, 公共前缀列表, 是否截断, 下一页令牌)。"""
        query: dict[str, str] = {
            "list-type": "2",
            "prefix": prefix,
            "max-keys": str(max_keys),
        }
        if delimiter:
            query["delimiter"] = delimiter
        if continuation:
            query["continuation-token"] = continuation
        with self._open("GET", "", query) as response:
            payload = response.read()
        try:
            root = ET.fromstring(payload)
        except ET.ParseError as exc:
            raise SourceError(f"S3 列表响应解析失败：{exc}") from exc

        contents: list[tuple[str, int]] = []
        prefixes: list[str] = []
        truncated = False
        next_token: str | None = None
        for node in root:
            name = _local(node.tag)
            if name == "Contents":
                key = ""
                size = 0
                for child in node:
                    child_name = _local(child.tag)
                    if child_name == "Key":
                        key = child.text or ""
                    elif child_name == "Size":
                        size = int(child.text or 0)
                if key:
                    contents.append((key, size))
            elif name == "CommonPrefixes":
                for child in node:
                    if _local(child.tag) == "Prefix" and child.text:
                        prefixes.append(child.text)
            elif name == "IsTruncated":
                truncated = (node.text or "").lower() == "true"
            elif name == "NextContinuationToken":
                next_token = node.text
        return contents, prefixes, truncated, next_token

    def _pages(self, prefix: str, delimiter: str | None = None) -> Iterator[tuple[list[tuple[str, int]], list[str]]]:
        """对象和目录共用 ListObjectsV2 翻页，服务端漏发或重复令牌时明确报错。"""
        token: str | None = None
        seen: set[str] = set()
        while True:
            contents, prefixes, truncated, token = self._list_page(prefix, delimiter=delimiter, continuation=token)
            yield contents, prefixes
            if not truncated:
                return
            if not token or token in seen:
                raise SourceError("S3 分页令牌缺失或重复，无法完整列出资料")
            seen.add(token)

    def _list_all(self, prefix: str) -> Iterator[tuple[str, int]]:
        """逐页返回对象，避免一次缓存整个桶。"""
        for contents, _ in self._pages(prefix):
            yield from contents

    # ------------------------------------------------------------------
    # 适配器接口
    # ------------------------------------------------------------------
    async def check(self) -> dict[str, Any]:
        """连通性检测：尝试列出一个对象。"""
        def _probe() -> dict[str, Any]:
            try:
                contents, _, _, _ = self._list_page(self.prefix, max_keys=1)
                return {
                    "ok": True,
                    "message": "S3 连接正常",
                    "detail": {"bucket": self.bucket, "prefix": self.prefix, "sample": len(contents)},
                }
            except Exception as exc:
                return {"ok": False, "message": str(exc)}

        return await asyncio.to_thread(_probe)

    async def list_groups(self) -> list[SourceGroup]:
        """按前缀下的虚拟目录分组。"""
        def _groups() -> list[SourceGroup]:
            prefix = self.prefix
            if prefix and not prefix.endswith("/"):
                prefix += "/"
            if str(self.config.get("group_strategy") or "top_dir") == "single":
                return [SourceGroup(key=prefix, name=prefix or self.bucket, locator={"prefix": prefix})]
            groups: dict[str, SourceGroup] = {}
            has_objects = False
            for contents, prefixes in self._pages(prefix, delimiter="/"):
                has_objects |= bool(contents)
                for item in prefixes:
                    name = item.rstrip("/").rsplit("/", 1)[-1] or item
                    groups[item] = SourceGroup(key=item, name=name, locator={"prefix": item})
            if groups:
                return list(groups.values())
            if has_objects:
                return [SourceGroup(key=prefix, name=prefix or self.bucket, locator={"prefix": prefix})]
            return []

        return await asyncio.to_thread(_groups)

    def _stream_object(self, key: str) -> tuple[str, bytes, int, int]:
        """流式读取对象，返回 (sha256, head_bytes, size, newline_count)。"""
        digest = hashlib.sha256()
        head = bytearray()
        newlines = 0
        size = 0
        with self._open("GET", key) as response:
            while True:
                chunk = response.read(max(64 * 1024, settings.scan_hash_chunk_bytes))
                if not chunk:
                    break
                size += len(chunk)
                digest.update(chunk)
                if len(head) < settings.scan_head_bytes:
                    head.extend(chunk[: settings.scan_head_bytes - len(head)])
                newlines += chunk.count(b"\n")
        return digest.hexdigest(), bytes(head), size, newlines

    def _download_to_temp(self, key: str) -> Path:
        """流式下载对象到临时文件。"""
        target = new_temp_path(Path(key).suffix)
        with self._open("GET", key) as response, target.open("wb") as dst:
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                dst.write(chunk)
        return target

    def _scan_group_sync(self, group: SourceGroup) -> tuple[list[ScannedFile], list[ScanIssue]]:
        files: list[ScannedFile] = []
        issues: list[ScanIssue] = []
        prefix = str(group.locator.get("prefix") or self.prefix)
        for key, size in self._list_all(prefix):
            if key.endswith("/"):
                continue
            parts = key.split("/")
            if any(is_ignored_dir(p) for p in parts[:-1]):
                continue
            file_name = parts[-1]
            ext = Path(file_name).suffix.lower()
            rel = key

            if ext == ".zip":
                try:
                    temp = self._download_to_temp(key)
                except SourceError as exc:
                    issues.append(ScanIssue(rel, f"下载压缩包失败：{exc}"))
                    continue
                try:
                    inner, inner_issues = scan_zip_file(temp, rel)
                finally:
                    temp.unlink(missing_ok=True)
                for item in inner:
                    # 把本地临时路径改成 S3 定位，入库时按 archive_key 再取
                    item.locator.pop("path", None)
                    item.locator["archive_key"] = key
                files.extend(inner)
                issues.extend(inner_issues)
                continue

            if should_skip_file(Path(file_name), size):
                continue
            try:
                sha, head, actual_size, _ = self._stream_object(key)
            except SourceError as exc:
                issues.append(ScanIssue(rel, f"读取失败：{exc}"))
                continue

            preview = ""
            if ext in TEXT_EXTS:
                preview = decode_text(head)[:PREVIEW_LIMIT]
            files.append(
                ScannedFile(
                    relative_path=rel,
                    file_name=file_name,
                    file_ext=ext,
                    doc_type=detect_doc_type(file_name, rel),
                    language=detect_language(file_name),
                    sha256=sha,
                    file_size=actual_size,
                    mtime=None,
                    origin_archive=None,
                    preview=preview,
                    metrics={"bytes": actual_size},
                    locator={"key": key},
                )
            )
        return files, issues

    async def scan_group(self, group: SourceGroup) -> tuple[list[ScannedFile], list[ScanIssue]]:
        return await asyncio.to_thread(self._scan_group_sync, group)

    async def read_bytes(self, locator: dict[str, Any]) -> bytes | None:
        """读取对象字节（压缩包成员会先下载整包，仅用于小文件）。"""
        mat = await self.materialize(locator)
        try:
            return await asyncio.to_thread(mat.path.read_bytes)
        finally:
            if mat.cleanup:
                mat.path.unlink(missing_ok=True)

    async def materialize(self, locator: dict[str, Any]) -> Materialized:
        """把对象下载到临时文件；压缩包成员会先下包再抽取。"""
        def _prepare() -> Materialized:
            archive_key = locator.get("archive_key")
            if archive_key:
                archive_temp = self._download_to_temp(str(archive_key))
                try:
                    member = str(locator.get("member") or "")
                    temp = extract_archive_member(archive_temp, member, locator.get("members"))
                    return Materialized(path=temp, cleanup=True)
                finally:
                    archive_temp.unlink(missing_ok=True)
            key = str(locator.get("key") or "")
            if not key:
                raise SourceError("S3 文件缺少 key 定位")
            temp = self._download_to_temp(key)
            return Materialized(path=temp, cleanup=True)

        return await asyncio.to_thread(_prepare)

    def describe(self) -> dict[str, Any]:
        return mask_config(self.config)
