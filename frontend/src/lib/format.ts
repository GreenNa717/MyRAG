/**
 * 展示层格式化工具。
 *
 * 统一数字、时间、体积与状态标签的写法，避免各页面各写一套。
 */

/** 文件体积：1.2 KB / 3.4 MB。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 100 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

/** 日期时间：2026-12-21 21:44。 */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** 相对时间：刚刚 / 12 分钟前 / 3 小时前 / 2 天前 / 具体日期。 */
export function formatRelative(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const diffMs = Date.now() - date.getTime();
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;

  if (diffMs < minute) return "刚刚";
  if (diffMs < hour) return `${Math.floor(diffMs / minute)} 分钟前`;
  if (diffMs < day) return `${Math.floor(diffMs / hour)} 小时前`;
  if (diffMs < 7 * day) return `${Math.floor(diffMs / day)} 天前`;
  return formatDateTime(iso).slice(0, 10);
}

/** 耗时：14 ms / 1.2 s。 */
export function formatMs(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

/** 百分比：0.917 → 91.7%。 */
export function formatPercent(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(digits)}%`;
}

/** 文档类型中文名。 */
export const DOC_TYPE_LABEL: Record<string, string> = {
  code: "源码",
  report: "文档/报告",
  rule: "规范/说明",
  ppt: "演示",
  other: "其他",
};

/** 索引状态中文名。 */
export const INDEX_STATUS_LABEL: Record<string, string> = {
  PENDING: "待处理",
  PARSING: "解析中",
  EMBEDDING: "向量化",
  READY: "可检索",
  FAILED: "失败",
  SKIPPED: "已跳过",
};

/** 集合状态中文名。 */
export const PROJECT_STATUS_LABEL: Record<string, string> = {
  pending_review: "待审核",
  draft: "整理中",
  archived: "已归档",
};

/** 审核单状态中文名。 */
export const REVIEW_STATUS_LABEL: Record<string, string> = {
  pending: "待审核",
  approved: "已批准",
  rejected: "已退回",
};

/** 会话模式中文名。 */
export const CHAT_MODE_LABEL: Record<string, string> = {
  qa: "问答",
  compare: "对比分析",
  strategy: "专题规划",
};

/** 问答风格中文名：默认归纳引用，可切严格逐字。 */
export const ANSWER_MODE_LABEL: Record<string, string> = {
  grounded: "归纳引用",
  strict_quote: "严格逐字",
};

/** 内置上传数据源展示名：兼容旧库遗留的「网页投递」名称，统一中性展示。 */
export function sourceDisplayName(name: string, kind?: string): string {
  if (kind === "upload" && (name === "网页投递" || !name)) return "本地上传";
  return name;
}

/** 截断过长文本，保留完整语义的单位为字符。 */
export function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}…`;
}
