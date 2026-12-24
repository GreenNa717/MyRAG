"use client";

/**
 * 仪表盘。
 *
 * 四块内容全部来自 /api/dashboard/summary：
 *   01 资产总览、02 入库审核队列、03 索引健康、04 检索质量。
 * 页面只做展示与刷新，不在前端做二次统计。
 */

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { useCurrentUser } from "@/components/session-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardTitle, PageHeader } from "@/components/ui/card";
import { Alert, LoadingBlock } from "@/components/ui/feedback";
import { IconRefresh } from "@/components/ui/icons";
import { fetchDashboard, reindexProject } from "@/lib/api";
import { formatBytes, formatMs, formatPercent } from "@/lib/format";
import type { DashboardSummary } from "@/lib/types";

/** 单个指标块：等宽角标 + 衬线大数字，整体居中。 */
function Metric({
  label,
  value,
  unit,
  hint,
}: {
  label: string;
  value: string;
  unit?: string;
  hint?: string;
}) {
  return (
    <div className="flex flex-col items-center gap-1 text-center">
      <span className="label-mono">{label}</span>
      <span className="font-serif text-[26px] font-semibold leading-none text-ink">
        {value}
        {unit ? <span className="ml-1 font-mono text-[11px] font-normal text-ink3">{unit}</span> : null}
      </span>
      {hint ? <span className="font-mono text-[10px] text-ink3">{hint}</span> : null}
    </div>
  );
}

/** 细进度条，宽度由百分比决定。 */
function Meter({
  ratio,
  tone = "accent",
}: {
  ratio: number;
  tone?: "accent" | "ok" | "warn" | "danger" | "info";
}) {
  const safeRatio = Math.max(0, Math.min(1, ratio));
  const colorClass = {
    accent: "bg-accent",
    ok: "bg-ok",
    warn: "bg-warn",
    danger: "bg-danger",
    info: "bg-info",
  }[tone];

  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface2">
      <div
        className={`h-full rounded-full ${colorClass} transition-[width] duration-200`}
        style={{ width: `${safeRatio * 100}%` }}
      />
    </div>
  );
}

/** 索引状态一行的展示配置。 */
const INDEX_ROWS: Array<{
  key: keyof DashboardSummary["index"];
  label: string;
  tone: "ok" | "info" | "warn" | "danger" | "neutral";
}> = [
  { key: "READY", label: "可检索", tone: "ok" },
  { key: "EMBEDDING", label: "向量化", tone: "info" },
  { key: "PARSING", label: "解析中", tone: "info" },
  { key: "PENDING", label: "待处理", tone: "warn" },
  { key: "FAILED", label: "失败", tone: "danger" },
  { key: "SKIPPED", label: "已跳过", tone: "neutral" },
];

