"""文件分类与忽略规则。

集中管理「什么该入库、算什么类型」的判断，扫描器与本地上传共用同一套规则，
避免两条入口给出不一致的 doc_type。

扩展方式：新增语言只需在 LANG_BY_EXT 加一行；新增忽略目录只需改 IGNORE_DIRS。
"""

from __future__ import annotations

import re
from pathlib import Path

from app.core.config import settings

# 入库时直接跳过的目录：依赖、构建产物、版本库、虚拟环境
IGNORE_DIRS: frozenset[str] = frozenset(
    {
        "node_modules",
        "dist",
        "build",
        "out",
        "target",
        "__pycache__",
        ".git",
        ".svn",
        ".idea",
        ".vscode",
        "venv",
        ".venv",
        "env",
        ".next",
        ".cache",
        "coverage",
        ".pytest_cache",
    }
)

# 直接跳过的扩展名：可执行文件与常见素材，入库只会污染检索
IGNORE_EXTS: frozenset[str] = frozenset(
    {
        ".exe", ".dll", ".so", ".dylib", ".bin", ".o", ".obj", ".lib", ".class", ".pyc",
        ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".ico", ".svg", ".webp",
        ".mp3", ".mp4", ".avi", ".mov", ".mkv", ".wav",
        ".ttf", ".otf", ".woff", ".woff2",
        ".zip",  # 压缩包本身不入库，其内部文件解压后逐个入库
        ".iso", ".dmg",
    }
)

# 纯数据类文件：超过该体积就跳过，避免几百万行日志撑爆向量库
DATA_EXTS: frozenset[str] = frozenset({".csv", ".json", ".log"})
DATA_SIZE_LIMIT = 2 * 1024 * 1024  # 2MB

# 语言判定表，键为小写扩展名
LANG_BY_EXT: dict[str, str] = {
    ".py": "python",
    ".pyw": "python",
    ".c": "c",
    ".h": "c",
    ".cpp": "cpp",
    ".cc": "cpp",
    ".cxx": "cpp",
    ".hpp": "cpp",
    ".java": "java",
    ".js": "javascript",
    ".jsx": "javascript",
    ".mjs": "javascript",
    ".ts": "typescript",
    ".tsx": "typescript",
    ".kt": "kotlin",
    ".vue": "vue",
    ".wxml": "xml",
    ".wxss": "css",
    ".wxs": "javascript",
    ".xml": "xml",
    ".json": "json",
    ".css": "css",
    ".scss": "scss",
    ".gradle": "groovy",
    ".go": "go",
    ".rs": "rust",
    ".cs": "csharp",
    ".php": "php",
    ".rb": "ruby",
    ".sql": "sql",
    ".sh": "shell",
    ".ps1": "powershell",
}

# 文档类型判定表
CODE_EXTS = set(LANG_BY_EXT)
REPORT_EXTS = frozenset({".pdf", ".doc", ".docx", ".md", ".markdown", ".tex", ".txt", ".rtf", ".html", ".htm"})
IMAGE_EXTS = frozenset({".png", ".jpg", ".jpeg", ".tif", ".tiff", ".webp"})
PPT_EXTS = frozenset({".ppt", ".pptx", ".key"})

# 文件名或路径里出现这些词，判为规范/说明类文档
RULE_HINT_RE = re.compile(
    r"规则|题目|评分|说明|规范|手册|指南|协议|标准|需求|"
    r"rule|problem|statement|spec|manual|policy|guide|guideline",
    re.IGNORECASE,
)

# 挂载目录可选的可读文档筛选。普通本地来源和本地上传沿用各自的扫描规则。
_DOCUMENTS = {".pdf", ".docx", ".pptx", ".md", ".markdown", ".tex", ".txt", ".html", ".htm"}
_EXCLUDED_PATH = re.compile(
    r"报名|考评|签到|通讯录|身份证|花名册|个人信息|成绩表|名单|账号密码|帐号密码|密钥|"
    r"(?:^|/)(?:debug|release|generated|vendor|unpackage|\.gradle|\.mvn|\.history|static/libs?)/|"
    r"(?:^|/)(?:package-lock|project\.private\.config|google-services|output-metadata|appsettings[^/]*)\.json$|"
    r"(?:^|/)(?:credentials?|secrets?|passwords?|keystore|local\.properties|~\$)[^/]*$|"
    r"\.min\.(?:js|css)$|(?:^|/)R\.java$|(?:^|/)BuildConfig\.java$|(?<!\d)1[3-9]\d{9}(?!\d)", re.I,
)


