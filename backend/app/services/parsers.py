"""流式文档解析：把 PDF / Word / PPT / 文本按「解析单元」逐个产出。

为什么改成流式：
  * 用户可能投递几十万页的投标书、财务报告，一次性读入内存会直接 OOM；
  * 每个单元（一页 / 一张幻灯片 / 一段章节）独立产出，配合页级检查点即可断点续跑；
  * 单页解析失败只影响该页，不会让整份大文档前功尽弃。

输出约定：
  * PDF：一个解析单元 = 一页，page_no 为真实页码；
  * PPTX：一个解析单元 = 一张幻灯片，page_no 为幻灯片序号；
  * DOCX / Markdown / 纯文本：按章节与长度切单元，page_no 为 None，
    定位依靠 line_start / line_end 与 section；
  * 源码：仍走 tree-sitter 按函数切分，但只在单文件内使用（源码体积有限）。
"""

from __future__ import annotations

import codecs
import io
import math
import posixpath
import re
import subprocess
import tempfile
import zipfile
import xml.etree.ElementTree as ET
from collections.abc import Iterator
from dataclasses import dataclass
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

from app.core.config import settings
from app.services.classify import IMAGE_EXTS, decode_text
from app.services.ocr import OCRUnavailable, ocr_image

# 每个解析单元的目标字符数，超过后由切块阶段再按长度切
UNIT_TARGET_CHARS = 2000

# 这些格式有专门的解析器；不在表内的走纯文本流
SUPPORTED_EXTS: frozenset[str] = frozenset({".pdf", ".docx", ".pptx"}) | IMAGE_EXTS

# 旧版 Office 二进制格式，python 生态没有可靠纯 Python 解析器
LEGACY_OFFICE_EXTS: dict[str, str] = {
    ".doc": "旧版 Word（.doc）无法解析，请另存为 .docx 后重新投递",
    ".ppt": "旧版 PowerPoint（.ppt）无法解析，请另存为 .pptx 后重新投递",
}

# 中文常见章节标题：第三章 / 3.2 模型 / 一、背景
_CN_HEADING_RE = re.compile(r"^(第[一二三四五六七八九十百千0-9]+[章节部分篇]|[一二三四五六七八九十]+、|\d+(?:\.\d+){0,3}\s+\S)")


@dataclass(slots=True)
class DocumentUnit:
    """一个解析单元：一段正文 + 位置信息 + 状态。"""

    index: int                          # 顺序单元号，从 1 开始，断点续跑靠它
    page_no: int | None = None          # PDF/PPT 的真实页码
    text: str = ""
    section: str | None = None          # 章节/幻灯片标题
    line_start: int | None = None
    line_end: int | None = None
    status: str = "OK"                  # OK | EMPTY | OCR_NEEDED | FAILED
    error: str | None = None
    chunk_level: str = "page"           # page | slide | section | text | function
    ocr_used: bool = False
    text_cursor: dict | None = None     # 下一单元的流位置、章节及原始行号


@dataclass(slots=True)
class ParsedBlock:
    """兼容旧接口的解析结果块（供专题规划上传课题/需求文件使用）。"""

    text: str
    page_num: int | None = None
    section: str | None = None


class DocumentParseError(Exception):
    """解析失败。message 面向用户，直接写进 files.error_msg。"""


def _as_source(source: Any):
    """路径直接交给解析库，内存输入用独立流，不移动调用方的读指针。"""
    if _is_path(source):
        return Path(source)
    return io.BytesIO(source.getvalue() if isinstance(source, io.BytesIO) else source)


def _is_path(source: Any) -> bool:
    return isinstance(source, (str, Path))


# ---------------------------------------------------------------------------
# PDF
# ---------------------------------------------------------------------------

def _iter_pdf(source: Any, start_index: int = 1, max_units: int = 0) -> Iterator[DocumentUnit]:
    """PDF 逐页解析。优先使用 PyMuPDF（快），没有则退回 pypdf（纯 Python）。"""
    try:
        import pymupdf as fitz

        return _iter_pdf_fitz(fitz, source, start_index, max_units)
    except ImportError:
        return _iter_pdf_pypdf(source, start_index, max_units)


