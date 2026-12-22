"""数据源凭据的加密与脱敏。

数据源配置（S3 密钥、数据库密码等）会存进 data_sources.config，不能明文落库。
这里用标准库实现一个带认证的流加密：
  * 密钥由 APP_SECRET_KEY 经 SHA-256 派生；
  * 随机 16 字节 nonce，HMAC-SHA256 作为密钥流与明文异或；
  * 末尾附带 HMAC-SHA256 标签，篡改后解密直接失败。

不引入第三方加密库，保持部署零额外依赖；生产环境请把 APP_SECRET_KEY
换成随机长串，并妥善保管。
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import os
from typing import Any

from app.core.config import settings

# 这些字段名在配置里视为敏感信息，自动加密与脱敏
SECRET_FIELDS: frozenset[str] = frozenset(
    {"password", "secret_key", "access_key", "token", "api_key", "session_token"}
)
_PREFIX = "enc:v1:"


def _key() -> bytes:
    """从应用密钥派生固定长度的加密密钥。"""
    return hashlib.sha256(settings.app_secret_key.encode("utf-8")).digest()


def _keystream(key: bytes, nonce: bytes, length: int) -> bytes:
    """生成与明文等长的密钥流：HMAC(key, nonce || counter) 逐块拼接。"""
    out = bytearray()
    counter = 0
    while len(out) < length:
        out.extend(
            hmac.new(key, nonce + counter.to_bytes(8, "big"), hashlib.sha256).digest()
        )
        counter += 1
    return bytes(out[:length])


def is_encrypted(value: Any) -> bool:
    """判断一个字符串是否已经是我们加密后的格式。"""
    return isinstance(value, str) and value.startswith(_PREFIX)


def encrypt_text(plain: str) -> str:
    """加密一段文本；空串与已加密内容原样返回。"""
    if not plain or is_encrypted(plain):
        return plain
    nonce = os.urandom(16)
    data = plain.encode("utf-8")
    stream = _keystream(_key(), nonce, len(data))
    cipher = bytes(a ^ b for a, b in zip(data, stream, strict=False))
    tag = hmac.new(_key(), b"tag" + nonce + cipher, hashlib.sha256).digest()
    return _PREFIX + base64.urlsafe_b64encode(nonce + cipher + tag).decode("ascii")


def decrypt_text(value: str) -> str:
    """解密文本；格式不对或标签校验失败时返回空串，避免把坏数据当成密码。"""
    if not is_encrypted(value):
        return value
    try:
        blob = base64.urlsafe_b64decode(value[len(_PREFIX) :].encode("ascii"))
        nonce, cipher, tag = blob[:16], blob[16:-32], blob[-32:]
        expected = hmac.new(_key(), b"tag" + nonce + cipher, hashlib.sha256).digest()
        if not hmac.compare_digest(tag, expected):
            return ""
        stream = _keystream(_key(), nonce, len(cipher))
        return bytes(a ^ b for a, b in zip(cipher, stream, strict=False)).decode("utf-8")
    except Exception:
        return ""


def encrypt_config(config: dict[str, Any]) -> dict[str, Any]:
    """加密配置字典里的敏感字段，其余字段原样保留。"""
    result: dict[str, Any] = {}
    for key, value in (config or {}).items():
        if key in SECRET_FIELDS and isinstance(value, str) and value:
            result[key] = encrypt_text(value)
        else:
            result[key] = value
    return result


def decrypt_config(config: dict[str, Any]) -> dict[str, Any]:
    """解密配置字典里的敏感字段，供适配器内部使用。"""
    result: dict[str, Any] = {}
    for key, value in (config or {}).items():
        if key in SECRET_FIELDS and isinstance(value, str) and value:
            result[key] = decrypt_text(value)
        else:
            result[key] = value
    return result


def mask_config(config: dict[str, Any]) -> dict[str, Any]:
    """返回给前端展示的配置：敏感字段只显示是否已填写。"""
    result: dict[str, Any] = {}
    for key, value in (config or {}).items():
        if key in SECRET_FIELDS and isinstance(value, str) and value:
            result[key] = "******"
        else:
            result[key] = value
    return result
