/**
 * 与后端接口对应的类型定义。
 *
 * 这里只描述前端实际消费的字段，字段名与 FastAPI 的返回保持一致，
 * 后端新增字段不会影响已有页面的编译。
 */

/** 用户对外信息（不含密码哈希）。 */
export interface User {
  id: string;
  username: string;
  display_name: string;
  role: "member" | "admin";
  status: "active" | "graduated";
  cohort_year: number | null;
}

/** 引用角标：回答里的 [1][2] 指向这段原文。 */
export interface Citation {
  index: number;
  chunk_id: string;
  project: string;
  doc_type: string;
  path: string;
  line_range: string | null;
  page_num: number | null;
  /** 大文档页码区间、章节路径与切片层级（后端新增字段，旧会话可能缺省）。 */
  page_start?: number | null;
  page_end?: number | null;
  section_path?: string | null;
  chunk_level?: string | null;
  snippet: string;
  score: number;
}

/** 引用原文预览（点击角标后拉取）。 */
export interface ChunkPreview {
  chunk_id: string;
  file_id: string;
  version_no: number;
  related_files: RelatedFile[];
  file_name: string;
  relative_path: string;
  doc_type: string;
  language: string | null;
  symbol_name: string | null;
  start_line: number | null;
  end_line: number | null;
  page_num: number | null;
  page_start?: number | null;
  page_end?: number | null;
  section_path?: string | null;
  chunk_level?: string | null;
  content: string;
}

/** 文件查看页数据。 */
export interface FilePreview {
  id: string;
  file_name: string;
  relative_path: string;
  doc_type: "code" | "report" | "rule" | "ppt" | "other";
  language: string | null;
  file_size: number;
  file_ext: string;
  mime: string;
  version_no: number;
  index_status: string;
  project_id: string | null;
  project_name: string | null;
  /** text=源码/文本全文，pdf/image=浏览器原生预览，document=索引提取正文，binary=仅下载 */
  kind: "text" | "pdf" | "image" | "document" | "binary";
  content: string | null;
  truncated: boolean;
  /** 内容是否来自索引分块（原始文件不可访问或文档提取正文）。 */
  from_index: boolean;
  note: string | null;
}

/** 对话消息的本地状态。 */
export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: Citation[];
  status?: string;
  pending?: boolean;
  error?: string;
  latency_ms?: number;
  followUp?: boolean;
  /** 该条回复使用的问答模式：grounded 归纳引用 / strict_quote 严格逐字 */
  answer_mode?: string | null;
  /** 本次回复实际使用的对话模型名称（仅当前会话内展示） */
  chat_model?: string | null;
}

/** 历史会话摘要。 */
export interface ChatSessionSummary {
  id: string;
  title: string;
  mode: string;
  created_at: string;
}

/** 后端返回的历史消息。 */
export interface StoredMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: Citation[] | null;
  rewritten_query?: string | null;
  answer_mode?: string | null;
  created_at: string;
}

/** 仪表盘聚合数据。 */
export interface DashboardSummary {
  assets: {
    projects: number;
    projects_by_status: { draft: number; archived: number; pending_review: number };
    files: number;
    chunks: number;
    storage_bytes: number;
  };
  review: { pending: number; oldest_waiting_hours: number | null };
  index: Record<"PENDING" | "PARSING" | "EMBEDDING" | "READY" | "FAILED" | "SKIPPED", number>;
  /** 近 7 天索引耗时与失败集合分布。 */
  indexing: {
    indexed_7d: number;
    avg_seconds: number;
    failed_projects: Array<{ project_id: string; project_name: string; count: number }>;
  };
  retrieval: {
    asked_7d: number;
    answered_7d: number;
    no_answer_rate: number;
    avg_latency_ms: number;
    sessions: number;
  };
}

/** 知识集合卡片。字段名沿用后端 projects 结构以保持兼容。 */
export interface ProjectCard {
  id: string;
  name: string;
  competition: string | null;
  year: number | null;
  track: string | null;
  summary: string | null;
  tags: string[];
  status: "pending_review" | "draft" | "archived";
  source: "ai_generated" | "manual";
  file_count: number;
  ready_count?: number;
  processing_count?: number;
  chunks_count?: number;
  locked_at: string | null;
  created_at: string | null;
  updated_at?: string | null;
}

