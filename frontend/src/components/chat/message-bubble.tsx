"use client";

/**
 * 对话消息气泡。
 *
 * 区分用户与助手排版；助手回复走 Markdown 渲染并保留 [n] 可点击引用角标；
 * 底部提供复制回答、重新生成操作与引用清单。
 */

import { useState } from "react";

import { MarkdownAnswer } from "@/components/chat/markdown-answer";
import { TypingDots } from "@/components/ui/feedback";
import { IconCopy, IconRefresh } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import type { Citation, ChatMessage } from "@/lib/types";

export function MessageBubble({
  message,
  onCitation,
  onRegenerate,
  showMeta = true,
}: {
  message: ChatMessage;
  onCitation: (citation: Citation) => void;
  onRegenerate?: () => void;
  showMeta?: boolean;
}) {
  const isUser = message.role === "user";
  const [copied, setCopied] = useState(false);

  async function copyAnswer() {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <article className={cn("flex flex-col gap-1.5", isUser ? "items-end" : "items-start")}>
      <div className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-ink3">
        <span className="font-medium text-ink2">{isUser ? "你" : "MyRAG"}</span>
        {showMeta && !isUser && message.answer_mode ? (
          <span>{message.answer_mode === "strict_quote" ? "严格逐字" : "归纳引用"}</span>
        ) : null}
        {showMeta && !isUser && message.chat_model ? (
          <span className="meta-mono truncate">{message.chat_model}</span>
        ) : null}
        {showMeta && message.followUp && message.citations.length > 0 ? (
          <span className="truncate text-ink3">接续提问 · {message.citations[0].project}</span>
        ) : null}
      </div>

      <div
        className={cn(
          "rounded-[14px] px-4 py-3.5",
          isUser
            ? "chat-user-text max-w-[82%] bg-surface2 leading-relaxed text-ink"
            : "glass-surface w-full border border-line bg-surface text-ink",
          message.error && "border-danger/35",
        )}
      >
        {message.content ? (
          isUser ? (
            <div className="chat-user-text whitespace-pre-wrap break-words">{message.content}</div>
          ) : (
            <MarkdownAnswer content={message.content} citations={message.citations} onCitation={onCitation} />
          )
        ) : null}

        {!message.content && message.pending ? (
          <div className="flex items-center gap-2 text-[12.5px] text-ink3">
            <TypingDots />
            <span>{message.status || "正在检索资料…"}</span>
          </div>
        ) : null}

        {message.pending && message.content ? (
          <div className="mt-2 flex items-center gap-2">
            <TypingDots />
            <span className="text-[11.5px] text-ink3">{message.status || "生成中"}</span>
          </div>
        ) : null}

        {message.error ? (
          <p className="mt-2 text-[12px] leading-relaxed text-danger">{message.error}</p>
        ) : null}
      </div>

      {message.citations.length > 0 ? (
        <div className="flex w-full flex-wrap items-center gap-1.5">
          {message.citations.map((citation) => (
            <button
              key={citation.chunk_id}
              type="button"
              onClick={() => onCitation(citation)}
              title={citation.snippet}
              className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-[3px] text-left transition-all duration-150 hover:-translate-y-px hover:border-line2 hover:bg-surface2"
            >
              <span className="meta-mono text-accent">[{citation.index}]</span>
              <span className="max-w-[240px] truncate text-[11.5px] text-ink2">{citation.path}</span>
              {citation.page_start || citation.page_num ? (
                <span className="meta-mono shrink-0">
                  {citation.page_start && citation.page_end && citation.page_end !== citation.page_start
                    ? `P${citation.page_start}-${citation.page_end}`
                    : `P${citation.page_start ?? citation.page_num}`}
                </span>
              ) : citation.line_range ? (
                <span className="meta-mono shrink-0">{citation.line_range}</span>
              ) : citation.section_path ? (
                <span className="max-w-[160px] truncate text-[11px] text-ink3">{citation.section_path}</span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}

      {!isUser && !message.pending && message.content ? (
        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-ink3">
          <button
            type="button"
            onClick={() => void copyAnswer()}
            className="inline-flex items-center gap-1 rounded-[7px] px-1.5 py-1 transition-colors duration-150 hover:bg-surface2 hover:text-ink"
          >
            <IconCopy size={13} />
            {copied ? "已复制" : "复制回答"}
          </button>
          {onRegenerate ? (
            <button
              type="button"
              onClick={onRegenerate}
              className="inline-flex items-center gap-1 rounded-[7px] px-1.5 py-1 transition-colors duration-150 hover:bg-surface2 hover:text-ink"
            >
              <IconRefresh size={13} />
              重新生成
            </button>
          ) : null}
          {showMeta && message.latency_ms != null ? (
            <span className="meta-mono tnum ml-1">
              {message.citations.length} 条引用 · {(message.latency_ms / 1000).toFixed(2)}s
            </span>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
