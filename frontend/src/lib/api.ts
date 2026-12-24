/**
 * 后端接口封装。
 *
 * 统一处理三件事，页面层不再重复：
 *   1. 拼接 API 基地址、附加 Authorization 头；
 *   2. 把 FastAPI 的错误体（detail 字符串或校验数组）压成一句中文提示；
 *   3. 401 时清空本地会话，交给上层跳转登录页。
 *
 * SSE 问答单独由 streamChat 处理，因为它需要按事件增量回调。
 */

import { clearSession, getCachedUser, getToken } from "./session";
import type {
  ApproveResult,
  ChatProfileInfo,
  ChatProfilePayload,
  ChatSessionSummary,
  ChunkPreview,
  Citation,
  CompareResult,
  DashboardSummary,
  DataSource,
  EmbeddingProfileInfo,
  EmbeddingProfilePayload,
  EmbeddingSwitchResult,
  FilePreview,
  FileVersion,
  ProjectCard,
  ProjectDetail,
  RelatedFile,
  ReviewDetail,
  ReviewSummary,
  ScanJobInfo,
  SourceScanResult,
  SourceTestResult,
  StoredMessage,
  StrategyPlan,
  SystemStatus,
  ToolInfo,
  User,
} from "./types";

/** 后端基地址。默认本机开发端口，打包时可用 NEXT_PUBLIC_API_BASE 覆盖。 */
export const API_BASE = (
  process.env.NEXT_PUBLIC_API_BASE ?? "http://127.0.0.1:8000"
).replace(/\/+$/, "");

/** 带 HTTP 状态码的接口错误，页面据 status 区分提示文案。 */
export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/** 把后端的错误响应体转成可读文案。 */
async function readError(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as { detail?: unknown };
    const detail = data?.detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
      // pydantic 校验错误：取每条 msg 拼成一句话
      const messages = detail
        .map((item) =>
          typeof item === "object" && item !== null && "msg" in item
            ? String((item as { msg: unknown }).msg)
            : "",
        )
        .filter(Boolean);
      if (messages.length) return messages.join("；");
    }
  } catch {
    // 响应不是 JSON，走兜底文案
  }
  return `请求失败（HTTP ${response.status}）`;
}

/**
 * 通用请求函数。
 *
 * @param path 以 / 开头的接口路径，如 /api/projects
 * @param init fetch 配置；body 非 FormData 时自动补 JSON 头
 */
