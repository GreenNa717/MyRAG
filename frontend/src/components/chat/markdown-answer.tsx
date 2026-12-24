"use client";

/**
 * 轻量 Markdown 渲染器（无第三方依赖）。
 *
 * 支持标题、加粗、有序/无序列表、表格、行内代码、带高亮代码块与引用，
 * 并把回答里的 [n] 角标保留为可点击引用按钮。
 */

import { Fragment, type ReactNode } from "react";

import type { Citation } from "@/lib/types";

function CitationChip({
  index,
  citation,
  onCitation,
}: {
  index: number;
  citation: Citation;
  onCitation: (citation: Citation) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onCitation(citation)}
      title={`${citation.project} · ${citation.path}`}
      aria-label={`查看引用 ${index} 的原文`}
      className="citation-chip"
    >
      {index}
    </button>
  );
}

/** 行内解析：代码、加粗与引用角标。 */
export function renderInline(
  text: string,
  citations: Citation[],
  onCitation: (citation: Citation) => void,
  keyPrefix = "i",
): ReactNode[] {
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\[[1-9]\d{0,3}\])/g;
  const result: ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > last) result.push(<Fragment key={`${keyPrefix}-t-${index}`}>{text.slice(last, match.index)}</Fragment>);
    const token = match[0];
    if (token.startsWith("`")) {
      result.push(<code key={`${keyPrefix}-c-${index}`}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith("**")) {
      result.push(
        <strong key={`${keyPrefix}-b-${index}`}>
          {renderInline(token.slice(2, -2), citations, onCitation, `${keyPrefix}-${index}-`)}
        </strong>,
      );
    } else {
      const number = Number(token.slice(1, -1));
      const citation = citations.find((item) => item.index === number);
      result.push(
        citation ? (
          <CitationChip key={`${keyPrefix}-r-${index}`} index={number} citation={citation} onCitation={onCitation} />
        ) : (
          <Fragment key={`${keyPrefix}-n-${index}`}>{token}</Fragment>
        ),
      );
    }
    last = match.index + token.length;
    index += 1;
  }
  if (last < text.length) result.push(<Fragment key={`${keyPrefix}-e`}>{text.slice(last)}</Fragment>);
  return result;
}

const CODE_TOKEN =
  /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:def|class|return|import|from|if|else|elif|for|while|in|and|or|not|try|except|finally|with|as|async|await|pass|raise|lambda|const|let|var|function|export|default|new|true|false|null|None|SELECT|FROM|WHERE|CREATE|TABLE|INDEX|JOIN|ON|INSERT|UPDATE|DELETE|ALTER|DROP|OR|AND|NOT|LIMIT|OFFSET)\b|\b\d+(?:\.\d+)?\b)/g;

/** 轻量代码高亮：注释、字符串、关键字与数字分别使用主题色。 */
function highlightCode(code: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = CODE_TOKEN.exec(code)) !== null) {
    if (match.index > last) nodes.push(<Fragment key={`p-${index}`}>{code.slice(last, match.index)}</Fragment>);
    const token = match[0];
    let color = "var(--accent)";
    if (token.startsWith("//") || token.startsWith("#") || token.startsWith("/*")) color = "var(--ink-3)";
    else if (token.startsWith('"') || token.startsWith("'") || token.startsWith("`")) color = "var(--ok)";
    else if (/^\d/.test(token)) color = "var(--warn)";
    else color = "var(--violet)";
    nodes.push(
      <span key={`k-${index}`} style={{ color }}>
        {token}
      </span>,
    );
    last = match.index + token.length;
    index += 1;
  }
  if (last < code.length) nodes.push(<Fragment key="end">{code.slice(last)}</Fragment>);
  return nodes;
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

export function MarkdownAnswer({
  content,
  citations,
  onCitation,
}: {
  content: string;
  citations: Citation[];
  onCitation: (citation: Citation) => void;
}) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 代码块
    if (line.trim().startsWith("```")) {
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        code.push(lines[i]);
        i += 1;
      }
      i += 1; // 跳过结束围栏
      blocks.push(
        <pre key={`code-${key++}`}>
          <code>{highlightCode(code.join("\n"))}</code>
        </pre>,
      );
      continue;
    }

    // 空行
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 标题
    const heading = /^(#{1,4})\s+(.*)$/.exec(line.trim());
    if (heading) {
      const level = heading[1].length;
      const contentNode = renderInline(heading[2], citations, onCitation, `h-${key}`);
      if (level === 1) blocks.push(<h1 key={`h-${key++}`}>{contentNode}</h1>);
      else if (level === 2) blocks.push(<h2 key={`h-${key++}`}>{contentNode}</h2>);
      else if (level === 3) blocks.push(<h3 key={`h-${key++}`}>{contentNode}</h3>);
      else blocks.push(<h4 key={`h-${key++}`}>{contentNode}</h4>);
      i += 1;
      continue;
    }

    // 分隔线
    if (/^---+$/.test(line.trim())) {
      blocks.push(<hr key={`hr-${key++}`} />);
      i += 1;
      continue;
    }

    // 表格
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const header = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push(
        <div key={`table-${key++}`} className="overflow-x-auto">
          <table>
            <thead>
              <tr>
                {header.map((cell, cellIndex) => (
                  <th key={cellIndex}>{renderInline(cell, citations, onCitation, `th-${key}-${cellIndex}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {header.map((_, cellIndex) => (
                    <td key={cellIndex}>
                      {renderInline(row[cellIndex] ?? "", citations, onCitation, `td-${key}-${rowIndex}-${cellIndex}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // 无序 / 有序列表
    const unordered = /^\s*[-*+]\s+(.*)$/;
    const ordered = /^\s*(\d+)[.)]\s+(.*)$/;
    if (unordered.test(line) || ordered.test(line)) {
      const isOrdered = ordered.test(line);
      const items: ReactNode[] = [];
      while (i < lines.length) {
        const current = lines[i];
        const match = isOrdered ? ordered.exec(current) : unordered.exec(current);
        if (!match) break;
        const text = isOrdered ? match[2] : match[1];
        items.push(
          <li key={items.length}>{renderInline(text, citations, onCitation, `li-${key}-${items.length}`)}</li>,
        );
        i += 1;
      }
      blocks.push(isOrdered ? <ol key={`ol-${key++}`}>{items}</ol> : <ul key={`ul-${key++}`}>{items}</ul>);
      continue;
    }

    // 引用块
    if (line.trim().startsWith(">")) {
      const quote: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quote.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push(
        <blockquote key={`quote-${key++}`}>
          {renderInline(quote.join(" "), citations, onCitation, `q-${key}`)}
        </blockquote>,
      );
      continue;
    }

    // 普通段落：合并到下一个空行/特殊块之前
    const paragraph: string[] = [line.trim()];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4})\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith("```") &&
      !lines[i].trim().startsWith(">") &&
      !unordered.test(lines[i]) &&
      !ordered.test(lines[i]) &&
      !/^---+$/.test(lines[i].trim()) &&
      !(lines[i].includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1]))
    ) {
      paragraph.push(lines[i].trim());
      i += 1;
    }
    blocks.push(
      <p key={`p-${key++}`}>{renderInline(paragraph.join(" "), citations, onCitation, `p-${key}`)}</p>,
    );
  }

  return <div className="md-body break-words">{blocks}</div>;
}
