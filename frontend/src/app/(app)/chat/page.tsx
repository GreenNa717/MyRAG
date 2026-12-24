"use client";

/**
 * AI 对话工作台。
 *
 * 结构：左侧常驻对话历史（2 级侧栏，移动端退化为抽屉）+ 右侧主对话区。
 * 支持：按次切换对话模型、归纳引用/严格逐字模式、数据源与集合双筛选、
 * 历史搜索/重命名/删除/加载更多、回答 Markdown 渲染与复制/重新生成。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { CitationPreview } from "@/components/chat/citation-preview";
import { MessageBubble } from "@/components/chat/message-bubble";
import { Button } from "@/components/ui/button";
import { Alert, Spinner } from "@/components/ui/feedback";
import { Segmented, Select, Textarea } from "@/components/ui/form";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  IconCheck,
  IconClose,
  IconEdit,
  IconPanelLeft,
  IconPlus,
  IconSearch,
  IconSend,
  IconStop,
  IconTrash,
} from "@/components/ui/icons";
import {
  deleteChatSession,
  fetchSystemStatus,
  listChatMessages,
  listChatProfiles,
  listChatSessions,
  listProjects,
  listSources,
  renameChatSession,
  streamChat,
} from "@/lib/api";
import type { AnswerMode } from "@/lib/api";
import { cn } from "@/lib/cn";
import { sourceDisplayName } from "@/lib/format";
import { usePreferences } from "@/lib/preferences";
import type {
  ChatMessage,
  ChatProfileInfo,
  ChatSessionSummary,
  Citation,
  DataSource,
  ProjectCard,
  SystemStatus,
} from "@/lib/types";

/** 通用知识库示例问题，点一下即可填入输入框。 */
const EXAMPLES: string[] = [
  "汇总当前文档中的核心架构与关键参数",
  "对比不同方案的优缺点与适用条件",
  "列出配置项的默认值与注意事项",
  "提取文中的风险提示与排查步骤",
];

const ANSWER_MODES: Array<{ value: AnswerMode; label: string }> = [
  { value: "grounded", label: "归纳引用" },
  { value: "strict_quote", label: "严格逐字" },
];