export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const response = await fetch(`${API_BASE}${path}`, { ...init, headers });

  if (response.status === 401) {
    if (getToken() === token) clearSession();
    throw new ApiError("登录已失效，请重新登录", 401);
  }
  if (!response.ok) {
    throw new ApiError(await readError(response), response.status);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/** JSON 请求的快捷写法。 */
function sendJson<T>(path: string, method: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/* ------------------------------ 鉴权 ------------------------------ */

/** 登录成功返回的载荷。 */
export interface LoginResult {
  token: string;
  user: User;
}

/** 账号密码登录。 */
export function login(username: string, password: string): Promise<LoginResult> {
  return sendJson<LoginResult>("/api/auth/login", "POST", { username, password });
}

/** 自助注册普通成员账号，成功后直接返回登录凭证。 */
export function register(payload: {
  username: string;
  password: string;
  display_name?: string;
}): Promise<LoginResult> {
  return sendJson<LoginResult>("/api/auth/register", "POST", payload);
}

/** 校验当前 token 并取用户信息。 */
export function fetchMe(): Promise<User> {
  return request<User>("/api/auth/me");
}

/** 当前用户自助修改显示名或密码。 */
export function updateMe(payload: {
  display_name?: string;
  old_password?: string;
  new_password?: string;
}): Promise<User> {
  return sendJson<User>("/api/auth/me", "PATCH", payload);
}

/** 读取当前用户自己的个性化偏好。 */
export async function fetchUserPreferences(): Promise<Record<string, unknown>> {
  const data = await request<{ preferences?: Record<string, unknown> }>("/api/auth/preferences");
  return data?.preferences && typeof data.preferences === "object" ? data.preferences : {};
}

/** 保存当前用户自己的个性化偏好。 */
export async function saveUserPreferences(
  preferences: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const data = await sendJson<{ preferences?: Record<string, unknown> }>(
    "/api/auth/preferences",
    "PUT",
    { preferences },
  );
  return data?.preferences && typeof data.preferences === "object" ? data.preferences : {};
}

/** 带总数响应头的分页请求（X-Total-Count）。 */
async function requestWithTotal<T>(path: string, init: RequestInit = {}): Promise<{ items: T[]; total: number }> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(`${API_BASE}${path}`, { ...init, headers });
  if (response.status === 401) {
    if (getToken() === token) clearSession();
    throw new ApiError("登录已失效，请重新登录", 401);
  }
  if (!response.ok) throw new ApiError(await readError(response), response.status);
  const items = (await response.json()) as T[];
  const header = Number(response.headers.get("X-Total-Count"));
  return { items, total: Number.isFinite(header) && header > 0 ? header : items.length };
}

/* ------------------------------ 问答 ------------------------------ */

/** 发起问答时的检索过滤条件。 */
export interface ChatFilters {
  year?: number | null;
  project_ids?: string[];
  doc_types?: string[];
  source_ids?: string[] | null;
}

/** 问答风格：grounded 归纳引用（默认）| strict_quote 严格逐字。 */
export type AnswerMode = "grounded" | "strict_quote";

/** 问答入参。 */
export interface ChatStreamRequest {
  query: string;
  session_id?: string | null;
  mode?: "qa" | "compare" | "strategy";
  filters?: ChatFilters | null;
  /** 为空时使用后端默认 CHAT_DEFAULT_ANSWER_MODE（默认 grounded） */
  answer_mode?: AnswerMode | null;
  /** 本次问答使用的对话模型档案；为空使用默认档案（不影响向量模型） */
  chat_profile_id?: string | null;
}

/** 问答完成时的元数据，旧版服务无检索改写。 */
export interface ChatDone {
  message_id: string;
  session_id: string;
  latency_ms: number;
  rewritten_query?: string;
  answer_mode?: AnswerMode;
  chat_model?: string;
  chat_profile_id?: string;
  /** 指定历史引用时跳过召回和重排，只返回前置处理耗时。 */
  retrieval?: {
    keyword?: number;
    vector?: number;
    fused?: number;
    reranked?: number;
    elapsed_ms: number;
  };
  usage?: { prompt_tokens: number; completion_tokens: number };
}

/** citations 是累计快照，同一条回答可能随新结论更新多次。 */
export interface ChatStreamHandlers {
  onSession?: (sessionId: string) => void;
  onStatus?: (payload: { step: string; message: string }) => void;
  onCitations?: (citations: Citation[]) => void;
  onDelta?: (text: string) => void;
  onDone?: (payload: ChatDone) => void;
  onError?: (message: string) => void;
}

/**
 * 发起 SSE 问答并逐事件回调。
 *
 * 手写 SSE 解析而不引入 EventSource，是因为请求需要 POST + 自定义头，
 * 而 EventSource 只支持 GET。解析按空行切分事件块，兼容 CRLF。
 */
export async function streamChat(
  payload: ChatStreamRequest,
  handlers: ChatStreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  const token = getToken();
  const response = await fetch(`${API_BASE}/api/chat/stream`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    throw new ApiError(await readError(response), response.status);
  }
  if (!response.body) {
    throw new ApiError("当前浏览器不支持流式响应", 0);
  }

  // 只有后端明确发出 done / error，消息才进入终态。TCP 正常关闭也可能是断流。
  let finished = false;
  const dispatch = (block: string) => {
    if (finished) return;
    let eventName = "message";
    const dataLines: string[] = [];

    for (const rawLine of block.split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (!line || line.startsWith(":")) continue; // 空行与心跳注释直接跳过
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).replace(/^ /, ""));
      }
    }

    if (!dataLines.length) return;
    let data: unknown;
    try {
      data = JSON.parse(dataLines.join("\n"));
    } catch {
      throw new ApiError("回答数据不完整，请重新提问", 0);
    }

    switch (eventName) {
      case "session":
        handlers.onSession?.((data as { session_id: string }).session_id);
        break;
      case "status":
        handlers.onStatus?.(data as { step: string; message: string });
        break;
      case "citations":
        handlers.onCitations?.(data as Citation[]);
        break;
      case "delta":
        handlers.onDelta?.((data as { content: string }).content);
        break;
      case "done":
        finished = true;
        handlers.onDone?.(data as ChatDone);
        break;
      case "error":
        finished = true;
        handlers.onError?.((data as { message: string }).message);
        break;
      default:
        break;
    }
  };

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (!finished) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? "";
      blocks.forEach(dispatch);
    }
    buffer += decoder.decode();
    if (buffer.trim()) dispatch(buffer);
    if (!finished) {
      signal?.throwIfAborted();
      const message = "连接已中断，回答可能不完整，请重新提问";
      if (!handlers.onError) throw new ApiError(message, 0);
      handlers.onError(message);
    }
  } finally {
    // 收到终态即可退出，即使代理迟迟没有关闭底层连接。
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** 历史会话列表：支持关键词搜索与分页加载。 */
export function listChatSessions(params: {
  q?: string;
  limit?: number;
  offset?: number;
} = {}): Promise<ChatSessionSummary[]> {
  const search = new URLSearchParams();
  if (params.q?.trim()) search.set("q", params.q.trim());
  if (params.limit) search.set("limit", String(params.limit));
  if (params.offset) search.set("offset", String(params.offset));
  const suffix = search.toString() ? `?${search.toString()}` : "";
  return request<ChatSessionSummary[]>(`/api/chat/sessions${suffix}`);
}

/** 重命名自己的会话。 */
export function renameChatSession(sessionId: string, title: string): Promise<ChatSessionSummary> {
  return sendJson<ChatSessionSummary>(`/api/chat/sessions/${sessionId}`, "PATCH", { title });
}

/** 删除自己的会话。 */
export function deleteChatSession(sessionId: string): Promise<void> {
  return request<void>(`/api/chat/sessions/${sessionId}`, { method: "DELETE" });
}

/** 某个会话的历史消息。 */
export function listChatMessages(sessionId: string): Promise<StoredMessage[]> {
  return request<StoredMessage[]>(`/api/chat/sessions/${sessionId}/messages`);
}

/** 引用片段原文预览。 */
export function previewChunk(chunkId: string): Promise<ChunkPreview> {
  return request<ChunkPreview>(`/api/chunks/${chunkId}/preview`);
}

/* ------------------------------ 仪表盘 ------------------------------ */

/** 仪表盘四块聚合数据。 */
export function fetchDashboard(): Promise<DashboardSummary> {
  return request<DashboardSummary>("/api/dashboard/summary");
}

/* ------------------------------ 知识库集合 ------------------------------ */

/** 集合列表筛选条件。 */
export interface ProjectQuery {
  comparable?: boolean;
  offset?: number;
  q?: string;
  year?: number;
  status?: string;
  track?: string;
  limit?: number;
}

/** 管理员新建空集合。 */
export function createProject(payload: {
  name: string;
  summary?: string | null;
  year?: number | null;
  competition?: string | null;
  track?: string | null;
  tags?: string[];
}): Promise<ProjectCard> {
  return sendJson<ProjectCard>("/api/projects", "POST", payload);
}

/** 查询知识集合列表。 */
export function listProjects(query: ProjectQuery = {}): Promise<ProjectCard[]> {
  const params = new URLSearchParams();
  if (query.comparable) params.set("comparable", "true");
  if (query.offset) params.set("offset", String(query.offset));
  if (query.q) params.set("q", query.q);
  if (query.year) params.set("year", String(query.year));
  if (query.status) params.set("status", query.status);
  if (query.track) params.set("track", query.track);
  if (query.limit) params.set("limit", String(query.limit));
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return request<ProjectCard[]>(`/api/projects${suffix}`);
}

/** 集合详情（含文件清单）。 */
export function getProject(projectId: string): Promise<ProjectDetail> {
  return request<ProjectDetail>(`/api/projects/${projectId}`);
}

/** 获取同一来源路径的版本链。 */
export function listFileVersions(fileId: string): Promise<{ file_id: string; active_id: string | null; versions: FileVersion[] }> {
  return request(`/api/files/${fileId}/versions`);
}

export function listFileLinks(fileId: string): Promise<{ file_id: string; links: RelatedFile[] }> {
  return request(`/api/files/${fileId}/links`);
}

/** 文件查看页数据（文本内容、文档提取正文或 PDF/图片类型标记）。 */
export function previewFile(fileId: string): Promise<FilePreview> {
  return request<FilePreview>(`/api/files/${fileId}/preview`);
}

/** 带鉴权拉取原始文件 Blob，用于 PDF/图片在线预览或下载。 */
export async function fetchFileBlob(fileId: string): Promise<Blob> {
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(`${API_BASE}/api/files/${fileId}/download`, { headers });
  if (response.status === 401) {
    if (getToken() === token) clearSession();
    throw new ApiError("登录已失效，请重新登录", 401);
  }
  if (!response.ok) {
    throw new ApiError(await readError(response), response.status);
  }
  return await response.blob();
}

/** 下载原始文件到本地，保留原始文件名。 */
export async function downloadFile(fileId: string, fileName: string): Promise<void> {
  const blob = await fetchFileBlob(fileId);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** 归档锁定集合（管理员）。 */
export function archiveProject(projectId: string): Promise<ProjectCard> {
  return sendJson<ProjectCard>(`/api/projects/${projectId}/archive`, "POST");
}

/** 重跑索引的结果：重置了多少个文件、集合是否已进入队列。 */
export interface ReindexResult {
  project_id: string;
  project_name: string;
  queued: number;
  message: string;
}

/**
 * 重跑某个集合的解析与向量化（管理员）。
 *
 * 会把 FAILED / PENDING 的文件重置后重新切分，索引失败时用它一键重试。
 */
export function reindexProject(projectId: string): Promise<ReindexResult> {
  return sendJson<ReindexResult>(`/api/projects/${projectId}/reindex`, "POST");
}

/* ------------------------------ 入库审核 ------------------------------ */

/** 审核单列表。status 传 all 查全部。 */
export function listReviews(reviewStatus = "pending"): Promise<ReviewSummary[]> {
  return request<ReviewSummary[]>(`/api/reviews?status=${encodeURIComponent(reviewStatus)}`);
}

/** 审核单分页列表：返回当前页与总数（X-Total-Count）。 */
export function listReviewsPage(
  reviewStatus = "pending",
  offset = 0,
  limit = 20,
): Promise<{ items: ReviewSummary[]; total: number }> {
  const params = new URLSearchParams({
    status: reviewStatus,
    offset: String(offset),
    limit: String(limit),
  });
  return requestWithTotal<ReviewSummary>(`/api/reviews?${params.toString()}`);
}

/** 审核单详情。 */
export function getReview(reviewId: string): Promise<ReviewDetail> {
  return request<ReviewDetail>(`/api/reviews/${reviewId}`);
}

/** 批准入参。 */
export interface ApprovePayload {
  file_ids?: string[];
  project_id?: string | null;
  project?: {
    name?: string;
    competition?: string;
    year?: number | null;
    track?: string;
    summary?: string;
    tags?: string[];
  } | null;
}

/** 批准批次入库。 */
export function approveReview(reviewId: string, payload: ApprovePayload): Promise<ApproveResult> {
  return sendJson<ApproveResult>(`/api/reviews/${reviewId}/approve`, "POST", payload);
}

/** 退回批次。 */
export function rejectReview(reviewId: string, reason: string): Promise<{ status: string }> {
  return sendJson<{ status: string }>(`/api/reviews/${reviewId}/reject`, "POST", { reason });
}

/* ------------------------------ NAS 扫描 ------------------------------ */

/** 扫描结果摘要。 */
export interface ScanResult {
  created: Array<{
    batch_id: string;
    origin_path: string;
    file_count: number;
    issue_count: number;
  }>;
  message: string;
}

/** 触发 NAS 增量扫描（管理员，旧入口）。 */
export function scanNas(): Promise<ScanResult> {
  return sendJson<ScanResult>("/api/nas/scan", "POST");
}

/* ------------------------------ 数据源管理 ------------------------------ */

/** 数据源列表（管理员看全部，成员看可读源）。 */
export function listSources(): Promise<DataSource[]> {
  return request<DataSource[]>("/api/sources");
}

/** 新建数据源入参。 */
export interface SourcePayload {
  name?: string;
  kind?: "local" | "s3" | "database";
  config?: Record<string, unknown>;
  visibility?: "public" | "restricted";
  group_strategy?: "top_dir" | "single";
  enabled?: boolean;
  /** 入库审核策略覆写：null 继承全局默认，true 人工审核，false 直通入库 */
  require_review?: boolean | null;
}

/** 新建数据源（管理员）。 */
export function createSource(payload: SourcePayload): Promise<DataSource> {
  return sendJson<DataSource>("/api/sources", "POST", payload);
}

/** 修改数据源。 */
export function updateSource(sourceId: string, payload: SourcePayload): Promise<DataSource> {
  return sendJson<DataSource>(`/api/sources/${sourceId}`, "PATCH", payload);
}

/** 删除/停用数据源。 */
export function deleteSource(sourceId: string): Promise<{ status: string; message: string }> {
  return sendJson(`/api/sources/${sourceId}`, "DELETE");
}

/** 测试数据源连通性。 */
export function testSource(sourceId: string): Promise<SourceTestResult> {
  return sendJson<SourceTestResult>(`/api/sources/${sourceId}/test`, "POST");
}

/** 列出数据源分组。 */
export function listSourceGroups(sourceId: string): Promise<Array<{ key: string; name: string }>> {
  return request(`/api/sources/${sourceId}/groups`);
}

/** 触发扫描（默认异步入队，返回 job_id；由 worker 后台扫描）。 */
export function scanSource(sourceId: string): Promise<SourceScanResult> {
  return sendJson<SourceScanResult>(`/api/sources/${sourceId}/scan`, "POST");
}

/** 查询后台扫描任务进度。 */
export function getScanJob(jobId: string): Promise<ScanJobInfo> {
  return request<ScanJobInfo>(`/api/sources/scan-jobs/${jobId}`);
}

/** 查看某个数据源最近的扫描任务。 */
export function listSourceScanJobs(sourceId: string, limit = 10): Promise<ScanJobInfo[]> {
  return request<ScanJobInfo[]>(`/api/sources/${sourceId}/scan-jobs?limit=${limit}`);
}

/* ------------------------------ 向量模型档案 ------------------------------ */

/** 列出全部向量模型档案与覆盖率（管理员）。 */
export function listEmbeddingProfiles(): Promise<EmbeddingProfileInfo[]> {
  return request<EmbeddingProfileInfo[]>("/api/system/embedding-profiles");
}

/** 登记新的向量模型档案。 */
export function createEmbeddingProfile(
  payload: EmbeddingProfilePayload,
): Promise<EmbeddingProfileInfo & { message: string }> {
  return sendJson<EmbeddingProfileInfo & { message: string }>(
    "/api/system/embedding-profiles",
    "POST",
    payload,
  );
}

/** 切换向量模型：历史向量完整则立即切换，否则后台补齐并自动切换。 */
export function switchEmbeddingProfile(profileId: string): Promise<EmbeddingSwitchResult> {
  return sendJson<EmbeddingSwitchResult>(
    `/api/system/embedding-profiles/${profileId}/switch`,
    "POST",
  );
}

/* ------------------------------ 对话模型档案 ------------------------------ */

/** 列出可用对话模型档案（登录可读，脱敏）。 */
export function listChatProfiles(): Promise<ChatProfileInfo[]> {
  return request<ChatProfileInfo[]>("/api/system/chat-profiles");
}

/** 新建对话模型档案（管理员）。 */
export function createChatProfile(
  payload: ChatProfilePayload,
): Promise<ChatProfileInfo & { message: string }> {
  return sendJson<ChatProfileInfo & { message: string }>(
    "/api/system/chat-profiles",
    "POST",
    payload,
  );
}

/** 修改对话模型档案（管理员）。api_key 留空表示不修改。 */
export function updateChatProfile(
  profileId: string,
  payload: ChatProfilePayload,
): Promise<ChatProfileInfo & { message: string }> {
  return sendJson<ChatProfileInfo & { message: string }>(
    `/api/system/chat-profiles/${profileId}`,
    "PATCH",
    payload,
  );
}

/** 删除非默认对话模型档案（管理员）。 */
export function deleteChatProfile(profileId: string): Promise<{ status: string; message: string }> {
  return sendJson(`/api/system/chat-profiles/${profileId}`, "DELETE");
}

/** 将指定对话模型档案设为默认（管理员）。 */
export function setDefaultChatProfile(profileId: string): Promise<ChatProfileInfo & { message: string }> {
  return sendJson<ChatProfileInfo & { message: string }>(
    `/api/system/chat-profiles/${profileId}/default`,
    "POST",
  );
}

/* ------------------------------ 系统状态与工具 ------------------------------ */

/** 当前模型、向量库与任务队列概况。 */
export function fetchSystemStatus(): Promise<SystemStatus> {
  return request<SystemStatus>("/api/system/status");
}

/** 为缺少当前模型向量的分块重新排队嵌入（管理员）。 */
export function reembedAll(): Promise<{ queued_files: number; model: string; message: string }> {
  return sendJson("/api/system/reembed", "POST");
}

/** 当前用户可用工具列表。 */
export function listTools(): Promise<ToolInfo[]> {
  return request<ToolInfo[]>("/api/tools");
}

/* ------------------------------ 上传文档 ------------------------------ */

/** 上传结果：默认直通入库已自动批准入队，开启人工审核时保留待审建议单。 */
export interface UploadResult {
  batch_id: string;
  review_id: string;
  file_count: number;
  project_id?: string | null;
  auto_approved?: boolean;
  message: string;
}

/** 上传文档的可选集合归属：加入已有集合，或新建/复用指定名称的集合。 */
export interface UploadTarget {
  project_id?: string | null;
  project_name?: string;
}

/**
 * 上传文档。
 *
 * 用 multipart 一次上传多个文件（可混入 zip），后端自动解包、去重并入队索引
 * （数据源开启人工审核时改为生成待审建议单）。
 * 这里不设 Content-Type，交给浏览器自动补 boundary。
 */
export function uploadFiles(
  files: File[],
  note: string,
  target: UploadTarget = {},
): Promise<UploadResult> {
  const form = new FormData();
  files.forEach((file) => form.append("files", file));
  form.append("note", note);
  if (target.project_id) form.append("project_id", target.project_id);
  if (target.project_name) form.append("project_name", target.project_name);
  return request<UploadResult>("/api/files/upload", { method: "POST", body: form });
}

/** 只为同一个 File 对象复用确认进度，避免同名文件或切换账号时串用旧分片。 */
const uploadProgress = new WeakMap<File, {
  userId?: string;
  note: string;
  project_id: string;
  project_name: string;
  upload_id: string;
  chunk_size: number;
  next: number;
}>();

/** 每次只读一个分片。局域网 HTTP 没有 Web Crypto 时仍由后端复核落盘摘要。 */
async function chunkHeaders(blob: Blob): Promise<Record<string, string>> {
  const headers: Record<string, string> = { "Content-Type": "application/octet-stream" };
  if (globalThis.crypto?.subtle) {
    const bytes = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
    headers["X-Chunk-SHA256"] = Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return headers;
}

/**
 * 单文件分片上传（支撑数 GB 大文档）。
 *
 * 流程：init 拿 upload_id → 逐片 PUT → complete 合并并直通入库或生成审核单。
 * onProgress 回调已上传字节数与总字节数，供弹窗展示进度。
 */
export async function uploadFileChunked(
  file: File,
  note: string,
  onProgress?: (uploaded: number, total: number) => void,
  target: UploadTarget = {},
): Promise<UploadResult> {
  const userId = getCachedUser()?.id;
  const projectId = target.project_id ?? "";
  const projectName = target.project_name ?? "";
  let state = uploadProgress.get(file);
  if (
    !state ||
    state.note !== note ||
    state.userId !== userId ||
    state.project_id !== projectId ||
    state.project_name !== projectName
  ) {
    const init = await sendJson<{ upload_id: string; chunk_size: number }>(
      "/api/files/upload/init",
      "POST",
      {
        file_name: file.name,
        file_size: file.size,
        note,
        project_id: projectId || null,
        project_name: projectName,
      },
    );
    state = {
      ...init,
      note,
      userId,
      project_id: projectId,
      project_name: projectName,
      next: 0,
    };
    uploadProgress.set(file, state);
  }
  const size = state.chunk_size;
  const total = Math.ceil(file.size / size);
  const path = `/api/files/upload/${state.upload_id}`;
  try {
    onProgress?.(Math.min(state.next * size, file.size), file.size);
    while (state.next < total) {
      const index = state.next;
      const blob = file.slice(index * size, (index + 1) * size);
      const result = await request<{ received: number }>(`${path}/chunk/${index}`, {
        method: "PUT", headers: await chunkHeaders(blob), body: blob,
      });
      if (result.received !== blob.size) throw new ApiError("分片上传不完整，请重试", 0);
      state.next += 1;
      onProgress?.(Math.min(state.next * size, file.size), file.size);
    }
    const result = await sendJson<UploadResult>(`${path}/complete`, "POST", { total_chunks: total });
    uploadProgress.delete(file);
    return result;
  } catch (error) {
    // 网络异常复用已确认的分片。会话失效或服务端校验失败时重新初始化。
    if (error instanceof ApiError && [400, 403, 404, 413].includes(error.status)) uploadProgress.delete(file);
    throw error;
  }
}

/* ------------------------------ 成员管理 ------------------------------ */

/** 新建成员的入参。 */
export interface CreateUserPayload {
  username: string;
  password: string;
  display_name: string;
  role?: "member" | "admin";
  cohort_year?: number | null;
}

/** 修改成员的入参，字段全部可选。 */
export interface UpdateUserPayload {
  display_name?: string;
  role?: "member" | "admin";
  status?: "active" | "graduated";
  password?: string;
  cohort_year?: number | null;
}

/** 成员列表（含已停用账号，历史署名需要）。 */
export function listUsers(): Promise<User[]> {
  return request<User[]>("/api/users");
}

/** 新建成员。 */
export function createUser(payload: CreateUserPayload): Promise<User> {
  return sendJson<User>("/api/users", "POST", payload);
}

/** 修改成员：改角色、停用/恢复账号、重置密码。 */
export function updateUser(userId: string, payload: UpdateUserPayload): Promise<User> {
  return sendJson<User>(`/api/users/${userId}`, "PATCH", payload);
}

/* ------------------------------ 对比分析 ------------------------------ */

/** 拉取 2~3 个集合的结构化对比。 */
export function compareProjects(projectIds: string[]): Promise<CompareResult> {
  const params = new URLSearchParams({ project_ids: projectIds.join(",") });
  return request<CompareResult>(`/api/compare?${params.toString()}`);
}

/* ------------------------------ 专题规划 ------------------------------ */

/** 粘贴课题或需求文本生成专题规划与调研清单。 */
export function planStrategy(problemText: string): Promise<StrategyPlan> {
  return sendJson<StrategyPlan>("/api/strategy/plan", "POST", { problem_text: problemText });
}

/** 直接上传课题/需求文件（PDF / Word / PPT / 文本）生成专题规划。 */
export function planStrategyFromFile(file: File): Promise<StrategyPlan> {
  const form = new FormData();
  form.append("file", file);
  return request<StrategyPlan>("/api/strategy/plan/file", { method: "POST", body: form });
}
