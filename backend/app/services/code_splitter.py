"""源码切分：优先按语法树的函数/类边界切块，失败时回退按行累积。

为什么不能按固定字数切代码：
  * 一个函数被切成两半，检索时只能看到半截逻辑，回答会胡编；
  * 跨块重叠会让同一段代码出现两次，引用角标指向混乱。

策略：
  1. 用 tree-sitter 解析出顶层定义（函数、类、以及紧邻的注释）；
  2. 相邻的非定义片段（import、全局变量）合并成一个「文件头」块，避免碎片化；
  3. 单个定义过大（比如几千行的类）时按行再切，符号名后加序号；
  4. 语言不支持或解析失败就走行级回退，行为与 M1 完全一致。

上层只依赖 `split_code()` 返回的 CodeBlock，不关心是否真的走了 AST。
"""

from __future__ import annotations

import importlib
import re
from dataclasses import dataclass
from functools import lru_cache

from tree_sitter import Language, Node, Parser

# 单个代码块的目标上限；超过就按行再切
MAX_BLOCK_CHARS = 2400
# 行级回退时的目标长度与重叠长度（与 nas.md 8.2 一致）
FALLBACK_TARGET = 700
FALLBACK_OVERLAP = 60

# 语言 → (Python 模块名, 语言工厂函数名)。新增语言在这里加一行
LANGUAGE_MODULES: dict[str, tuple[str, str]] = {
    "python": ("tree_sitter_python", "language"),
    "javascript": ("tree_sitter_javascript", "language"),
    "typescript": ("tree_sitter_typescript", "language_typescript"),
    "tsx": ("tree_sitter_typescript", "language_tsx"),
    "cpp": ("tree_sitter_cpp", "language"),
    "c": ("tree_sitter_cpp", "language"),
}

# 注释节点：紧邻定义的注释应当跟着定义走，读代码的人需要它
COMMENT_TYPES: frozenset[str] = frozenset({"comment", "line_comment", "block_comment"})

# 各语言的「定义节点」类型。命中即视为一个独立可切块单元
DEFINITION_TYPES: dict[str, frozenset[str]] = {
    "python": frozenset({"function_definition", "class_definition", "decorated_definition"}),
    "javascript": frozenset(
        {
            "function_declaration",
            "class_declaration",
            "generator_function_declaration",
            "method_definition",
            "lexical_declaration",
            "export_statement",
        }
    ),
    "typescript": frozenset(
        {
            "function_declaration",
            "class_declaration",
            "abstract_class_declaration",
            "interface_declaration",
            "enum_declaration",
            "method_definition",
            "lexical_declaration",
            "export_statement",
        }
    ),
    "tsx": frozenset(
        {
            "function_declaration",
            "class_declaration",
            "interface_declaration",
            "method_definition",
            "lexical_declaration",
            "export_statement",
        }
    ),
    "cpp": frozenset(
        {"function_definition", "class_specifier", "struct_specifier", "namespace_definition"}
    ),
    "c": frozenset({"function_definition", "struct_specifier"}),
}

# 行级回退时用于识别「这里开始一个新函数/类」的简易正则
_SYMBOL_RE = re.compile(
    r"^\s*(?:async\s+)?(?:def|class|function|func|public|private|protected|static|void|int|"
    r"float|double|char|bool|auto|export)\b[^\n=]*?([A-Za-z_]\w*)\s*[\(:<]",
)


@dataclass(slots=True)
class CodeBlock:
    """源码切片。start_line / end_line 为 1-based 闭区间，供引用高亮使用。"""

    start_line: int
    end_line: int
    symbol: str | None
    text: str


@lru_cache(maxsize=8)
def _load_language(language: str) -> Language | None:
    """按语言名加载 tree-sitter 语法包，加载失败返回 None（走回退逻辑）。

    结果缓存，避免每个文件都重新 import 与构造 Language。
    """
    spec = LANGUAGE_MODULES.get(language)
    if spec is None:
        return None
    module_name, factory_name = spec
    try:
        module = importlib.import_module(module_name)
        factory = getattr(module, factory_name)
        return Language(factory())
    except Exception:
        return None


@lru_cache(maxsize=8)
def _get_parser(language: str) -> Parser | None:
    """构造并缓存 Parser；语法包不可用时返回 None。"""
    lang = _load_language(language)
    if lang is None:
        return None
    try:
        return Parser(lang)
    except Exception:
        return None


def split_code(source: str, language: str | None) -> list[CodeBlock]:
    """切分源码。这是本模块唯一对外入口。

    @param source   文件全文
    @param language files.language 字段（python / cpp / typescript …）
    @return 按出现顺序排列的代码块，至少返回一块（空文件返回空列表）
    """
    if not source.strip():
        return []

    blocks = _split_by_ast(source, language)
    if blocks:
        return blocks
    return _split_by_lines(source)


def _node_symbol(node: Node) -> str | None:
    """取节点名字：优先 name 字段，其次第一个 identifier 子节点。"""
    name_node = node.child_by_field_name("name")
    if name_node is not None and name_node.text:
        return name_node.text.decode("utf-8", errors="ignore")[:120]

    for child in node.children:
        if child.type in {"identifier", "type_identifier", "property_identifier"} and child.text:
            return child.text.decode("utf-8", errors="ignore")[:120]
    return None


