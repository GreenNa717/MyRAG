"use client";

/**
 * 源码查看器。
 *
 * 用 prism-react-renderer 做语法高亮，配色全部取自 CSS 变量，
 * 因此浅色 / 深色两套主题无需切换主题对象，颜色会自动跟随。
 *
 * 行号从 chunk 的 start_line 开始编号，点击引用后看到的是文件里真实的行号，
 * 而不是片段内部的相对行号。
 */

import { Highlight, type PrismTheme } from "prism-react-renderer";

import { cn } from "@/lib/cn";

/** 把后端语言名映射成 Prism 语法名；未收录的语言退化为纯文本。 */
const PRISM_LANGUAGE: Record<string, string> = {
  python: "python",
  javascript: "javascript",
  typescript: "typescript",
  tsx: "tsx",
  jsx: "jsx",
  cpp: "cpp",
  c: "c",
  go: "go",
  rust: "rust",
  java: "java",
  sql: "sql",
  bash: "bash",
  shell: "bash",
  powershell: "bash",
  markdown: "markdown",
  json: "json",
  yaml: "yaml",
};

/**
 * 高亮主题：只用 token 变量，不写死色值。
 * plain.background 设为透明，由外层容器控制背景，避免出现双层底色。
 */
const TOKEN_THEME: PrismTheme = {
  plain: { color: "var(--ink)", backgroundColor: "transparent" },
  styles: [
    { types: ["comment", "prolog", "doctype", "cdata"], style: { color: "var(--ink-3)", fontStyle: "italic" } },
    { types: ["string", "char", "attr-value", "inserted"], style: { color: "var(--ok)" } },
    { types: ["keyword", "operator", "atrule"], style: { color: "var(--accent)" } },
    { types: ["function", "class-name", "method"], style: { color: "var(--info)" } },
    { types: ["number", "boolean", "constant", "symbol"], style: { color: "var(--warn)" } },
    { types: ["builtin", "variable", "property"], style: { color: "var(--violet)" } },
    { types: ["tag", "selector", "deleted"], style: { color: "var(--danger)" } },
    { types: ["punctuation"], style: { color: "var(--ink-2)" } },
  ],
};

export function CodeBlock({
  code,
  language,
  startLine = 1,
  highlightIndex,
  maxHeightClass = "max-h-[52vh]",
  className,
}: {
  code: string;
  /** 后端 files.language 字段，可为空。 */
  language?: string | null;
  /** 片段第一行在原始文件里的行号。 */
  startLine?: number | null;
  /** 相对当前分块的零起点行号。 */
  highlightIndex?: number;
  /** 代码区域最大高度，默认适配弹窗内片段预览。 */
  maxHeightClass?: string;
  className?: string;
}) {
  const prismLanguage = language ? (PRISM_LANGUAGE[language] ?? "text") : "text";

  return (
    <Highlight theme={TOKEN_THEME} code={code} language={prismLanguage}>
      {({ tokens, getLineProps, getTokenProps }) => (
        <pre
          className={cn(
            "overflow-auto rounded-[10px] border border-line bg-surface2 px-0 py-3 font-mono text-[12px] leading-[1.8]",
            maxHeightClass,
            className,
          )}
        >
          <code>
            {tokens.map((line, lineIndex) => {
              const lineProps = getLineProps({ line });
              return (
                <div
                  key={lineIndex}
                  {...lineProps}
                  data-evidence={lineIndex === highlightIndex ? "" : undefined}
                  className={cn(
                    "flex gap-3 px-4",
                    lineProps.className,
                    lineIndex === highlightIndex && "bg-accent-soft ring-1 ring-inset ring-accent/30",
                  )}
                >
                  <span className="w-[42px] shrink-0 select-none text-right text-ink3">
                    {(startLine ?? 1) + lineIndex}
                  </span>
                  <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                    {line.map((token, tokenIndex) => (
                      <span key={tokenIndex} {...getTokenProps({ token })} />
                    ))}
                  </span>
                </div>
              );
            })}
          </code>
        </pre>
      )}
    </Highlight>
  );
}
