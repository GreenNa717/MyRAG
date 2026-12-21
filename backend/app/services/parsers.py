"""文档解析：把 PDF / Word / PPT 转成带页码与章节的结构化文本块。

为什么单独成模块：
  * 上层 ingest 只关心「给我一串带位置信息的文本块」，不关心原始格式；
  * 三种格式的差异（页、幻灯片、标题样式）全部收敛在这里；
  * 新增格式（如 .xlsx、.md）只需写一个 `_parse_xxx` 并注册到 PARSERS。

输出约定：
  * `ParsedBlock.page_num` 仅 PDF / PPT 有值，Word 没有物理页码，保持 None；
  * `ParsedBlock.section` 取最近的标题（Word 标题样式 / 幻灯片标题 / PDF 无）；
  * 解析失败抛 `DocumentParseError`，其文案会直接展示在项目详情的失败原因里。
"""

from __future__ import annotations

import io
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

# 单个解析块的目标字符上限，超过就把一页/一节再按段落拆开
MAX_BLOCK_CHARS = 1200

# 这些格式有专门的解析器；不在表内的走纯文本解码
SUPPORTED_EXTS: frozenset[str] = frozenset({".pdf", ".docx", ".pptx"})

# 旧版 Office 二进制格式，python 生态没有可靠纯 Python 解析器
LEGACY_OFFICE_EXTS: dict[str, str] = {
    ".doc": "旧版 Word（.doc）无法解析，请另存为 .docx 后重新投递",
    ".ppt": "旧版 PowerPoint（.ppt）无法解析，请另存为 .pptx 后重新投递",
}


@dataclass(slots=True)
class ParsedBlock:
    """解析结果的最小单元：一段可独立切片的正文 + 位置信息。"""

    text: str
    page_num: int | None = None
    section: str | None = None


class DocumentParseError(Exception):
    """解析失败。message 面向用户，直接写进 files.error_msg。"""


def parse_document(file_name: str, raw: bytes) -> list[ParsedBlock] | None:
    """按扩展名解析文档。

    返回 None 表示「不需要专门解析」，调用方回退到纯文本解码（.md / .txt / .tex 等）。
    解析失败抛 DocumentParseError，绝不返回空列表冒充成功。
    """
    ext = Path(file_name).suffix.lower()

    legacy_tip = LEGACY_OFFICE_EXTS.get(ext)
    if legacy_tip:
        raise DocumentParseError(legacy_tip)

    parser = PARSERS.get(ext)
    if parser is None:
        return None

    try:
        blocks = parser(raw)
    except DocumentParseError:
        raise
    except Exception as exc:  # 第三方库抛出的异常五花八门，统一转成可读文案
        raise DocumentParseError(f"{ext} 解析失败：{exc}") from exc

    # 过滤空白块：加密 PDF、纯图片页都会产出空串
    cleaned = [block for block in blocks if block.text.strip()]
    if not cleaned:
        raise DocumentParseError("文档里没有可提取的文字（可能是扫描件或加密文件）")
    return cleaned


def _split_long_text(text: str, page_num: int | None, section: str | None) -> list[ParsedBlock]:
    """把一个长文本按空行段落装进不超过 MAX_BLOCK_CHARS 的块。

    用于 PDF 单页文字过多、或 Word 某节特别长的情况；
    只在段落边界断开，避免一条句子被切成两半。
    """
    paragraphs = [p.strip() for p in text.split("\n\n") if p.strip()]
    if not paragraphs:
        return []

    blocks: list[ParsedBlock] = []
    buffer: list[str] = []
    size = 0

    def flush() -> None:
        nonlocal buffer, size
        merged = "\n\n".join(buffer).strip()
        if merged:
            blocks.append(ParsedBlock(text=merged, page_num=page_num, section=section))
        buffer = []
        size = 0

    for paragraph in paragraphs:
        if size and size + len(paragraph) > MAX_BLOCK_CHARS:
            flush()
        buffer.append(paragraph)
        size += len(paragraph) + 2

        # 单段本身就超长（例如 PDF 没有空行），按行硬切
        while size > MAX_BLOCK_CHARS:
            merged = "\n".join(buffer)
            head, tail = merged[:MAX_BLOCK_CHARS], merged[MAX_BLOCK_CHARS:]
            blocks.append(ParsedBlock(text=head.strip(), page_num=page_num, section=section))
            buffer = [tail] if tail.strip() else []
            size = len(tail)

    flush()
    return blocks


