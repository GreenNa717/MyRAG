"use client";

/**
 * AI 对话页（登录后的默认落地页）。
 *
 * 结构：顶部模式切换 → 中部消息流 → 底部固定输入框。
 * 交互要点：
 *   * 走 SSE 逐条接收已核对的结论，检索阶段先显示状态文案；
 *   * 回答里的 [n] 角标与下方引用条都可点击，弹出原文片段；
 *   * 支持停止生成、新对话、载入历史会话。
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { CitationPreview } from "@/components/chat/citation-preview";
import { HistoryModal } from "@/components/chat/history-modal";
import { MessageBubble } from "@/components/chat/message-bubble";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/card";
import { Alert, Spinner } from "@/components/ui/feedback";
import { Select, Textarea } from "@/components/ui/form";
import { IconHistory, IconPlus, IconSend, IconStop } from "@/components/ui/icons";
import { fetchSystemStatus, listChatMessages, listSources, streamChat } from "@/lib/api";
import { cn } from "@/lib/cn";
import type { AnswerMode } from "@/lib/api";
import type { ChatMessage, ChatSessionSummary, Citation, DataSource } from "@/lib/types";

/** 空状态展示的示例问题，点一下即可填入输入框。 */
const EXAMPLES: string[] = [
  "图像识别方案用了哪些算法？",
  "智慧调度平台单次取最小值的复杂度是多少？",
  "build_path 在目标不可达时返回什么？",
  "小目标召回率提升了多少个百分点？",
];

/** 问答风格选项：默认归纳引用，可切换为严格逐字。 */
const ANSWER_MODES: Array<{ value: AnswerMode; label: string; title: string }> = [
  { value: "grounded", label: "归纳引用", title: "基于召回资料做总结、归纳与对比，每条结论附引用角标" },
  { value: "strict_quote", label: "严格逐字", title: "只允许逐字摘录原文，禁止改写与归纳" },
];