/** 集合内单个文件。 */
export interface ProjectFile {
  id: string;
  file_name: string;
  relative_path: string;
  doc_type: "code" | "report" | "rule" | "ppt" | "other";
  language: string | null;
  file_size: number;
  index_status: "PENDING" | "PARSING" | "EMBEDDING" | "READY" | "FAILED" | "SKIPPED";
  error_msg: string | null;
  content_metrics: Record<string, number | string>;
  version_no: number;
  parent_file_id?: string | null;
  active_version: number | null;
  version_count?: number;
  related_files?: RelatedFile[];
  source_id?: string | null;
  pages_total?: number;
  pages_done?: number;
  chunks_count?: number;
  ocr_needed?: number;
  parse_engine?: string | null;
  job_status?: string | null;
  job_progress?: Record<string, number | string> | null;
  job_error?: string | null;
}

/** 文档与源码之间的互指文件。 */
export interface RelatedFile {
  id: string;
  chunk_id: string;
  excerpt: string;
  line: number | null;
  page: number | null;
  section: string;
  symbol: string | null;
  file_name: string;
  doc_type: "code" | "report" | "rule" | "ppt" | "other";
  relation: "源码" | "报告";
  confidence: number;
  reason?: string | null;
}

/** 同一来源路径的历史版本。 */
export interface FileVersion {
  id: string;
  file_name: string;
  relative_path: string;
  version_no: number;
  parent_file_id: string | null;
  index_status: string;
  file_size: number;
  sha256: string;
  uploader: string | null;
  graduated: boolean;
  mtime: string | null;
  lines: number | null;
  functions: number | null;
  pages: number | null;
  chunk_id: string | null;
  created_at: string | null;
}

/** 集合详情 = 卡片信息 + 文件清单。 */
export interface ProjectDetail extends ProjectCard {
  ocr_enabled: boolean;
  files: ProjectFile[];
}

/** 审核单摘要（列表用）。 */
export interface ReviewSummary {
  id: string;
  batch_id: string;
  status: "pending" | "approved" | "rejected";
  source_type: "web_upload" | "nas_scan" | "local_scan" | "s3_scan" | "db_scan";
  origin_path: string | null;
  user_note: string | null;
  file_count: number;
  summary: string;
  project_proposal: ProjectProposal | null;
  duplicate_count: number;
  similar_count: number;
  created_at: string;
}

/** AI 集合卡建议。 */
export interface ProjectProposal {
  name: string;
  competition?: string;
  year?: number | null;
  track?: string;
  summary?: string;
  tags?: string[];
}

/** 相似版本判定。 */
export interface SimilarVersion {
  relative_path: string;
  existing_file_id: string;
  existing_file_name: string;
  score: number;
  newer: "current" | "existing" | "equal" | "unknown";
  completeness: "current" | "existing" | "equal" | "unknown";
  current_lines: number;
  existing_lines: number;
}

/** 审核单里的问题项。 */
export interface SuggestionIssue {
  relative_path: string;
  reason: string;
}

/** 审核建议单完整内容（后端 JSONB 原样返回）。 */
export interface AiSuggestion {
  scan_group?: string;
  project_proposal?: ProjectProposal;
  /** 上传/扫描时指定的目标集合 id（旧记录可能没有） */
  target_project_id?: string | null;
  /** 该批次是否由默认直通入库自动批准 */
  auto_approved?: boolean;
  stats?: {
    file_count?: number;
    code_count?: number;
    report_count?: number;
    total_bytes?: number;
  };
  duplicates?: Array<{
    relative_path: string;
    existing_file_id: string | null;
    existing_file_name: string | null;
    existing_project_id: string | null;
    reason: string;
  }>;
  similar_versions?: SimilarVersion[];
  pairing_suggestions?: Array<{ project_id: string; project_name: string; score: number }>;
  issues?: SuggestionIssue[];
  files?: Array<{
    relative_path: string;
    file_name: string;
    doc_type: string;
    language: string | null;
    file_size: number;
    sha256: string;
    duplicate: boolean;
  }>;
  reject_reason?: string;
}

/** 审核单里的文件条目。 */
export interface ReviewFile {
  id: string;
  relative_path: string;
  file_name: string;
  doc_type: string;
  language: string | null;
  file_size: number;
  index_status: string;
  origin_archive: string | null;
}