const HISTORY_PAGE = 30;

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `msg-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function providerLabel(provider: string): string {
  if (provider === "mock") return "Mock";
  if (provider === "ollama") return "Ollama";
  if (provider === "openai") return "OpenAI";
  return "兼容接口";
}

export default function ChatPage() {
  const { prefs, hydrated, updatePreferences } = usePreferences();
  const historyCollapsed = prefs.historyCollapsed;
  const appliedDefaultsRef = useRef(false);
  const appliedProfileRef = useRef(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Citation | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  const [sources, setSources] = useState<DataSource[]>([]);
  const [projects, setProjects] = useState<ProjectCard[]>([]);
  const [sourceFilter, setSourceFilter] = useState("");
  const [projectFilter, setProjectFilter] = useState("");
  const [projectName, setProjectName] = useState("");
  const [answerMode, setAnswerMode] = useState<AnswerMode>("grounded");
  const [status, setStatus] = useState<SystemStatus | null>(null);

  const [chatProfiles, setChatProfiles] = useState<ChatProfileInfo[]>([]);
  const [chatProfileId, setChatProfileId] = useState("");

  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [historySearch, setHistorySearch] = useState("");
  const [historyLimit, setHistoryLimit] = useState(HISTORY_PAGE);
  const [historyListLoading, setHistoryListLoading] = useState(false);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [historyOpenMobile, setHistoryOpenMobile] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const historyRequest = useRef(0);

  // 首次应用通用设置中的默认问答风格与默认检索范围；URL 里的 project_id 优先
  useEffect(() => {
    if (!hydrated || appliedDefaultsRef.current) return;
    appliedDefaultsRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const pid = params.get("project_id");
    if (pid) setProjectFilter(pid);
    else if (prefs.defaultProjectId) setProjectFilter(prefs.defaultProjectId);
    if (prefs.defaultSourceId) setSourceFilter(prefs.defaultSourceId);
    setAnswerMode(prefs.answerMode);
  }, [hydrated, prefs.defaultProjectId, prefs.defaultSourceId, prefs.answerMode]);

  function toggleHistoryCollapsed() {
    updatePreferences({ historyCollapsed: !historyCollapsed });
  }

  useEffect(() => {
    listSources().then(setSources).catch(() => setSources([]));
    listProjects({ limit: 500 }).then(setProjects).catch(() => setProjects([]));
    listChatProfiles().then(setChatProfiles).catch(() => setChatProfiles([]));
    fetchSystemStatus()
      .then((value) => {
        setStatus(value);
        const preferred = value.ingest?.default_answer_mode;
        if (!appliedDefaultsRef.current && (preferred === "grounded" || preferred === "strict_quote")) {
          setAnswerMode(preferred);
        }
        const profiles = value.chat_profiles?.profiles ?? [];
        if (profiles.length) setChatProfiles(profiles);
      })
      .catch(() => undefined);
  }, []);

  // 默认选中通用设置里的对话模型（否则跟随服务端默认模型 / 第一个可用模型）
  useEffect(() => {
    if (!hydrated || appliedProfileRef.current) return;
    const enabled = chatProfiles.filter((item) => item.enabled);
    if (!enabled.length) return;
    appliedProfileRef.current = true;
    const preferred =
      enabled.find((item) => item.id === prefs.defaultProfileId) ??
      enabled.find((item) => item.is_default) ??
      enabled[0];
    setChatProfileId(preferred.id);
  }, [hydrated, chatProfiles, prefs.defaultProfileId]);

  // 如果设置里保存的默认数据源已不存在，自动回退为全部数据源
  useEffect(() => {
    if (!sources.length || !sourceFilter) return;
    if (!sources.some((source) => source.id === sourceFilter)) setSourceFilter("");
  }, [sources, sourceFilter]);

  // 同步集合名称（来自集合列表；URL 直达时也能显示）
  useEffect(() => {
    if (!projectFilter) {
      setProjectName("");
      return;
    }
    const found = projects.find((project) => project.id === projectFilter);
    if (found) setProjectName(found.name);
    else if (!projectName) setProjectName("当前集合");
  }, [projectFilter, projects, projectName]);

  const activeProfile = useMemo(
    () => chatProfiles.find((item) => item.id === chatProfileId) ?? null,
    [chatProfiles, chatProfileId],
  );
  const embeddingLabel =
    status?.embedding?.active?.model || status?.ai.embed.model || "本地向量模型";

  // 对话历史：关键词 + 加载更多（防抖）
  useEffect(() => {
    let alive = true;
    setHistoryListLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const rows = await listChatSessions({ q: historySearch, limit: historyLimit, offset: 0 });
        if (alive) setSessions(rows);
      } catch {
        if (alive) setSessions([]);
      } finally {
        if (alive) setHistoryListLoading(false);
      }
    }, 220);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [historySearch, historyLimit, historyRefresh]);

  useEffect(() => () => {
    historyRequest.current += 1;
    abortRef.current?.abort();
  }, []);

  const patchMessage = useCallback((id: string, patch: Partial<ChatMessage>) => {
    setMessages((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, []);

  const appendDelta = useCallback((id: string, text: string) => {
    setMessages((prev) =>
      prev.map((item) => (item.id === id ? { ...item, content: item.content + text } : item)),
    );
  }, []);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    container.scrollTop = container.scrollHeight;
  }, [messages, streaming]);

  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 160)}px`;
  }, [input]);

  /** 发送问题（或重新生成最后一条回答时复用相同问题文本）。 */
  const send = useCallback(
    async (raw: string, options: { regenerateId?: string; query?: string } = {}) => {
      const query = (options.query ?? raw).trim();
      if (!query || streaming || historyLoading || abortRef.current) return;

      setLoadError(null);
      if (!options.regenerateId) setInput("");

      const assistantId = newId();
      const assistantMessage: ChatMessage = {
        id: assistantId,
        role: "assistant",
        content: "",
        citations: [],
        pending: true,
        status: "正在检索资料…",
        answer_mode: answerMode,
        chat_model: activeProfile?.model,
      };

      if (options.regenerateId) {
        setMessages((prev) => {
          const index = prev.findIndex((item) => item.id === options.regenerateId);
          const kept = index >= 0 ? prev.slice(0, index) : prev;
          return [...kept, assistantMessage];
        });
      } else {
        const userMessage: ChatMessage = {
          id: newId(),
          role: "user",
          content: query,
          citations: [],
        };
        setMessages((prev) => [...prev, userMessage, assistantMessage]);
      }

      setStreaming(true);
      setStatusText("正在检索资料…");

      const controller = new AbortController();
      abortRef.current = controller;
      const filters: {
        source_ids?: string[];
        project_ids?: string[];
      } = {};
      if (sourceFilter) filters.source_ids = [sourceFilter];
      if (projectFilter) filters.project_ids = [projectFilter];

      try {
        await streamChat(
          {
            query,
            session_id: sessionId,
            mode: "qa",
            filters: Object.keys(filters).length ? filters : undefined,
            answer_mode: answerMode,
            chat_profile_id: chatProfileId || null,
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
            onDone: (payload) => {
              patchMessage(assistantId, {
                pending: false,
                status: undefined,
                latency_ms: payload.latency_ms,
                answer_mode: payload.answer_mode ?? answerMode,
                chat_model: payload.chat_model || activeProfile?.model,
                followUp: Boolean(payload.rewritten_query && payload.rewritten_query !== query),
              });
              setHistoryRefresh((value) => value + 1);
            },
            onError: (message) => {
              patchMessage(assistantId, { pending: false, status: undefined, error: message });
              setHistoryRefresh((value) => value + 1);
            },
          },
          controller.signal,
        );
      } catch (err) {
        if (abortRef.current !== controller) return;
        if (err instanceof DOMException && err.name === "AbortError") {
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
    [
      activeProfile?.model,
      answerMode,
      appendDelta,
      chatProfileId,
      historyLoading,
      patchMessage,
      projectFilter,
      sessionId,
      sourceFilter,
      streaming,
    ],
  );

  function useExample(example: string) {
    setInput(example);
    textareaRef.current?.focus();
  }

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
    setHistoryOpenMobile(false);
  }

  async function loadSession(session: ChatSessionSummary) {
    const request = ++historyRequest.current;
    setHistoryOpenMobile(false);
    setHistoryLoading(true);
    setLoadError(null);
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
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

  async function saveRename(id: string) {
    const title = editingTitle.trim();
    if (!title) {
      setEditingId(null);
      return;
    }
    try {
      const updated = await renameChatSession(id, title);
      setSessions((prev) => prev.map((item) => (item.id === id ? { ...item, title: updated.title } : item)));
      setEditingId(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "重命名失败");
    }
  }

  async function removeSession(id: string) {
    if (!window.confirm("确定删除这条对话吗？删除后无法恢复。")) return;
    try {
      await deleteChatSession(id);
      setSessions((prev) => prev.filter((item) => item.id !== id));
      if (sessionId === id) startNewChat();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "删除失败");
    }
  }

  function chooseProject(id: string) {
    setProjectFilter(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("project_id", id);
    else url.searchParams.delete("project_id");
    window.history.replaceState(null, "", url.toString());
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void send(input);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    const ctrlMode = prefs.sendShortcut === "ctrl-enter";
    const shouldSend = ctrlMode ? event.ctrlKey || event.metaKey : !event.shiftKey;
    if (shouldSend) {
      event.preventDefault();
      void send(input);
    }
  }

  const sendByEnter = prefs.sendShortcut === "enter";

  const lastAssistantId = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index].role === "assistant") return messages[index].id;
    }
    return null;
  }, [messages]);

  function regenerate(assistantId: string) {
    if (streaming) return;
    const assistantIndex = messages.findIndex((item) => item.id === assistantId);
    if (assistantIndex < 0) return;
    let query = "";
    for (let index = assistantIndex - 1; index >= 0; index -= 1) {
      if (messages[index].role === "user") {
        query = messages[index].content;
        break;
      }
    }
    if (query) void send("", { regenerateId: assistantId, query });
  }

  const enabledProfiles = chatProfiles.filter((item) => item.enabled);
  const empty = messages.length === 0;
  const hasMoreHistory = sessions.length >= historyLimit;

  const historyPanel = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 px-3 pb-2 pt-3">
        <div>
          <div className="text-[13.5px] font-semibold text-ink">对话历史</div>
          <div className="text-[11.5px] text-ink3">共 {sessions.length} 条{hasMoreHistory ? "+" : ""}</div>
        </div>
        <Button size="sm" onClick={startNewChat} className="h-8 px-2.5 text-[12px]">
          <IconPlus size={14} />
          新建对话
        </Button>
      </div>
      <div className="px-3 pb-2">
        <div className="relative">
          <IconSearch size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink3" />
          <input
            value={historySearch}
            onChange={(event) => {
              setHistorySearch(event.target.value);
              setHistoryLimit(HISTORY_PAGE);
            }}
            placeholder="搜索历史会话关键词"
            aria-label="搜索历史会话"
            className="h-8.5 w-full rounded-[8px] border border-line bg-surface py-1.5 pl-8 pr-2.5 text-[12.5px] text-ink outline-none transition-colors placeholder:text-ink3 focus:border-accent"
          />
        </div>
      </div>
      <ScrollArea className="min-h-0 flex-1" viewportClassName="px-2 pb-2">
        {historyListLoading && sessions.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-6 text-[12px] text-ink3">
            <Spinner size={13} /> 正在读取…
          </div>
        ) : null}
        {!historyListLoading && sessions.length === 0 ? (
          <div className="px-2 py-8 text-center text-[12.5px] text-ink3">
            {historySearch ? "没有匹配的历史会话" : "还没有历史对话"}
          </div>
        ) : null}
        <div className="flex flex-col gap-0.5">
          {sessions.map((session) => {
            const active = session.id === sessionId;
            const editing = editingId === session.id;
            return (
              <div
                key={session.id}
                className={cn(
                  "group relative flex items-center gap-1 rounded-[8px] border px-2 py-1.5 transition-colors duration-150",
                  active
                    ? "border-line bg-surface2 text-ink"
                    : "border-transparent text-ink2 hover:bg-surface2/70 hover:text-ink",
                )}
              >
                {active ? <span className="absolute bottom-1.5 left-0 top-1.5 w-[2px] rounded-full bg-accent" /> : null}
                {editing ? (
                  <div className="flex min-w-0 flex-1 items-center gap-1">
                    <input
                      autoFocus
                      value={editingTitle}
                      onChange={(event) => setEditingTitle(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") void saveRename(session.id);
                        if (event.key === "Escape") setEditingId(null);
                      }}
                      className="h-7 min-w-0 flex-1 rounded-[6px] border border-accent bg-surface px-1.5 text-[12px] outline-none"
                    />
                    <button
                      type="button"
                      aria-label="保存标题"
                      onClick={() => void saveRename(session.id)}
                      className="rounded p-1 text-ok hover:bg-surface"
                    >
                      <IconCheck size={13} />
                    </button>
                    <button
                      type="button"
                      aria-label="取消重命名"
                      onClick={() => setEditingId(null)}
                      className="rounded p-1 text-ink3 hover:bg-surface"
                    >
                      <IconClose size={13} />
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => void loadSession(session)}
                      className="min-w-0 flex-1 truncate py-0.5 text-left text-[12.5px]"
                      title={session.title}
                    >
                      {session.title}
                    </button>
                    <span className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                      <button
                        type="button"
                        aria-label="重命名会话"
                        title="重命名"
                        onClick={(event) => {
                          event.stopPropagation();
                          setEditingId(session.id);
                          setEditingTitle(session.title);
                        }}
                        className="rounded p-1 text-ink3 transition-colors hover:bg-surface hover:text-ink"
                      >
                        <IconEdit size={12} />
                      </button>
                      <button
                        type="button"
                        aria-label="删除会话"
                        title="删除"
                        onClick={(event) => {
                          event.stopPropagation();
                          void removeSession(session.id);
                        }}
                        className="rounded p-1 text-ink3 transition-colors hover:bg-danger-soft hover:text-danger"
                      >
                        <IconTrash size={12} />
                      </button>
                    </span>
                  </>
                )}
              </div>
            );
          })}
        </div>
        {hasMoreHistory ? (
          <button
            type="button"
            onClick={() => setHistoryLimit((value) => value + HISTORY_PAGE)}
            disabled={historyListLoading}
            className="mt-1.5 w-full rounded-[8px] border border-line bg-surface px-2 py-1.5 text-[12px] text-ink2 transition-colors hover:border-line2 hover:bg-surface2 disabled:opacity-50"
          >
            {historyListLoading ? "加载中…" : "加载更多历史"}
          </button>
        ) : null}
      </ScrollArea>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 w-full">
      {/* 2 级上下文侧栏：桌面常驻对话历史（可收起） */}
      <aside
        aria-hidden={historyCollapsed}
        className={cn(
          "glass-surface fluid-width hidden shrink-0 flex-col overflow-hidden border-line bg-surface lg:flex",
          historyCollapsed ? "w-0 border-r-0" : "w-[272px] border-r",
        )}
      >
        <div className="flex h-full w-[272px] shrink-0 flex-col">{historyPanel}</div>
      </aside>

      {/* 移动端历史抽屉 */}
      {historyOpenMobile ? (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="modal-backdrop absolute inset-0 bg-[var(--overlay)]" onClick={() => setHistoryOpenMobile(false)} />
          <aside className="modal-panel relative h-full w-[290px] max-w-[86vw] border-r border-line bg-surface shadow-xl">
            {historyPanel}
          </aside>
        </div>
      ) : null}

      {/* 主对话区 */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="shrink-0 border-b border-line bg-bg/85 backdrop-blur">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 xl:px-6">
            <div className="flex min-w-0 items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                className="px-2 lg:hidden"
                onClick={() => setHistoryOpenMobile(true)}
                aria-label="打开对话历史"
              >
                <IconSearch size={15} />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="hidden shrink-0 px-2 lg:inline-flex"
                onClick={toggleHistoryCollapsed}
                aria-label={historyCollapsed ? "展开会话栏" : "收起会话栏"}
                aria-expanded={!historyCollapsed}
                title={historyCollapsed ? "展开会话栏" : "收起会话栏"}
              >
                <IconPanelLeft size={15} />
                <span className="text-[12px]">{historyCollapsed ? "展开会话栏" : "收起会话栏"}</span>
              </Button>
              <div className="min-w-0">
                <h1 className="text-[17px] font-semibold leading-tight text-ink">对话</h1>
                <div className="text-[11.5px] text-ink3">只依据知识库资料作答并标注原文引用</div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* 对话模型选择 */}
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="shrink-0 whitespace-nowrap text-[11.5px] text-ink3">对话模型</span>
                <Select
                  value={chatProfileId}
                  onChange={(event) => setChatProfileId(event.target.value)}
                  disabled={streaming || historyLoading || enabledProfiles.length === 0}
                  aria-label="选择对话模型"
                  wrapperClassName="w-[180px] shrink-0"
                  className="h-8 rounded-[8px] text-[12px]"
                >
                  {enabledProfiles.length === 0 ? <option value="">默认模型</option> : null}
                  {enabledProfiles.map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {profile.name} · {profile.model}
                    </option>
                  ))}
                </Select>
              </div>
              <span
                className="hidden max-w-[210px] truncate rounded-full border border-line bg-surface2 px-2.5 py-1 text-[11.5px] text-ink3 md:inline-block"
                title={`当前本地向量模型：${embeddingLabel}`}
              >
                检索 · {embeddingLabel}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-line/60 px-4 py-2 xl:px-6">
            <div
              title="基于召回资料做总结、归纳与对比"
              className={cn((streaming || historyLoading) && "pointer-events-none opacity-60")}
            >
              <Segmented
                value={answerMode}
                options={ANSWER_MODES}
                onChange={setAnswerMode}
                size="sm"
              />
            </div>
            <Select
              value={sourceFilter}
              onChange={(event) => setSourceFilter(event.target.value)}
              disabled={streaming || historyLoading}
              aria-label="限定数据源"
              wrapperClassName="w-[150px] shrink-0"
              className="h-8 rounded-[8px] text-[12px]"
            >
              <option value="">全部数据源</option>
              {sources.map((source) => (
                <option key={source.id} value={source.id}>
                  {sourceDisplayName(source.name, source.kind)}
                </option>
              ))}
            </Select>
            <Select
              value={projectFilter}
              onChange={(event) => chooseProject(event.target.value)}
              disabled={streaming || historyLoading}
              aria-label="限定集合"
              wrapperClassName="w-[170px] shrink-0"
              className="h-8 rounded-[8px] text-[12px]"
            >
              <option value="">全部集合</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </Select>
            {projectFilter ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-accent-soft px-2 py-1 text-[11.5px] font-medium text-accent">
                已锁定：{projectName || "当前集合"}
                <button
                  type="button"
                  onClick={() => chooseProject("")}
                  disabled={streaming || historyLoading}
                  aria-label="清除集合锁定"
                  className="rounded-full p-0.5 hover:bg-accent/15"
                >
                  <IconClose size={12} />
                </button>
              </span>
            ) : null}
            {activeProfile ? (
              <span className="ml-auto hidden text-[11.5px] text-ink3 sm:inline">
                {providerLabel(activeProfile.provider)} · 温度 {activeProfile.temperature}
              </span>
            ) : null}
          </div>
        </header>

        {/* 消息流 */}
        <ScrollArea viewportRef={scrollRef} className="min-h-0 flex-1">
          <div className="chat-column mx-auto flex w-full flex-col gap-5 px-4 py-6 xl:px-6">
            {empty ? (
              <div className="pt-8">
                <div className="text-center">
                  <div className="text-[12px] font-medium text-ink3">知识库问答</div>
                  <h2 className="mt-2 text-[26px] font-semibold leading-tight tracking-tight text-ink">
                    想了解什么？
                  </h2>
                  <p className="mx-auto mt-2 max-w-[480px] text-[13px] leading-relaxed text-ink2">
                    检索已入库的文档、报告与源码。点击回答中的引用编号，可以核对原文和出处。
                  </p>
                </div>

                <div className="mx-auto mt-7 grid w-full max-w-[760px] grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {EXAMPLES.map((example) => (
                    <button
                      key={example}
                      type="button"
                      onClick={() => useExample(example)}
                      className="rounded-[11px] border border-line bg-surface px-4 py-3 text-left text-[13px] leading-relaxed text-ink2 transition-all duration-150 hover:-translate-y-px hover:border-line2 hover:text-ink hover:shadow-sm"
                    >
                      {example}
                    </button>
                  ))}
                </div>

                <p className="mt-6 text-center text-[12px] text-ink3">
                  可以接着问“引用 [1] 的原文是什么？”，也可以在顶部切换数据源、集合、对话模型与问答风格。
                </p>
              </div>
            ) : (
              messages.map((message) => (
                <MessageBubble
                  key={message.id}
                  message={message}
                  showMeta={prefs.showMessageMeta}
                  onCitation={setPreview}
                  onRegenerate={
                    message.id === lastAssistantId && !streaming && !message.pending
                      ? () => regenerate(message.id)
                      : undefined
                  }
                />
              ))
            )}

            {historyLoading ? (
              <div className="flex items-center justify-center gap-2 py-4">
                <Spinner size={14} />
                <span className="text-[12px] text-ink3">正在载入历史对话</span>
              </div>
            ) : null}

            {loadError ? <Alert tone="danger">{loadError}</Alert> : null}
          </div>
        </ScrollArea>

        {/* 底部输入框 */}
        <div className="shrink-0 border-t border-line bg-bg/95 backdrop-blur">
          <div className="chat-column mx-auto w-full px-4 pb-3 pt-2.5 xl:px-6">
            <form onSubmit={handleSubmit}>
              <div className="glass-surface flex items-end gap-2 rounded-[14px] border border-line bg-surface p-2 transition-colors duration-150 focus-within:border-line2">
                <Textarea
                  ref={textareaRef}
                  rows={1}
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  onKeyDown={handleKeyDown}
                  placeholder={
                    sendByEnter
                      ? "问文档、问报告、问源码…（Enter 发送，Shift+Enter 换行）"
                      : "问文档、问报告、问源码…（Ctrl + Enter 发送，Enter 换行）"
                  }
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

            <div className="mt-1.5 flex items-center justify-between gap-3 text-[11.5px] text-ink3">
              <span className="truncate">
                {streaming ? statusText || "正在组织回答…" : "Enter 发送 · Shift+Enter 换行"}
              </span>
              <span className="shrink-0">{sessionId ? "会话已保存" : "新会话"}</span>
            </div>
          </div>
        </div>
      </div>

      <CitationPreview chunkId={preview?.chunk_id ?? null} excerpt={preview?.snippet} onClose={() => setPreview(null)} />
    </div>
  );
}
