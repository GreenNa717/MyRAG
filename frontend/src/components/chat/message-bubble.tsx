"use client";

/**
 * 对话消息气泡。
 *
 * 负责三件事：
 *   1. 区分用户与助手的排版；
 *   2. 把回答里的 [1][2] 角标渲染成可点击的小按钮；
 *   3. 在回答下方列出引用条，点击后由上层拉取原文。
 */

import { cn } from "@/lib/cn";
import type { Citation, ChatMessage } from "@/lib/types";

import { TypingDots } from "@/components/ui/feedback";

/** 把纯文本回答切成「文字 + 角标按钮」片段。 */
function renderAnswer(
  content: string,
  citations: Citation[],
  onCitation: (citation: Citation) => void,
) {
  // 只解析每条结论末尾的角标，保留源码中的数组下标和原文自带的编号。
  const segments = content.split(/(\[[1-9]\d{0,3}\])(?=(?:\[[1-9]\d{0,3}\])*[。.!！]?[ \t]*$)/gm);
  return segments.map((segment, index) => {
    const match = /^\[(\d+)\]$/.exec(segment);
    if (!match) return <span key={index}>{segment}</span>;

    const citationIndex = Number(match[1]);
    const citation = citations.find((item) => item.index === citationIndex);
    if (!citation) return <span key={index}>{segment}</span>;

    return (
      <button
        key={index}
        type="button"
        onClick={() => onCitation(citation)}
        title={`${citation.project} · ${citation.path}`}
        aria-label={`查看引用 ${citationIndex} 的原文`}
        className="mx-0.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[5px] border border-accent/35 bg-accent-soft px-1 align-super font-mono text-[10px] leading-none text-accent transition-colors duration-150 hover:bg-accent hover:text-white"
      >
        {citationIndex}
      </button>
    );
  });
}

export function MessageBubble({
  message,
  onCitation,
}: {
  message: ChatMessage;
  onCitation: (citation: Citation) => void;
}) {
  const isUser = message.role === "user";

  return (
    <article className={cn("flex flex-col gap-2", isUser ? "items-end" : "items-start")}>
      <div className="label-mono max-w-full truncate">
        {isUser ? "YOU · 提问" : "MyRAG · 回答"}
        {!isUser && message.answer_mode ? (
          <span className="ml-2 text-ink3">
            {message.answer_mode === "strict_quote" ? "严格逐字" : "归纳引用"}
          </span>
        ) : null}
        {message.followUp && message.citations.length > 0 ? (
          <span className="ml-3 text-ink2">接续提问 · {message.citations[0].project}</span>
        ) : null}
      </div>

      <div
        className={cn(
          "rounded-[14px] px-5 py-4 text-[13.5px] leading-[1.85]",
          isUser
            ? "max-w-[82%] bg-surface2 text-ink"
            : "w-full border border-line bg-surface text-ink",
          message.error && "border-danger/35",
        )}
      >
        {message.content ? (
          <div className="whitespace-pre-wrap break-words">
            {renderAnswer(message.content, message.citations, onCitation)}
          </div>
        ) : null}

        {/* 还没有任何正文时显示状态：先检索、再生成 */}
        {!message.content && message.pending ? (
          <div className="flex items-center gap-2 text-[12.5px] text-ink3">
            <TypingDots />
            <span>{message.status || "正在检索资料…"}</span>
          </div>
        ) : null}

        {message.pending && message.content ? (
          <div className="mt-2 flex items-center gap-2">
            <TypingDots />
            <span className="font-mono text-[10.5px] text-ink3">{message.status || "生成中"}</span>
          </div>
        ) : null}

        {message.error ? (
          <p className="mt-2 text-[12px] leading-relaxed text-danger">{message.error}</p>
        ) : null}
      </div>

      {/* 引用条：角标之外再给一份可读清单，便于直接打开原文 */}
      {message.citations.length > 0 ? (
        <div className="flex w-full flex-wrap items-center gap-1.5">
          {message.citations.map((citation) => (
            <button
              key={citation.chunk_id}
              type="button"
              onClick={() => onCitation(citation)}
              title={citation.snippet}
              className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-[3px] text-left transition-colors duration-150 hover:border-line2 hover:bg-surface2"
            >
              <span className="font-mono text-[10px] text-accent">[{citation.index}]</span>
              <span className="truncate text-[11.5px] text-ink2">{citation.path}</span>
              {citation.page_start || citation.page_num ? (
                <span className="shrink-0 font-mono text-[10px] text-ink3">
                  {citation.page_start && citation.page_end && citation.page_end !== citation.page_start
                    ? `P${citation.page_start}-${citation.page_end}`
                    : `P${citation.page_start ?? citation.page_num}`}
                </span>
              ) : citation.line_range ? (
                <span className="shrink-0 font-mono text-[10px] text-ink3">{citation.line_range}</span>
              ) : citation.section_path ? (
                <span className="max-w-[42%] truncate text-[10.5px] text-ink3">{citation.section_path}</span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}

      {message.latency_ms != null ? (
        <div className="label-mono">
          {message.citations.length} 条引用 · {(message.latency_ms / 1000).toFixed(2)}s
        </div>
      ) : null}
    </article>
  );
}
