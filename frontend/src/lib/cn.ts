/**
 * 类名拼接工具：过滤掉 false / null / undefined，避免页面里大量三元表达式。
 */
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