def _parse_pdf(raw: bytes) -> list[ParsedBlock]:
    """PDF：按页提取文字，页码即物理页序号（从 1 开始）。"""
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(raw))
    if reader.is_encrypted:
        raise DocumentParseError("PDF 已加密，无法提取文字")

    blocks: list[ParsedBlock] = []
    for index, page in enumerate(reader.pages, start=1):
        try:
            text = page.extract_text() or ""
        except Exception:
            text = ""  # 单页失败不影响其余页
        blocks.extend(_split_long_text(text, page_num=index, section=None))
    return blocks


def _parse_docx(raw: bytes) -> list[ParsedBlock]:
    """Word：按标题样式分节，正文段落与表格按原顺序保留。

    Word 没有固定分页，因此 page_num 统一为 None；
    定位靠 section（章节标题）+ 切片正文，引用弹窗里展示章节名。
    """
    from docx import Document
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    document = Document(io.BytesIO(raw))
    blocks: list[ParsedBlock] = []
    buffer: list[str] = []
    section: str | None = None

    def flush() -> None:
        nonlocal buffer
        text = "\n".join(buffer).strip()
        if text:
            blocks.extend(_split_long_text(text, page_num=None, section=section))
        buffer = []

    def buffer_size() -> int:
        return sum(len(line) + 1 for line in buffer)

    # 按 body 的子元素顺序遍历，才能在正文里保留表格的原始位置
    for child in document.element.body.iterchildren():
        tag = child.tag.rsplit("}", 1)[-1]

        if tag == "p":
            paragraph = Paragraph(child, document)
            text = paragraph.text.strip()
            if not text:
                continue

            style_name = (paragraph.style.name or "") if paragraph.style is not None else ""
            is_heading = style_name.startswith("Heading") or style_name.startswith("标题")
            if is_heading:
                flush()
                section = text
                buffer.append(text)
                continue

            buffer.append(text)
            if buffer_size() >= MAX_BLOCK_CHARS:
                flush()

        elif tag == "tbl":
            table = Table(child, document)
            rows: list[str] = []
            for row in table.rows:
                cells = [cell.text.strip().replace("\n", " ") for cell in row.cells]
                if any(cells):
                    rows.append(" | ".join(cells))
            if rows:
                buffer.append("\n".join(rows))
                if buffer_size() >= MAX_BLOCK_CHARS:
                    flush()

    flush()
    return blocks


def _parse_pptx(raw: bytes) -> list[ParsedBlock]:
    """PPT：每张幻灯片一个块，页码即幻灯片序号，章节取幻灯片标题。"""
    from pptx import Presentation

    presentation = Presentation(io.BytesIO(raw))
    blocks: list[ParsedBlock] = []

    for index, slide in enumerate(presentation.slides, start=1):
        lines: list[str] = []
        title: str | None = None

        for shape in slide.shapes:
            if shape.has_text_frame:
                text = "\n".join(p.text for p in shape.text_frame.paragraphs).strip()
                if not text:
                    continue
                # 标题占位符：取第一行作为本节标题
                if title is None and getattr(shape, "is_placeholder", False):
                    title = text.splitlines()[0][:80]
                lines.append(text)

            if getattr(shape, "has_table", False):
                for row in shape.table.rows:
                    cells = [cell.text.strip().replace("\n", " ") for cell in row.cells]
                    if any(cells):
                        lines.append(" | ".join(cells))

        # 演讲者备注经常写着思路与数据来源，对检索很有价值
        try:
            notes = slide.notes_slide.notes_text_frame.text.strip()
        except Exception:
            notes = ""
        if notes:
            lines.append(f"[备注] {notes}")

        if lines:
            blocks.extend(
                _split_long_text("\n".join(lines), page_num=index, section=title)
            )

    return blocks


# 扩展名 → 解析函数。新增格式在这里加一行即可
PARSERS: dict[str, Callable[[bytes], list[ParsedBlock]]] = {
    ".pdf": _parse_pdf,
    ".docx": _parse_docx,
    ".pptx": _parse_pptx,
}