/** 生成消息 id；优先用浏览器原生 UUID，老环境退回时间戳。 */
function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `msg-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export default function ChatPage() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Citation | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  // 数据源过滤：只检索某个数据源下的资料，空串表示全部可见数据源
  const [sources, setSources] = useState<DataSource[]>([]);
  const [sourceFilter, setSourceFilter] = useState("");
  // 问答风格：默认归纳引用（grounded），可按次切换严格逐字（strict_quote）
  const [answerMode, setAnswerMode] = useState<AnswerMode>("grounded");
  // 从本次可见来源读取管理员配置的提问，避免把私有项目名写进浏览器静态资源。
  const exampleGroups = sources
    .filter((source) => source.enabled && (!sourceFilter || source.id === sourceFilter))
    .map((source) => source.config.example_questions)
    .filter(Array.isArray)
    .map((items) => items.filter((item): item is string => typeof item === "string" && !!item.trim()));
  const examples = Array.from(new Set([0, 1, 2, 3].flatMap((index) =>
    exampleGroups.flatMap((items) => items[index] ? [items[index]] : []),
  ))).slice(0, 4);
  const questions = examples.length || sourceFilter ? examples : EXAMPLES;

  useEffect(() => {
    listSources()
      .then(setSources)
      .catch(() => setSources([]));
    // 尊重后端全局默认问答风格（默认 grounded），旧版后端缺省时保持 grounded
    fetchSystemStatus()
      .then((status) => {
        const preferred = status.ingest?.default_answer_mode;
        if (preferred === "grounded" || preferred === "strict_quote") setAnswerMode(preferred);
      })
      .catch(() => undefined);
  }, []);

  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const historyRequest = useRef(0);

  useEffect(() => () => {
    historyRequest.current += 1;
    abortRef.current?.abort();
  }, []);

  /** 按 id 局部更新某条消息，避免整个列表重建。 */
  const patchMessage = useCallback((id: string, patch: Partial<ChatMessage>) => {
    setMessages((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, []);

  /** 追加流式文本。 */
  const appendDelta = useCallback((id: string, text: string) => {
    setMessages((prev) =>
      prev.map((item) => (item.id === id ? { ...item, content: item.content + text } : item)),
    );
  }, []);

  /** 新内容到达时滚动到底部。 */
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    container.scrollTop = container.scrollHeight;
  }, [messages, streaming]);

  /** 输入框高度随内容增长，最多 160px。 */
  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 160)}px`;
  }, [input]);

  /** 发送问题。空内容或正在生成时直接忽略。 */
  const send = useCallback(
    async (raw: string) => {
      const query = raw.trim();
      if (!query || streaming || historyLoading || abortRef.current) return;

      setLoadError(null);
      setInput("");

      const assistantId = newId();
      const userMessage: ChatMessage = {
        id: newId(),
        role: "user",
        content: query,
        citations: [],
      };
      const assistantMessage: ChatMessage = {
        id: assistantId,
        role: "assistant",
        content: "",
        citations: [],
        pending: true,
        status: "正在检索资料…",
        answer_mode: answerMode,
      };

      setMessages((prev) => [...prev, userMessage, assistantMessage]);
      setStreaming(true);
      setStatusText("正在检索资料…");

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        await streamChat(
          {
            query,
            session_id: sessionId,
            mode: "qa",
            filters: sourceFilter ? { source_ids: [sourceFilter] } : undefined,
            answer_mode: answerMode,
          },
          {
            onSession: (sid) => {
              if (!controller.signal.aborted) setSessionId(sid);
            },
            onStatus: (payload) => {
              if (controller.signal.aborted) return;
              setStatusText(payload.message);
              patchMessage(assistantId, { status: payload.message });
            },
            onCitations: (citations) => patchMessage(assistantId, { citations }),
            onDelta: (text) => appendDelta(assistantId, text),
            onDone: (payload) =>
              patchMessage(assistantId, {
                pending: false,
                status: undefined,
                latency_ms: payload.latency_ms,
                answer_mode: payload.answer_mode ?? answerMode,
                followUp: Boolean(payload.rewritten_query && payload.rewritten_query !== query),
              }),
            onError: (message) =>
              patchMessage(assistantId, { pending: false, status: undefined, error: message }),
          },
          controller.signal,
        );
      } catch (err) {
        if (abortRef.current !== controller) return;
        if (err instanceof DOMException && err.name === "AbortError") {
          // 用户主动停止：保留已经生成的内容，仅收尾
          setMessages((prev) =>
            prev.map((item) =>
              item.id === assistantId
                ? {
                    ...item,
                    pending: false,
                    status: undefined,
                    error: item.content ? "已停止生成，以上为部分回答" : "已停止生成",
                  }
                : item,
            ),
          );
        } else {
          const message = err instanceof Error ? err.message : "问答失败，请稍后再试";
          patchMessage(assistantId, { pending: false, status: undefined, error: message });
          setLoadError(message);
        }
      } finally {
        if (abortRef.current === controller) {
          setStreaming(false);
          setStatusText("");
          abortRef.current = null;
        }
      }
    },
    [answerMode, appendDelta, historyLoading, patchMessage, sessionId, sourceFilter, streaming],
  );

  /** 点击示例问题：填入输入框并聚焦，不直接发送。 */
  function useExample(example: string) {
    setInput(example);
    textareaRef.current?.focus();
  }

  /** 开始新对话：中止当前流并清空上下文。 */
  function startNewChat() {
    historyRequest.current += 1;
    setHistoryLoading(false);
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
    setStatusText("");
    setPreview(null);
    setMessages([]);
    setSessionId(null);
    setLoadError(null);
    setInput("");
  }

  /** 载入某条历史会话。 */
  async function loadSession(session: ChatSessionSummary) {
    const request = ++historyRequest.current;
    setHistoryOpen(false);
    setHistoryLoading(true);
    setLoadError(null);
    try {
      const stored = await listChatMessages(session.id);
      if (request !== historyRequest.current) return;
      setMessages(
        stored.map((item, index) => ({
          id: item.id,
          role: item.role,
          content: item.content,
          citations: item.citations ?? [],
          answer_mode: item.answer_mode ?? undefined,
          followUp: Boolean(item.rewritten_query && item.rewritten_query !== stored[index - 1]?.content),
        })),
      );
      setSessionId(session.id);
    } catch (err) {
      if (request === historyRequest.current) {
        setLoadError(err instanceof Error ? err.message : "会话载入失败");
      }
    } finally {
      if (request === historyRequest.current) setHistoryLoading(false);
    }
  }

  /** 表单提交：发送输入框内容。 */
  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void send(input);
  }

  /** 回车发送、Shift+回车换行；输入法组词阶段的回车不拦截。 */
  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send(input);
    }
  }

  const empty = messages.length === 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 顶部：模式切换与快捷操作 */}
      <header className="shrink-0 border-b border-line bg-bg/80 backdrop-blur">
        <div className="mx-auto flex w-full max-w-[860px] flex-wrap items-center justify-between gap-3 px-5 py-3">
          <div className="min-w-0">
            <h1 className="font-serif text-[17px] font-semibold text-ink">问知识库</h1>
            <div className="label-mono mt-0.5">RAG · 只依据知识库资料作答</div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* 问答风格切换：默认归纳引用，可切严格逐字 */}
            <div
              className="flex items-center rounded-[10px] border border-line bg-surface p-0.5"
              role="group"
              aria-label="问答风格"
            >
              {ANSWER_MODES.map((item) => {
                const active = answerMode === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    title={item.title}
                    aria-pressed={active}
                    disabled={streaming || historyLoading}
                    onClick={() => setAnswerMode(item.value)}
                    className={cn(
                      "rounded-[8px] px-2.5 py-1.5 text-[12px] transition-colors duration-150 disabled:cursor-not-allowed",
                      active ? "bg-ink text-bg" : "text-ink2 hover:text-ink",
                    )}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
            <div className="w-[150px]">
              <Select
                value={sourceFilter}
                onChange={(event) => setSourceFilter(event.target.value)}
                disabled={streaming || historyLoading}
                aria-label="限定数据源"
              >
                <option value="">全部数据源</option>
                {sources.map((source) => (
                  <option key={source.id} value={source.id}>
                    {source.name}
                  </option>
                ))}
              </Select>
            </div>
            <Button variant="outline" size="sm" disabled={streaming || historyLoading} onClick={() => setHistoryOpen(true)}>
              <IconHistory size={15} />
              历史
            </Button>
            <Button variant="ghost" size="sm" onClick={startNewChat}>
              <IconPlus size={15} />
              新对话
            </Button>
          </div>
        </div>
      </header>

      {/* 消息流 */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[860px] flex-col gap-6 px-5 py-8">
          {empty ? (
            <div className="pt-8">
              <div className="text-center">
                <div className="label-mono">ASK THE KNOWLEDGE BASE</div>
                <h2 className="mt-3 font-serif text-[30px] font-semibold leading-tight text-ink">
                  想了解什么？
                </h2>
                <p className="mx-auto mt-3 max-w-[440px] text-[13px] leading-relaxed text-ink2">
                  检索已入库的文档、报告与源码。点击回答中的引用编号，可以核对原文和出处。
                </p>
              </div>

              {questions.length > 0 && <div className="mx-auto mt-9 grid w-full max-w-[700px] grid-cols-1 gap-3 sm:grid-cols-2">
                {questions.map((example) => (
                  <button
                    key={example}
                    type="button"
                    onClick={() => useExample(example)}
                    className="rounded-[12px] border border-line bg-surface px-4 py-3 text-center text-[12.5px] leading-relaxed text-ink2 transition-colors duration-150 hover:border-line2 hover:text-ink"
                  >
                    {example}
                  </button>
                ))}
              </div>}

              <p className={cn("mt-8 text-center text-[11.5px] text-ink3")}>
                可以接着问“引用 [1] 的原文是什么？”，也可以在上方切换数据源与问答风格。
              </p>
            </div>
          ) : (
            messages.map((message) => (
              <MessageBubble key={message.id} message={message} onCitation={setPreview} />
            ))
          )}

          {historyLoading ? (
            <div className="flex items-center justify-center gap-2 py-4">
              <Spinner size={14} />
              <span className="label-mono">正在载入历史会话</span>
            </div>
          ) : null}

          {loadError ? <Alert tone="danger">{loadError}</Alert> : null}
        </div>
      </div>

      {/* 底部固定输入框 */}
      <div className="shrink-0 border-t border-line bg-bg/95 backdrop-blur">
        <div className="mx-auto w-full max-w-[860px] px-5 pb-4 pt-3">
          <form onSubmit={handleSubmit}>
            <div className="flex items-end gap-2 rounded-[14px] border border-line bg-surface p-2 transition-colors duration-150 focus-within:border-line2">
              <Textarea
                ref={textareaRef}
                rows={1}
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="问文档、问报告、问源码…（Enter 发送，Shift+Enter 换行）"
                className="max-h-[160px] min-h-[40px] resize-none border-0 bg-transparent px-3 py-2 text-[13.5px] focus:border-0"
                disabled={streaming || historyLoading}
                maxLength={2000}
              />

              {streaming ? (
                <Button
                  variant="outline"
                  size="md"
                  onClick={() => abortRef.current?.abort()}
                  className="mb-[1px] shrink-0"
                >
                  <IconStop size={14} />
                  停止
                </Button>
              ) : (
                <Button
                  type="submit"
                  size="md"
                  disabled={historyLoading || !input.trim()}
                  className="mb-[1px] shrink-0 px-4"
                  aria-label="发送"
                >
                  <IconSend size={15} />
                  发送
                </Button>
              )}
            </div>
          </form>

          <div className="mt-2 flex items-center justify-between gap-3">
            <span className="label-mono truncate">
              {streaming ? statusText || "正在组织回答…" : "ENTER 发送 · SHIFT+ENTER 换行"}
            </span>
            <span className="label-mono shrink-0">{sessionId ? "会话已保存" : "新会话"}</span>
          </div>
        </div>
      </div>

      <CitationPreview chunkId={preview?.chunk_id ?? null} excerpt={preview?.snippet} onClose={() => setPreview(null)} />
      <HistoryModal open={historyOpen} onClose={() => setHistoryOpen(false)} onPick={loadSession} />
    </div>
  );
}
