"""可选 OCR 适配器。

OCR 不是 Python 进程内的硬依赖。服务通过 stdin/stdout 调用 Tesseract，
这样 Windows、Linux 和容器都可以分别安装自己的语言包，索引 worker 也不会
把 OCR 引擎状态写死在数据库里。调用失败会返回明确异常，由解析器保留
``OCR_NEEDED`` 状态，方便管理员安装引擎后重跑。
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess

from app.core.config import settings


class OCRUnavailable(RuntimeError):
    """OCR 引擎不存在或无法执行。"""


def ocr_image(image: bytes) -> str:
    """把 PNG/JPEG 等图片交给 Tesseract，返回清理后的文本。"""
    command = shutil.which(settings.ocr_command) or (
        settings.ocr_command if settings.ocr_command else None
    )
    if not command:
        raise OCRUnavailable(
            f"找不到 OCR 引擎 {settings.ocr_command!r}，"
            "请安装 Tesseract 并配置 OCR_COMMAND"
        )

    try:
        result = subprocess.run(
            [
                command,
                "stdin",
                "stdout",
                *(["--tessdata-dir", settings.ocr_data_path] if settings.ocr_data_path else []),
                "-l",
                settings.ocr_languages,
                "--dpi",
                str(settings.ocr_dpi),
                "--psm",
                str(settings.ocr_psm),
            ],
            input=image,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=max(1, settings.ocr_timeout),
            env={**os.environ, "OMP_THREAD_LIMIT": os.environ.get("OMP_THREAD_LIMIT", "1")},
            check=False,
        )
    except FileNotFoundError as exc:
        raise OCRUnavailable(
            f"找不到 OCR 引擎 {settings.ocr_command!r}，"
            "请安装 Tesseract 并配置 OCR_COMMAND"
        ) from exc
    except subprocess.TimeoutExpired as exc:
        raise OCRUnavailable("OCR 处理超时，请降低分辨率或拆分文件") from exc
    except OSError as exc:
        raise OCRUnavailable(f"OCR 引擎启动失败：{exc}") from exc

    detail = result.stderr.decode("utf-8", errors="replace").strip()
    # Tesseract 找不到部分语言包时也可能退出成功，不能把英文结果当成完整中文识别。
    if "Failed loading language" in detail or "Error opening data file" in detail:
        raise OCRUnavailable(f"缺少 OCR 语言包，请检查 {settings.ocr_languages} 和 TESSDATA_PREFIX")
    if result.returncode != 0:
        raise OCRUnavailable(f"OCR 引擎返回错误：{detail[:240] or result.returncode}")

    text = result.stdout.decode("utf-8", errors="replace").replace("\r\n", "\n").strip()
    text = re.sub(r"[ \t]{3,}", " ", text)
    return re.sub(r"(?<=[\u3400-\u9fff])[ \t]+(?=[\u3400-\u9fff])", "", text)