def knowledge_candidate(relative: str, size: int) -> bool:
    """仅收录可提取正文的文档和工程源文件，排除数据库转储和打包产物。"""
    ext = Path(relative).suffix.lower()
    if not size or _EXCLUDED_PATH.search(relative):
        return False
    if ext in {".pdf", ".docx", ".pptx"}:
        return True
    if ext in _DOCUMENTS:
        return size <= 8 * 1024 * 1024
    return ext in CODE_EXTS and ext != ".sql" and size <= 512 * 1024


_PRIVATE_VALUE = re.compile(
    r"(?<!\d)(?:1[3-9]\d{9}|\d{17}[\dX])(?!\d)|[\w.+-]{1,64}@[a-z0-9.-]{1,255}\.[a-z]{2,}|"
    r"\b(?:sk-|AKIA|LTAI|eyJ)[a-z0-9_.-]{16,}|\bBearer\s+[\w.+/=-]{12,}|"
    r"(?:password|passwd|api[_-]?key|access[_-]?key|secret|token|密码|口令)[\"']?[ \t]*[:=：][ \t]*"
    r"(?:\"[^\"\n]+\"|'[^'\n]+'|[^\s,;<>]+)|data:[\w.+/-]+;base64,[a-z0-9+/=]+", re.I,
)


def redact_knowledge(text: str) -> str:
    """先遮蔽常见个人标识和配置值，保留换行以便按原文行号核对。"""
    return _PRIVATE_VALUE.sub("[已遮蔽]", text)


def is_ignored_dir(name: str) -> bool:
    """目录是否属于必须跳过的黑名单。"""
    return name.lower() in IGNORE_DIRS


def should_skip_file(path: Path, size: int) -> bool:
    """文件是否应当整体跳过（不看内容）。"""
    ext = path.suffix.lower()
    if ext in IMAGE_EXTS:
        return not settings.ocr_enabled
    if ext in IGNORE_EXTS:
        return True
    if ext in DATA_EXTS and size > DATA_SIZE_LIMIT:
        return True
    return False


def detect_language(file_name: str) -> str | None:
    """按扩展名推断源码语言；非源码返回 None。"""
    return LANG_BY_EXT.get(Path(file_name).suffix.lower())


def detect_doc_type(file_name: str, relative_path: str = "") -> str:
    """判定 doc_type：code / report / rule / ppt / other。

    优先级：源码 > 规范/说明 > 演示文稿 > 文档/报告 > 其他。
    """
    ext = Path(file_name).suffix.lower()
    if ext in CODE_EXTS:
        return "code"
    if ext in PPT_EXTS:
        return "ppt"
    if ext in REPORT_EXTS or ext in IMAGE_EXTS:
        haystack = f"{relative_path}/{file_name}"
        if RULE_HINT_RE.search(haystack):
            return "rule"
        return "report"
    return "other"


def decode_text(raw: bytes) -> str:
    """把字节解码成文本，依次尝试 UTF-8 / GB18030，全部失败则忽略错误解码。

    老电脑拷出来的文件大量是 GBK 编码，这个顺序能覆盖绝大多数情况。
    """
    for enc in ("utf-8", "gb18030"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="ignore")


def fix_zip_name(name: str) -> str:
    """修正 ZIP 内文件名乱码。

    Windows 压缩工具默认用 CP936 写文件名且不设 UTF-8 标志位，
    Python 按 CP437 解码后得到一串乱码，这里还原回中文。
    """
    try:
        return name.encode("cp437").decode("gbk")
    except (UnicodeEncodeError, UnicodeDecodeError):
        return name