def _split_by_ast(source: str, language: str | None) -> list[CodeBlock]:
    """按语法树切分；语言不支持或解析失败时返回空列表表示需要回退。"""
    if not language:
        return []
    parser = _get_parser(language)
    if parser is None:
        return []

    try:
        tree = parser.parse(source.encode("utf-8"))
    except Exception:
        return []

    definition_types = DEFINITION_TYPES.get(language, frozenset())
    if not definition_types:
        return []

    lines = source.splitlines()
    total_lines = len(lines)

    # (起始行, 结束行, 符号名) 的原始切片序列，行号为 0-based 闭区间
    raw_blocks: list[tuple[int, int, str | None]] = []
    pending: list[tuple[int, int]] = []
    leading_comment: tuple[int, int] | None = None

    def flush_pending() -> None:
        nonlocal pending
        if pending:
            start = pending[0][0]
            end = max(item[1] for item in pending)
            raw_blocks.append((start, end, None))
            pending = []

    for child in tree.root_node.children:
        if child.type in COMMENT_TYPES:
            if pending:
                # 已经积累了非定义片段，注释也归入其中
                pending.append((child.start_point[0], child.end_point[0]))
            else:
                # 紧邻下一个定义的注释，稍后并入定义块
                if leading_comment is None:
                    leading_comment = (child.start_point[0], child.end_point[0])
                else:
                    leading_comment = (leading_comment[0], child.end_point[0])
            continue

        if child.type in definition_types:
            flush_pending()
            start = leading_comment[0] if leading_comment else child.start_point[0]
            raw_blocks.append((start, child.end_point[0], _node_symbol(child)))
            leading_comment = None
            continue

        # 其他节点（import / 全局变量 / 表达式）：并入待合并片段
        if leading_comment is not None:
            pending.append(leading_comment)
            leading_comment = None
        pending.append((child.start_point[0], child.end_point[0]))

    flush_pending()
    if leading_comment is not None:
        raw_blocks.append((leading_comment[0], leading_comment[1], None))

    if not raw_blocks:
        return []

    # 按行号排序并裁掉越界行，防止 tree-sitter 的 EOF 行号超出实际行数
    raw_blocks.sort(key=lambda item: item[0])
    blocks: list[CodeBlock] = []
    for start, end, symbol in raw_blocks:
        start = max(0, min(start, total_lines - 1))
        end = max(start, min(end, total_lines - 1))
        blocks.extend(_emit_block(lines, start, end, symbol))
    return blocks


def _emit_block(lines: list[str], start: int, end: int, symbol: str | None) -> list[CodeBlock]:
    """把一段行区间输出成一个或多个 CodeBlock（过大时按行再切）。"""
    start, end = _trim_range(lines, start, end)
    text = "\n".join(lines[start : end + 1])
    if not text.strip():
        return []

    if len(text) <= MAX_BLOCK_CHARS:
        return [CodeBlock(start_line=start + 1, end_line=end + 1, symbol=symbol, text=text)]

    # 超长定义：按 MAX_BLOCK_CHARS 行数均分，保留完整行边界
    result: list[CodeBlock] = []
    cursor = start
    part = 1
    approx_total_parts = max(2, (len(text) // MAX_BLOCK_CHARS) + 1)
    while cursor <= end:
        size = 0
        stop = cursor
        while stop <= end and (size < MAX_BLOCK_CHARS or stop == cursor):
            size += len(lines[stop]) + 1
            stop += 1
        first, last = _trim_range(lines, cursor, stop - 1)
        part_text = "\n".join(lines[first:last + 1])
        if part_text.strip():
            result.append(
                CodeBlock(
                    start_line=first + 1,
                    end_line=last + 1,
                    symbol=f"{symbol} ({part}/{approx_total_parts})" if symbol else None,
                    text=part_text,
                )
            )
        cursor = stop
        part += 1
    return result


def _trim_range(lines: list[str], start: int, end: int) -> tuple[int, int]:
    """裁掉首尾空行，同步修正行号，保留正文缩进。区间为零起点、两端包含。"""
    while start <= end and not lines[start].strip():
        start += 1
    while end >= start and not lines[end].strip():
        end -= 1
    return start, end


def _split_by_lines(source: str) -> list[CodeBlock]:
    """行级回退切分：按目标长度累积，在函数声明处优先断开，并保留少量重叠。

    与 M1 的行为一致，用于语言不支持（go / rust / java …）或语法包加载失败时。
    """
    lines = source.splitlines()
    if not lines:
        return []

    blocks: list[CodeBlock] = []
    start = 0
    buffer_len = 0

    def flush(end: int) -> None:
        """引用区间与正文始终由同一对原文下标生成，末尾只有重叠行时不再输出。"""
        first, last = _trim_range(lines, start, end)
        if first > last or (blocks and last + 1 <= blocks[-1].end_line):
            return
        text = "\n".join(lines[first:last + 1])
        blocks.append(CodeBlock(start_line=first + 1, end_line=last + 1, symbol=_detect_symbol(text), text=text))

    for index, line in enumerate(lines):
        if buffer_len >= FALLBACK_TARGET * 0.6 and _SYMBOL_RE.match(line):
            flush(index - 1)
            start, buffer_len = index, 0
        buffer_len += len(line) + 1
        if buffer_len >= FALLBACK_TARGET:
            flush(index)
            # 只保留不超过目标长度的完整尾行，长单行不会在后续各块中反复出现。
            old_start = start
            start, buffer_len = index + 1, 0
            while start > old_start + 1 and buffer_len < FALLBACK_OVERLAP:
                size = len(lines[start - 1]) + 1
                if buffer_len + size >= FALLBACK_TARGET:
                    break
                buffer_len += size
                start -= 1

    flush(len(lines) - 1)
    return blocks


def _detect_symbol(text: str) -> str | None:
    """从片段里猜一个函数/类名，仅用于行级回退时给分块打标签。"""
    for line in text.splitlines():
        match = _SYMBOL_RE.match(line)
        if match:
            return match.group(1)
    return None