def _iter_pdf_fitz(fitz: Any, source: Any, start_index: int, max_units: int) -> Iterator[DocumentUnit]:
    """PyMuPDF 实现：按页随机访问，适合几十万页大文档。"""
    if _is_path(source):
        doc = fitz.open(str(source))
    else:
        doc = fitz.open(stream=_as_source(source).getvalue(), filetype="pdf")
    try:
        if getattr(doc, "needs_pass", False):
            raise DocumentParseError("PDF 已加密，无法提取文字")
        total = doc.page_count
        if max_units:
            total = min(total, max_units)
        for page_no in range(start_index, total + 1):
            try:
                page = doc.load_page(page_no - 1)
                text = page.get_text("text") or ""
                if text.strip():
                    yield DocumentUnit(index=page_no, page_no=page_no, text=text, chunk_level="page")
                else:
                    has_images = bool(page.get_image_info())
                    if settings.ocr_enabled and has_images:
                        try:
                            # 在分配像素缓冲前缩放，灰度渲染降低扫描页峰值内存。
                            width, height = page.rect.width, page.rect.height
                            scale = min(settings.ocr_dpi / 72, 32000 / max(width, height),
                                        math.sqrt(settings.ocr_max_pixels / (width * height)) * 0.995)
                            pixmap = page.get_pixmap(matrix=fitz.Matrix(scale, scale),
                                                     colorspace=fitz.csGRAY, alpha=False)
                            try:
                                # 只跳过整页纯白的扫描图。低对比度文字和全黑坏页仍需尝试识别。
                                blank = pixmap.is_unicolor and pixmap.samples_mv[0] == 255
                                ocr_text = "" if blank else ocr_image(pixmap.tobytes("png"))
                            finally:
                                del pixmap
                            if blank:
                                yield DocumentUnit(index=page_no, page_no=page_no, status="EMPTY")
                                continue
                            if ocr_text:
                                yield DocumentUnit(
                                    index=page_no,
                                    page_no=page_no,
                                    text=ocr_text,
                                    chunk_level="page",
                                    ocr_used=True,
                                )
                                continue
                            error = "OCR 未提取到文字"
                        except OCRUnavailable as exc:
                            error = str(exc)
                        except Exception as exc:
                            error = f"OCR 页面处理失败：{exc}"[:300]
                        yield DocumentUnit(
                            index=page_no,
                            page_no=page_no,
                            status="OCR_NEEDED",
                            error=error,
                            chunk_level="page",
                        )
                        continue
                    status = "OCR_NEEDED" if has_images else "EMPTY"
                    yield DocumentUnit(
                        index=page_no, page_no=page_no, status=status, chunk_level="page"
                    )
            except Exception as exc:  # 单页失败不影响其余页
                yield DocumentUnit(
                    index=page_no,
                    page_no=page_no,
                    status="FAILED",
                    error=str(exc)[:300],
                    chunk_level="page",
                )
    finally:
        doc.close()


def _iter_pdf_pypdf(source: Any, start_index: int, max_units: int) -> Iterator[DocumentUnit]:
    """pypdf 实现：纯 Python，按页懒加载，内存占用可控。"""
    from pypdf import PdfReader

    reader = PdfReader(_as_source(source))
    if reader.is_encrypted:
        raise DocumentParseError("PDF 已加密，无法提取文字")
    total = len(reader.pages)
    if max_units:
        total = min(total, max_units)
    for page_no in range(start_index, total + 1):
        try:
            page = reader.pages[page_no - 1]
            text = page.extract_text() or ""
            has_images = False
            try:
                has_images = bool(page.images)
            except Exception:
                has_images = False
            if text.strip():
                yield DocumentUnit(index=page_no, page_no=page_no, text=text, chunk_level="page")
            else:
                if settings.ocr_enabled and has_images:
                    try:
                        ocr_text = "\n".join(
                            text for image in page.images
                            if (text := _recognize_image(image.image))
                        )
                        if ocr_text:
                            yield DocumentUnit(
                                index=page_no,
                                page_no=page_no,
                                text=ocr_text,
                                chunk_level="page",
                                ocr_used=True,
                            )
                            continue
                        error = "OCR 未提取到文字"
                    except OCRUnavailable as exc:
                        error = str(exc)
                    except Exception as exc:
                        error = f"OCR 页面处理失败：{exc}"[:300]
                    yield DocumentUnit(
                        index=page_no,
                        page_no=page_no,
                        status="OCR_NEEDED",
                        error=error,
                        chunk_level="page",
                    )
                    continue
                yield DocumentUnit(
                    index=page_no,
                    page_no=page_no,
                    status="OCR_NEEDED" if has_images else "EMPTY",
                    chunk_level="page",
                )
        except Exception as exc:
            yield DocumentUnit(
                index=page_no,
                page_no=page_no,
                status="FAILED",
                error=str(exc)[:300],
                chunk_level="page",
            )