export default function DashboardPage() {
  const router = useRouter();
  const { user } = useCurrentUser();
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** 正在重跑索引的项目 id，用于禁用按钮。 */
  const [retrying, setRetrying] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /** 拉取聚合数据；刷新按钮与首次进入共用。 */
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await fetchDashboard());
    } catch (err) {
      setError(err instanceof Error ? err.message : "仪表盘数据读取失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** 对某个项目一键重跑索引。 */
  async function retryIndex(projectId: string) {
    setRetrying(projectId);
    setError(null);
    setNotice(null);
    try {
      const result = await reindexProject(projectId);
      setNotice(result.message);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "重跑索引失败");
    } finally {
      setRetrying(null);
    }
  }

  const totalFiles = data?.assets.files ?? 0;
  const ready = data?.index.READY ?? 0;
  const failed = data?.index.FAILED ?? 0;

  return (
    <div className="page-wrap pb-16">
      <PageHeader
        kicker="DASHBOARD · 实时聚合"
        title="知识库总览"
        description="资产、入库审核、索引与问答质量，四个角度看清知识库的运转情况。"
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
              <IconRefresh size={14} />
              刷新
            </Button>
            <Button size="sm" onClick={() => router.push("/chat")}>
              去提问
            </Button>
          </>
        }
      />

      {loading && !data ? <LoadingBlock label="正在汇总数据" /> : null}
      {error ? (
        <Alert tone="danger" className="mx-auto max-w-[560px]">
          {error}
        </Alert>
      ) : null}
      {notice ? (
        <Alert tone="ok" className="mx-auto mb-4 max-w-[560px]">
          {notice}
        </Alert>
      ) : null}

      {data ? (
        <>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {/* 01 资产总览 */}
            <Card className="p-6">
              <CardTitle label="01 · ASSETS" title="资产总览" align="center" />
              <div className="mt-6 grid grid-cols-2 gap-y-6">
                <Metric label="知识集合" value={String(data.assets.projects)} unit="个" />
                <Metric label="文件资产" value={String(data.assets.files)} unit="份" />
                <Metric label="检索分块" value={String(data.assets.chunks)} unit="块" />
                <Metric label="占用空间" value={formatBytes(data.assets.storage_bytes)} />
              </div>
              <div className="hairline mt-6 flex flex-wrap items-center justify-center gap-2 pt-4">
                <Badge tone="info">整理中 {data.assets.projects_by_status.draft}</Badge>
                <Badge>已归档 {data.assets.projects_by_status.archived}</Badge>
                <Badge tone="warn">待审核 {data.assets.projects_by_status.pending_review}</Badge>
              </div>
            </Card>

            {/* 02 待审队列 */}
            <Card className="p-6">
              <CardTitle label="02 · REVIEW QUEUE" title="待审队列" align="center" />
              <div className="mt-7 flex flex-col items-center gap-2 text-center">
                <span className="font-serif text-[46px] font-semibold leading-none text-ink">
                  {data.review.pending}
                </span>
                <span className="label-mono">条待审建议单</span>
                <p className="mt-2 max-w-[300px] text-[12.5px] leading-relaxed text-ink2">
                  {data.review.pending === 0
                    ? "队列已清空，数据源与网页投递的批次都已处理。"
                    : data.review.oldest_waiting_hours !== null
                      ? `最久的一条已等待 ${data.review.oldest_waiting_hours} 小时，建议尽快处理。`
                      : "有新批次等待确认入库。"}
                </p>
              </div>
              <div className="mt-7 flex justify-center">
                {user.role === "admin" ? (
                  <Button variant="outline" size="sm" onClick={() => router.push("/review")}>
                    去入库审核
                  </Button>
                ) : (
                  <span className="label-mono">审核由管理员处理</span>
                )}
              </div>
            </Card>

            {/* 03 索引健康 */}
            <Card className="p-6">
              <CardTitle
                label="03 · INDEX HEALTH"
                title="索引健康"
                align="center"
                right={<Badge tone={failed > 0 ? "danger" : "ok"}>{failed > 0 ? `失败 ${failed}` : "正常"}</Badge>}
              />
              <div className="mt-6 flex flex-col items-center gap-2 text-center">
                <span className="font-serif text-[30px] font-semibold leading-none text-ink">
                  {formatPercent(totalFiles ? ready / totalFiles : 0, 0)}
                </span>
                <span className="label-mono">文件可检索比例</span>
                <div className="mt-1 w-full max-w-[320px]">
                  <Meter ratio={totalFiles ? ready / totalFiles : 0} tone="ok" />
                </div>
              </div>
              <div className="mt-6 flex flex-col gap-2.5">
                {INDEX_ROWS.filter((row) => row.key === "READY" || (data.index[row.key] ?? 0) > 0).map(
                  (row) => {
                    const count = data.index[row.key] ?? 0;
                    const ratio = totalFiles ? count / totalFiles : 0;
                    return (
                      <div key={row.key} className="flex items-center gap-3">
                        <span className="w-[52px] font-mono text-[10.5px] text-ink3">{row.label}</span>
                        <div className="flex-1">
                          <Meter ratio={ratio} tone={row.tone === "neutral" ? "accent" : row.tone} />
                        </div>
                        <span className="w-[36px] text-right font-mono text-[11px] text-ink2">{count}</span>
                      </div>
                    );
                  },
                )}
              </div>
              {failed > 0 ? (
                <div className="mt-4 flex flex-col gap-2 border-t border-line pt-4">
                  <p className="text-center text-[11.5px] leading-relaxed text-danger">
                    有 {failed} 个文件索引失败，可在这里直接重跑。
                  </p>
                  {data.indexing.failed_projects.map((item) => (
                    <div
                      key={item.project_id}
                      className="flex items-center justify-between gap-3 rounded-[8px] bg-surface2 px-3 py-2"
                    >
                      <span className="min-w-0 flex-1 truncate text-left text-[12px] text-ink2">
                        {item.project_name}
                        <span className="ml-2 font-mono text-[10.5px] text-danger">{item.count} 个</span>
                      </span>
                      {user.role === "admin" ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={retrying === item.project_id}
                          onClick={() => void retryIndex(item.project_id)}
                        >
                          {retrying === item.project_id ? "排队中…" : "重试"}
                        </Button>
                      ) : (
                        <span className="label-mono shrink-0">联系管理员</span>
                      )}
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="hairline mt-4 flex flex-wrap items-center justify-center gap-2 pt-4">
                <span className="label-mono">近 7 天索引 {data.indexing.indexed_7d} 个文件</span>
                <span className="label-mono">·</span>
                <span className="label-mono">
                  平均耗时 {data.indexing.avg_seconds > 0 ? `${data.indexing.avg_seconds}s` : "—"}
                </span>
              </div>
            </Card>

            {/* 04 检索质量 */}
            <Card className="p-6">
              <CardTitle label="04 · RETRIEVAL · 近 7 天" title="问答与引用" align="center" />
              <div className="mt-6 grid grid-cols-2 gap-y-6">
                <Metric label="提问次数" value={String(data.retrieval.asked_7d)} unit="次" />
                <Metric label="已完成回复" value={String(data.retrieval.answered_7d)} unit="次" />
                <Metric
                  label="无引用率"
                  value={data.retrieval.answered_7d ? formatPercent(data.retrieval.no_answer_rate, 1) : "暂无"}
                  hint="含拒答和澄清，不能据此判断回答对错"
                />
                <Metric
                  label="平均首字"
                  value={data.retrieval.answered_7d ? formatMs(data.retrieval.avg_latency_ms) : "暂无"}
                  hint="从提问到第一个字"
                />
              </div>
              <div className="hairline mt-6 flex items-center justify-center gap-3 pt-4">
                <span className="label-mono">累计会话 {data.retrieval.sessions}</span>
                <span className="label-mono">·</span>
                <span className="label-mono">窗口 7 DAYS</span>
              </div>
            </Card>
          </div>

          <p className="mt-8 text-center font-mono text-[10.5px] leading-relaxed text-ink3">
            数据由 PostgreSQL 实时聚合 · 点击刷新即更新
          </p>
        </>
      ) : null}
    </div>
  );
}