/** 审核单详情。 */
export interface ReviewDetail {
  id: string;
  status: "pending" | "approved" | "rejected";
  user_note: string | null;
  ai_suggestion: AiSuggestion | null;
  batch: {
    id: string | null;
    source_type: string | null;
    origin_path: string | null;
    status: string | null;
  };
  files: ReviewFile[];
}

/** 批准入库结果。 */
export interface ApproveResult {
  project_id: string | null;
  project_name: string | null;
  approved_count: number;
  approved_file_ids: string[];
  skipped_count: number;
  duplicate_count: number;
  duplicates: AiSuggestion["duplicates"];
  queued?: number;
}

/* ------------------------------ 数据源与系统状态 ------------------------------ */

/** 数据源类型：NAS 只是本地目录的一种挂载方式。 */
export type SourceKind = "upload" | "local" | "s3" | "database";

/** 一个数据源。config 中的敏感字段已由后端脱敏。 */
export interface DataSource {
  id: string;
  name: string;
  kind: SourceKind;
  config: Record<string, unknown>;
  visibility: "public" | "restricted";
  enabled: boolean;
  builtin: boolean;
  group_strategy: "top_dir" | "single";
  /** 入库审核策略覆写：null 继承全局默认，true 人工审核，false 直通入库 */
  require_review?: boolean | null;
  /** 生效策略（后端计算）：true 人工审核，false 直通入库 */
  require_review_effective?: boolean;
  /** 全局默认 INGEST_REQUIRE_REVIEW */
  global_require_review?: boolean;
  status: string;
  last_scan_at: string | null;
  last_error: string | null;
  created_at: string | null;
  updated_at: string | null;
  /** 当前活跃扫描任务（列表接口附带，便于刷新后恢复进度显示）。 */
  active_scan_job?: ScanJobInfo | null;
}

/** 后台扫描任务状态。 */
export interface ScanJobInfo {
  id: string;
  source_id: string;
  status: "pending" | "running" | "done" | "failed" | "canceled";
  progress: Record<string, number | string>;
  result?: {
    created?: Array<ScanCreatedBatch>;
    message?: string;
  };
  error: string | null;
  attempts: number;
  created_at: string | null;
  started_at: string | null;
  finished_at: string | null;
}

/** 扫描入库产出的单个批次：直通模式带 auto_approved 与集合信息，人工审核模式等待处理。 */
export interface ScanCreatedBatch {
  batch_id: string;
  review_id?: string;
  origin_path: string;
  file_count: number;
  issue_count: number;
  project_id?: string | null;
  project_name?: string | null;
  auto_approved?: boolean;
}

/** 数据源扫描结果（异步模式带 job_id，同步模式带 created）。 */
export interface SourceScanResult {
  job_id?: string;
  status?: string;
  progress?: Record<string, number | string>;
  created: ScanCreatedBatch[];
  message: string;
}

/** 数据源连通性测试结果。 */
export interface SourceTestResult {
  ok: boolean;
  message: string;
  detail?: Record<string, unknown>;
}

/** 向量模型档案的覆盖率统计。 */
export interface EmbeddingCoverage {
  total: number;
  embedded: number;
  missing: number;
  percent: number;
}

/** 向量模型档案：支持后台补齐并平滑切换。 */
export interface EmbeddingProfileInfo {
  id: string;
  name: string;
  provider: string;
  base_url: string;
  model: string;
  dim: number;
  model_key: string;
  is_active: boolean;
  status: "ready" | "building" | "failed";
  last_error: string | null;
  has_api_key: boolean;
  coverage?: EmbeddingCoverage;
  created_at: string | null;
  updated_at: string | null;
  activated_at: string | null;
}

/** 新建向量模型档案入参。 */
export interface EmbeddingProfilePayload {
  name: string;
  provider: string;
  base_url: string;
  api_key: string;
  model: string;
  dim: number;
}

/** 切换向量模型接口返回。 */
export interface EmbeddingSwitchResult extends EmbeddingProfileInfo {
  switch_status: "already_active" | "activated" | "building";
  missing_chunks: number;
  queued_files: number;
  message: string;
}