# ---------------------------------------------------------------------------
# DOCX（流式 XML 解析，不加载整份文档到 python-docx）
# ---------------------------------------------------------------------------

def _local_name(tag: str) -> str:
    """去掉 XML 命名空间前缀，只留本地标签名。"""
    return tag.rsplit("}", 1)[-1]


def _docx_paragraph_text(element: ET.Element) -> str:
    """提取一个 w:p 里的全部文本（含 w:t）。"""
    parts: list[str] = []
    for node in element.iter():
        if _local_name(node.tag) == "t" and node.text:
            parts.append(node.text)
    return "".join(parts).strip()


def _docx_heading_level(element: ET.Element) -> int:
    """识别 Word 标题样式，返回标题级别；非标题返回 0。"""
    for node in element.iter():
        if _local_name(node.tag) == "pStyle":
            val = next((v for k, v in node.attrib.items() if _local_name(k) == "val"), "")
            match = re.match(r"(?:Heading|标题)\s*(\d+)", val or "", re.IGNORECASE)
            if match:
                return int(match.group(1))
            if val and val.lower() in {"title", "subtitle"}:
                return 1
    return 0


def _docx_table_text(element: ET.Element) -> str:
    """把 w:tbl 转成按行拼接的纯文本。"""
    rows: list[str] = []
    for row in element.iter():
        if _local_name(row.tag) != "tr":
            continue
        cells: list[str] = []
        for cell in row:
            if _local_name(cell.tag) != "tc":
                continue
            texts = [n.text for n in cell.iter() if _local_name(n.tag) == "t" and n.text]
            cells.append("".join(texts).strip().replace("\n", " "))
        if any(cells):
            rows.append(" | ".join(cells))
    return "\n".join(rows)


def _embedded_images(zf: zipfile.ZipFile, part: str, refs: list[str]) -> Iterator[str]:
    """只读当前 XML 引用的包内图片，排除外链、缩略图和未引用的旧素材。"""
    folder, filename = posixpath.split(part)
    rels = f"{folder}/_rels/{filename}.rels"
    if not refs or rels not in zf.namelist():
        return
    images = {}
    for rel in ET.fromstring(zf.read(rels)):
        if rel.get("TargetMode") == "External" or not rel.get("Type", "").endswith("/image"):
            continue
        target = posixpath.normpath(posixpath.join(folder, rel.get("Target", ""))).lstrip("/")
        if target.startswith(folder.split("/")[0] + "/media/") and target in zf.NameToInfo:
            images[rel.get("Id")] = target
    for ref in dict.fromkeys(refs):
        if ref in images:
            yield images[ref]


def _ocr_embedded(zf: zipfile.ZipFile, images: list[str], unit: DocumentUnit) -> DocumentUnit:
    from PIL import Image

    if not images:
        unit.status = "EMPTY"
        return unit
    unit.status = "OCR_NEEDED"
    if not settings.ocr_enabled:
        unit.error = "OCR 未启用"
        return unit
    parts = []
    for name in images:
        try:
            if zf.getinfo(name).file_size > settings.ocr_max_pixels * 4:
                raise OCRUnavailable("图片超过 OCR 大小限制")
            with zf.open(name) as stream, Image.open(stream) as image:
                text = _recognize_image(image)
                if not text and image.format == "GIF" and image.is_animated:
                    # GIF 跳帧仍需解码中间差分帧。限制累计解码量，只对中间和末尾各追加一次 OCR。
                    last = min(image.n_frames - 1, 240, 512_000_000 // (image.width * image.height))
                    for frame in sorted({last // 2, last} - {0}):
                        image.seek(frame)
                        if text := _recognize_image(image):
                            break
                if text:
                    parts.append(text)
        except (EOFError, OSError, ValueError, OCRUnavailable, Image.DecompressionBombError) as exc:
            unit.error = f"嵌图 OCR 失败：{exc}"[:300]
    if parts:
        unit.text, unit.status, unit.ocr_used = "\n".join(parts), "OK", True
    elif not unit.error:
        unit.error = "嵌图 OCR 未提取到文字"
    return unit


def _image_ref(element: ET.Element) -> str:
    if _local_name(element.tag) not in {"blip", "imagedata"}:
        return ""
    return next((v for k, v in element.attrib.items() if _local_name(k) in {"embed", "id"}), "")


def _iter_binary_word(source: Any, start: int, limit: int, cursor: dict | None) -> Iterator[DocumentUnit]:
    """少数历史文件以 .docx 命名，实际是 OLE 二进制 Word。只通过标准输入交给本地 Tika。"""
    cap = 32 * 1024 * 1024
    with (Path(source).open("rb") if _is_path(source) else _as_source(source)) as stream:
        if stream.read(8) != bytes.fromhex("D0CF11E0A1B11AE1"):
            raise DocumentParseError("Word 文件格式无效，请检查原件")
        stream.seek(0)
        raw = stream.read(cap + 1)
    if len(raw) > cap:
        raise DocumentParseError("旧版 Word 超过 32 MiB，请另存为 DOCX")
    if "EncryptedPackage".encode("utf-16-le") in raw:
        raise DocumentParseError("Word 文档已加密，无法提取文字")
    if "WordDocument".encode("utf-16-le") not in raw:
        raise DocumentParseError("该复合文档缺少 Word 正文流")
    if not settings.tika_jar:
        raise DocumentParseError("检测到旧版 Word，请配置 TIKA_JAR 或另存为 DOCX")
    with tempfile.TemporaryFile() as output:
        try:
            subprocess.run(
                ["java", "-Xmx384m", "-Djava.awt.headless=true", "-jar", settings.tika_jar,
                 "-t", "--encoding=UTF-8", "-"],
                input=raw, stdout=output, stderr=subprocess.DEVNULL, timeout=90, check=True,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            raise DocumentParseError("旧版 Word 解析失败，请检查 Java、TIKA_JAR 和文档格式") from exc
        if output.tell() > cap:
            raise DocumentParseError("旧版 Word 提取结果过长，请拆分后再导入")
        output.seek(0)
        plain = output.read()
    for unit in _iter_text(plain, start, limit, cursor):
        unit.line_start = unit.line_end = None
        unit.chunk_level = "section"
        unit.text_cursor = {**(unit.text_cursor or {}), "engine": "tika-word"}
        yield unit


def _iter_docx(source: Any, start_index: int = 1, max_units: int = 0) -> Iterator[DocumentUnit]:
    """流式解析 DOCX：按章节与长度产出单元。"""
    file_obj = _as_source(source)
    with zipfile.ZipFile(file_obj) as zf:
        try:
            xml_stream = zf.open("word/document.xml")
        except KeyError as exc:
            raise DocumentParseError("DOCX 文件结构损坏：缺少 word/document.xml") from exc

        stack: list[ET.Element] = []
        refs: list[str] = []
        table_depth = 0
        buffer: list[str] = []
        buffer_size = 0
        buffer_start_line = 1
        line_counter = 0
        section: str | None = None
        unit_index = 0

        def flush(end_line: int) -> DocumentUnit | None:
            nonlocal buffer, buffer_size, buffer_start_line, unit_index
            text = "\n".join(buffer).strip()
            if not text:
                buffer = []
                buffer_size = 0
                return None
            unit_index += 1
            unit = DocumentUnit(
                index=unit_index,
                page_no=None,
                text=text,
                section=section,
                line_start=buffer_start_line,
                line_end=end_line,
                chunk_level="section",
            )
            buffer = []
            buffer_size = 0
            return unit

        with xml_stream:
            for event, element in ET.iterparse(xml_stream, events=("start", "end")):
                tag = _local_name(element.tag)
                if event == "start":
                    stack.append(element)
                    if not line_counter and (ref := _image_ref(element)):
                        refs.append(ref)
                    if tag == "tbl":
                        table_depth += 1
                    continue

                # 结束事件
                if stack:
                    stack.pop()
                if tag == "tbl":
                    table_depth -= 1
                    if not table_depth and stack:
                        stack[-1].remove(element)
                    continue

                if tag == "p" and not table_depth:
                    # 先取样式与文本，再 clear，避免清空后丢失标题信息
                    level = _docx_heading_level(element)
                    text = _docx_paragraph_text(element)
                    stack[-1].remove(element)
                    if not text:
                        continue
                    line_counter += 1
                    if level:
                        pending = flush(line_counter - 1)
                        if pending and pending.index >= start_index:
                            yield pending
                        if max_units and unit_index >= max_units:
                            return
                        section = text[:200]
                        buffer_start_line = line_counter
                        buffer = [text]
                        buffer_size = len(text)
                        continue
                    if not buffer:
                        buffer_start_line = line_counter
                    buffer.append(text)
                    buffer_size += len(text) + 1
                    if buffer_size >= UNIT_TARGET_CHARS:
                        unit = flush(line_counter)
                        if unit and unit.index >= start_index:
                            yield unit
                        if max_units and unit_index >= max_units:
                            return

                elif tag == "tr" and table_depth == 1:
                    # 逐行释放表格，避免保留整张大表以及大量已清空的 XML 子节点。
                    text = _docx_table_text(element)
                    stack[-1].remove(element)
                    if text:
                        line_counter += 1
                        if not buffer:
                            buffer_start_line = line_counter
                        buffer.append(text)
                        buffer_size += len(text) + 1
                        if buffer_size >= UNIT_TARGET_CHARS:
                            unit = flush(line_counter)
                            if unit and unit.index >= start_index:
                                yield unit
                            if max_units and unit_index >= max_units:
                                return

        final = flush(line_counter)
        if final and final.index >= start_index:
            yield final
        if not line_counter:
            for index, name in enumerate(_embedded_images(zf, "word/document.xml", refs), 1):
                if max_units and index > max_units:
                    break
                if index >= start_index:
                    yield _ocr_embedded(zf, [name], DocumentUnit(index=index, section=f"嵌图 {index}", chunk_level="section"))


# ---------------------------------------------------------------------------
# PPTX（按幻灯片 XML 流式解析）
# ---------------------------------------------------------------------------

def _slide_sort_key(name: str) -> int:
    match = re.search(r"(\d+)", name)
    return int(match.group(1)) if match else 0


def _pptx_slide_text(xml_bytes: bytes) -> tuple[str, str | None]:
    """从单张幻灯片 XML 提取文本，并取第一行作为标题。"""
    root = ET.fromstring(xml_bytes)
    lines: list[str] = []
    for node in root.iter():
        if _local_name(node.tag) == "t" and node.text and node.text.strip():
            lines.append(node.text.strip())
    if not lines:
        return "", None
    title = lines[0][:120]
    return "\n".join(lines), title


def _iter_pptx(source: Any, start_index: int = 1, max_units: int = 0) -> Iterator[DocumentUnit]:
    """流式解析 PPTX：一个单元 = 一张幻灯片。"""
    file_obj = _as_source(source)
    with zipfile.ZipFile(file_obj) as zf:
        names = set(zf.namelist())
        slide_names = sorted(
            (n for n in names if re.match(r"ppt/slides/slide\d+\.xml$", n)),
            key=_slide_sort_key,
        )
        total = len(slide_names)
        if max_units:
            total = min(total, max_units)
        for page_no in range(start_index, total + 1):
            name = slide_names[page_no - 1]
            try:
                xml = zf.read(name)
                text, title = _pptx_slide_text(xml)
                # 演讲者备注经常写着思路与数据来源，对检索很有价值
                notes_name = f"ppt/notesSlides/notesSlide{_slide_sort_key(name)}.xml"
                if notes_name in names:
                    notes, _ = _pptx_slide_text(zf.read(notes_name))
                    if notes:
                        text = f"{text}\n[备注] {notes}" if text else f"[备注] {notes}"
                if text.strip():
                    yield DocumentUnit(
                        index=page_no,
                        page_no=page_no,
                        text=text,
                        section=title,
                        chunk_level="slide",
                    )
                else:
                    refs = [ref for node in ET.fromstring(xml).iter() if (ref := _image_ref(node))]
                    images = list(_embedded_images(zf, name, refs))
                    yield _ocr_embedded(zf, images, DocumentUnit(index=page_no, page_no=page_no, chunk_level="slide"))
            except Exception as exc:
                yield DocumentUnit(
                    index=page_no,
                    page_no=page_no,
                    status="FAILED",
                    error=str(exc)[:300],
                    chunk_level="slide",
                )


# ---------------------------------------------------------------------------
# 纯文本 / Markdown（按行流式）
# ---------------------------------------------------------------------------

def _detect_encoding(head: bytes) -> str:
    """根据文件头部猜测编码：UTF-8 优先，其次 GB18030。"""
    try:
        # 头部采样可能刚好截在 UTF-8 汉字中间，未完成的尾字不能判为 GBK。
        codecs.getincrementaldecoder("utf-8")().decode(head, final=False)
        return "utf-8"
    except UnicodeDecodeError:
        return "gb18030"


def _open_text_stream(source: Any):
    """打开文本流，自动处理编码。"""
    if _is_path(source):
        path = Path(source)
        with path.open("rb") as fh:
            head = fh.read(64 * 1024)
        encoding = _detect_encoding(head)
        return path.open("r", encoding=encoding, errors="replace")
    raw = source if isinstance(source, bytes) else source.getvalue()
    encoding = _detect_encoding(raw[:65536])
    return io.TextIOWrapper(io.BytesIO(raw), encoding=encoding, errors="replace")


def _iter_text(source: Any, start_index: int = 1, max_units: int = 0,
               cursor: dict | None = None) -> Iterator[DocumentUnit]:
    """纯文本/Markdown 流式按行解析，按标题与长度切单元。"""
    buffer: list[str] = []
    buffer_size = 0
    buffer_start = 1
    line_no = 0
    unit_index = 0
    section: str | None = None

    def flush(end_line: int, position: int, continued: bool = False, skip_chars: int = 0) -> DocumentUnit | None:
        nonlocal buffer, buffer_size, unit_index
        # 大源码也走文本流。移除空行时同步移动原文边界，保留首行的有效缩进。
        first, last = 0, len(buffer)
        while first < last and not buffer[first].strip():
            first += 1
        while last > first and not buffer[last - 1].strip():
            last -= 1
        if first == last:
            buffer = []
            buffer_size = 0
            return None
        unit_index += 1
        unit = DocumentUnit(
            index=unit_index,
            page_no=None,
            text="\n".join(buffer[first:last]),
            section=section,
            line_start=buffer_start + first,
            line_end=end_line - (len(buffer) - last),
            chunk_level="text",
            text_cursor={"position": position, "skip_chars": skip_chars, "line": end_line,
                         "continued": continued, "section": section},
        )
        buffer = []
        buffer_size = 0
        return unit

    stream = _open_text_stream(source)
    try:
        continued = False
        position = skip_chars = 0
        if cursor and start_index > 1:
            # TextIOWrapper 的 tell 值包含解码器状态，不能用字符数替代。
            position = cursor["position"]
            stream.seek(position)
            skip_chars = cursor.get("skip_chars", 0)
            if skip_chars:
                stream.read(skip_chars)
            line_no, section = cursor["line"], cursor["section"]
            continued = cursor["continued"]
            unit_index = start_index - 1
        while not max_units or unit_index < max_units:
            raw_line = stream.readline(UNIT_TARGET_CHARS * 2)
            if not raw_line:
                break
            if not continued:
                line_no += 1
            line = raw_line.rstrip("\r\n")
            stripped = line.strip()
            heading: str | None = None
            if not continued and stripped.startswith("#"):
                heading = stripped.lstrip("#").strip()[:200] or None
            elif not continued and len(stripped) <= 80 and _CN_HEADING_RE.match(stripped):
                heading = stripped
            continued = not raw_line.endswith("\n")

            if heading and buffer_size > 0:
                # 已预读到下一个标题。保留上个边界和不足一个单元的字符偏移，
                # 避免对数百万行短文本逐行调用开销较大的 TextIOWrapper.tell()。
                unit = flush(line_no - 1, position, skip_chars=skip_chars)
                if unit and unit.index >= start_index:
                    yield unit
                if max_units and unit_index >= max_units:
                    return
                buffer_start = line_no

            if heading:
                section = heading
                position, skip_chars = stream.tell(), 0
            else:
                skip_chars += len(raw_line)
            if not buffer:
                buffer_start = line_no
            buffer.append(line)
            buffer_size += len(line) + 1
            if buffer_size >= UNIT_TARGET_CHARS:
                position, skip_chars = stream.tell(), 0
                unit = flush(line_no, position, continued)
                if unit and unit.index >= start_index:
                    yield unit
                if max_units and unit_index >= max_units:
                    return
        final = flush(line_no, stream.tell(), continued)
        if final and final.index >= start_index:
            yield final
    finally:
        stream.close()


# ---------------------------------------------------------------------------
# 图片 OCR
# ---------------------------------------------------------------------------

def _recognize_image(image: Any) -> str:
    """独立图像先检查尺寸再解码，统一为灰度 PNG，兼容不支持 WebP 的引擎。"""
    if image.width * image.height > settings.ocr_max_pixels or max(image.size) > 32000:
        raise OCRUnavailable(f"图片超过 OCR 像素限制（{settings.ocr_max_pixels}），请缩小后重试")
    with io.BytesIO() as buf:
        image.convert("L").save(buf, format="PNG")
        return ocr_image(buf.getvalue())


def _iter_image(source: Any, start_index: int = 1, max_units: int = 0) -> Iterator[DocumentUnit]:
    """多页 TIFF 按帧处理，单帧识别失败不阻塞其它页。"""
    from PIL import Image

    if not settings.ocr_enabled:
        if start_index == 1:
            yield DocumentUnit(index=1, page_no=1, status="OCR_NEEDED", error="OCR 未启用")
        return
    try:
        image = Image.open(_as_source(source))
    except Exception as exc:
        yield DocumentUnit(index=start_index, page_no=start_index, status="FAILED", error=f"图片读取失败：{exc}"[:300])
        return
    with image:
        total = getattr(image, "n_frames", 1)
        for page in range(start_index, min(total, max_units or total) + 1):
            try:
                image.seek(page - 1)
                text = _recognize_image(image)
                if not text:
                    raise OCRUnavailable("OCR 未提取到文字")
                yield DocumentUnit(index=page, page_no=page, text=text, ocr_used=True)
            except OCRUnavailable as exc:
                yield DocumentUnit(index=page, page_no=page, status="OCR_NEEDED", error=str(exc))
            except Exception as exc:
                yield DocumentUnit(index=page, page_no=page, status="FAILED", error=f"图片 OCR 失败：{exc}"[:300])


# ---------------------------------------------------------------------------
# 源码（tree-sitter，单文件体积有限，整文件读入）
# ---------------------------------------------------------------------------

def _iter_code(source: Any, language: str | None, start_index: int = 1, max_units: int = 0,
               cursor: dict | None = None) -> Iterator[DocumentUnit]:
    """源码按函数/类切分；文件过大时退化为文本流。"""
    if _is_path(source):
        path = Path(source)
        size = path.stat().st_size
        if size > settings.parse_max_code_bytes:
            yield from _iter_text(source, start_index, max_units, cursor)
            return
        raw = path.read_bytes()
    else:
        raw = source if isinstance(source, bytes) else source.getvalue()

    text = decode_text(raw)
    from app.services.code_splitter import split_code

    blocks = split_code(text, language)
    for i, block in enumerate(blocks, start=1):
        if i < start_index:
            continue
        if max_units and i > max_units:
            break
        yield DocumentUnit(
            index=i,
            page_no=None,
            text=block.text,
            section=block.symbol,
            line_start=block.start_line,
            line_end=block.end_line,
            chunk_level="function",
        )


class _HtmlBody(HTMLParser):
    """从离线网页提取可见段落、代码示例和表格行，绝不请求外部资源。"""

    def __init__(self):
        super().__init__()
        self.parts: list[str] = []
        self.hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style", "template", "noscript", "svg", "head"}:
            self.hidden += 1
        elif not self.hidden and tag in {"br", "p", "div", "li", "tr", "pre", "section", "h1", "h2", "h3", "h4"}:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in {"script", "style", "template", "noscript", "svg", "head"}:
            self.hidden = max(0, self.hidden - 1)
        elif not self.hidden:
            if tag in {"td", "th"}:
                self.parts.append("\t")
            elif tag in {"p", "li", "div", "tr", "pre", "h1", "h2", "h3", "h4"}:
                self.parts.append("\n")

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def iter_units(
    file_name: str,
    source: Any,
    *,
    language: str | None = None,
    doc_type: str | None = None,
    start_index: int = 1,
    max_units: int = 0,
    text_cursor: dict | None = None,
) -> Iterator[DocumentUnit]:
    """按文件类型产出解析单元。source 可以是本地路径、bytes 或 BytesIO。

    start_index 用于断点续跑：解析器直接从指定单元开始产出（PDF/PPT 随机访问，
    文本流有检查点时直接 seek，无检查点则兼容旧任务顺序跳过）。
    """
    ext = Path(file_name).suffix.lower()
    if ext == ".doc" and settings.tika_jar:
        yield from _iter_binary_word(source, start_index, max_units, text_cursor)
        return
    legacy_tip = LEGACY_OFFICE_EXTS.get(ext)
    if legacy_tip:
        raise DocumentParseError(legacy_tip)

    if ext in {".html", ".htm"} and doc_type == "code":
        yield from _iter_text(source, start_index, max_units, text_cursor)
        return
    if ext in {".html", ".htm"}:
        html = _HtmlBody()
        with _open_text_stream(source) as stream:
            while data := stream.read(65536):
                html.feed(data)
        html.close()
        plain = "\n".join(line.strip() for line in "".join(html.parts).splitlines() if line.strip())
        if not plain:
            # 工程入口常只有挂载点和脚本。仅作为本地源码读取，不执行脚本或访问外链。
            for unit in _iter_text(source, start_index, max_units, text_cursor):
                unit.chunk_level = "html_source"
                yield unit
            return
        for unit in _iter_text(plain.encode(), start_index, max_units, text_cursor):
            # 清洗后的纯文本行数不等于 HTML 源码行号。
            unit.line_start = unit.line_end = None
            yield unit
        return

    if doc_type == "code" or ext in {".py", ".c", ".h", ".cpp", ".cc", ".hpp", ".java",
                                      ".js", ".jsx", ".mjs", ".ts", ".tsx", ".go", ".rs",
                                      ".cs", ".php", ".rb", ".sql", ".sh", ".ps1"}:
        yield from _iter_code(source, language, start_index, max_units, text_cursor)
        return

    if ext == ".pdf":
        yield from _iter_pdf(source, start_index, max_units)
        return
    if ext == ".docx":
        try:
            yield from _iter_docx(source, start_index, max_units)
        except zipfile.BadZipFile:
            yield from _iter_binary_word(source, start_index, max_units, text_cursor)
        return
    if ext == ".pptx":
        yield from _iter_pptx(source, start_index, max_units)
        return
    if ext in IMAGE_EXTS:
        yield from _iter_image(source, start_index, max_units)
        return

    # 其它文本类文件
    yield from _iter_text(source, start_index, max_units, text_cursor)


def count_units(file_name: str, source: Any) -> int:
    """估算解析单元总数（PDF 页数 / PPT 幻灯片数），无法判断时返回 0。"""
    ext = Path(file_name).suffix.lower()
    try:
        if ext == ".pdf":
            try:
                import pymupdf as fitz

                doc = fitz.open(str(source)) if _is_path(source) else fitz.open(stream=source, filetype="pdf")
                try:
                    return int(doc.page_count)
                finally:
                    doc.close()
            except ImportError:
                from pypdf import PdfReader

                return len(PdfReader(_as_source(source)).pages)
        if ext == ".pptx":
            file_obj = _as_source(source)
            with zipfile.ZipFile(file_obj) as zf:
                return sum(1 for n in zf.namelist() if re.match(r"ppt/slides/slide\d+\.xml$", n))
        if ext in IMAGE_EXTS and settings.ocr_enabled:
            from PIL import Image
            with Image.open(_as_source(source)) as image:
                return getattr(image, "n_frames", 1)
    except Exception:
        return 0
    return 0


def parse_document(file_name: str, raw: bytes) -> list[ParsedBlock] | None:
    """兼容旧接口：把结构化文档一次性解析成块列表（仅用于专题规划的小文件）。

    返回 None 表示不需要专门解析，调用方回退到纯文本解码。
    """
    ext = Path(file_name).suffix.lower()
    legacy_tip = LEGACY_OFFICE_EXTS.get(ext)
    if legacy_tip:
        raise DocumentParseError(legacy_tip)
    if ext not in SUPPORTED_EXTS:
        return None
    try:
        blocks = [
            ParsedBlock(text=unit.text, page_num=unit.page_no, section=unit.section)
            for unit in iter_units(file_name, raw)
            if unit.status == "OK" and unit.text.strip()
        ]
    except DocumentParseError:
        raise
    except Exception as exc:
        raise DocumentParseError(f"{ext} 解析失败：{exc}") from exc
    if not blocks:
        raise DocumentParseError("文档里没有可提取的文字（可能是扫描件或加密文件）")
    return blocks