/** 对话模型档案（脱敏，不含密钥）。 */
export interface ChatProfileInfo {
  id: string;
  name: string;
  provider: "mock" | "openai-compatible" | "openai" | "ollama" | string;
  base_url: string;
  model: string;
  temperature: number;
  max_tokens: number;
  reasoning_effort: string;
  is_default: boolean;
  enabled: boolean;
  has_api_key: boolean;
  created_at: string | null;
  updated_at: string | null;
}

/** 新建/修改对话模型档案入参。 */
export interface ChatProfilePayload {
  name?: string;
  provider?: string;
  base_url?: string;
  api_key?: string;
  model?: string;
  temperature?: number;
  max_tokens?: number;
  reasoning_effort?: string;
  enabled?: boolean;
  is_default?: boolean;
}

/** 系统状态：模型、向量库、任务队列。 */
export interface SystemStatus {
  ai: {
    embed: { provider: string; model: string; dim: number; model_key: string };
    chat: { provider: string; model: string };
    rerank: { provider: string; model: string };
    fallback_to_mock: boolean;
  };
  vector: {
    backend: string;
    mode: "pgvector" | "fallback";
    table: string | null;
    model: string;
    dim: number;
  };
  index_jobs: { pending: number; running: number; done: number; failed: number };
  scan_jobs?: { pending: number; running: number; done: number; failed: number };
  embedding?: {
    active: EmbeddingProfileInfo | null;
    profiles: EmbeddingProfileInfo[];
  };
  chat_profiles?: {
    active: ChatProfileInfo | null;
    profiles: ChatProfileInfo[];
  };
  sources: number;
  /** 入库与问答默认策略（旧版后端可能缺省）。 */
  ingest?: {
    require_review: boolean;
    default_answer_mode: "grounded" | "strict_quote";
  };
}

/** 工具注册表条目。 */
export interface ToolInfo {
  name: string;
  description: string;
  admin_only: boolean;
  allowed: boolean;
}

/* ------------------------------ 对比分析 ------------------------------ */

/** 对比表格的一行：一个维度在各集合上的取值。 */
export interface CompareRow {
  key: string;
  label: string;
  values: string[];
  /** 各集合取值是否不同，用于前端高亮差异行。 */
  diff: boolean;
  incomplete: boolean;
  sources: (ProjectCitation | null)[] | null;
}

/** 对比分析和专题规划均以可在预览中查到的连续原句定位。 */
export interface ProjectCitation extends Citation {
  project_id: string;
  file_name: string;
  line: number | null;
  symbol_name: string | null;
}

/** 单个集合的对比素材。 */
export interface CompareProject {
  id: string;
  name: string;
  competition: string | null;
  year: number | null;
  track: string | null;
  status: string;
  summary: string | null;
  tags: string[];
  created_at: string | null;
  file_total: number;
  chunk_total: number;
  languages: string[];
  key_files: string[];
}

/** 对比分析接口的完整返回值。 */
export interface CompareResult {
  projects: CompareProject[];
  rows: CompareRow[];
  /** 自动总结的差异点，一句话一条。 */
  differences: string[];
}

/* ------------------------------ 专题规划 ------------------------------ */

/** 知识库中与课题/需求相关的参考集合。 */
export interface StrategyProject {
  project_id: string;
  citation_index: number;
  name: string;
  year: number | null;
  track: string | null;
  score: number;
  reason: string;
}

/** 可复用代码或资料片段。 */
export interface StrategyReuse {
  project: string;
  project_id: string;
  citation_index: number;
  path: string;
  doc_type: string;
  symbol: string | null;
  line_range: string | null;
  chunk_id: string;
  snippet: string;
  score: number;
}

/** 历史风险与注意事项。 */
export interface StrategyPitfall {
  title: string;
  project_id: string;
  citation_index: number;
  detail: string;
  source: string | null;
}

/** 一份分组清单。 */
export interface StrategyChecklistGroup {
  title: string;
  items: string[];
}

/** 《专题规划 / 调研清单》完整结构。 */
export interface StrategyPlan {
  problem_summary: string;
  warnings: string[];
  similar_projects: StrategyProject[];
  reusable: StrategyReuse[];
  pitfalls: StrategyPitfall[];
  checklist: StrategyChecklistGroup[];
  citations: ProjectCitation[];
}
