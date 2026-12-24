"use client";

/**
 * 仪表盘：紧凑 KPI 概览条 + 两栏实用面板。
 *
 * 面板包含索引健康与失败重试、问答质量与近期趋势、当前模型与运行状态、
 * 数据源状态与近期入库集合快捷列表；默认直通入库模式下不再让待审队列独占版面。
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useCurrentUser } from "@/components/session-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, EmptyState, PageHeader } from "@/components/ui/card";
import { Alert, LoadingBlock, Spinner } from "@/components/ui/feedback";
import {
  IconArchive,
  IconArrowRight,
  IconChat,
  IconRefresh,
  IconReview,
  IconServer,
  IconSettings,
} from "@/components/ui/icons";
import {
  fetchDashboard,
  fetchSystemStatus,
  listProjects,
  listSources,
  reindexProject,
} from "@/lib/api";
import { PROJECT_STATUS_LABEL, formatRelative, sourceDisplayName } from "@/lib/format";
import type {
  DashboardSummary,
  DataSource,
  ProjectCard,
  SystemStatus,
} from "@/lib/types";

const KIND_LABEL: Record<string, string> = {
  upload: "本地上传",
  local: "本地目录",
  s3: "对象存储",
  database: "外部数据库",
};

export default function DashboardPage() {
  const { user } = useCurrentUser();
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [sources, setSources] = useState<DataSource[]>([]);
  const [projects, setProjects] = useState<ProjectCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyProject, setBusyProject] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [summaryData, statusData, sourceData, projectData] = await Promise.all([
        fetchDashboard(),
        fetchSystemStatus().catch(() => null),
        listSources().catch(() => [] as DataSource[]),
        listProjects({ limit: 500 }).catch(() => [] as ProjectCard[]),
      ]);
      setSummary(summaryData);
      setStatus(statusData);
      setSources(sourceData);
      setProjects(projectData);
    } catch (err) {
      setError(err instanceof Error ? err.message : "仪表盘读取失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function retryProject(projectId: string) {
    setBusyProject(projectId);
    setNotice(null);
    try {
      const result = await reindexProject(projectId);
      setNotice(result.message);
      await load();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "重试失败");
    } finally {
      setBusyProject(null);
    }
  }

  const recentProjects = useMemo(
    () =>
      [...projects]
        .sort((a, b) => {
          const at = new Date(a.updated_at ?? a.created_at ?? 0).getTime();
          const bt = new Date(b.updated_at ?? b.created_at ?? 0).getTime();
          return bt - at;
        })
        .slice(0, 5),
    [projects],
  );

  const activeChatModel =
    status?.chat_profiles?.active?.model || status?.ai.chat.model || "未配置";
  const activeChatProvider =
    status?.chat_profiles?.active?.provider || status?.ai.chat.provider || "—";
  const activeEmbed = status?.embedding?.active;
  const indexTotal = summary
    ? Object.values(summary.index).reduce((sum, value) => sum + value, 0)
    : 0;
  const readyCount = summary?.index.READY ?? 0;
  const readyRate = indexTotal ? Math.round((readyCount / indexTotal) * 100) : 0;
  const failedProjects = summary?.indexing.failed_projects ?? [];
  const enabledSources = sources.filter((item) => item.enabled).length;

  const kpis: Array<{ label: string; value: string; hint?: string }> = summary
    ? [
        {
          label: "知识集合",
          value: String(summary.assets.projects),
          hint: `整理中 ${summary.assets.projects_by_status.draft} · 已归档 ${summary.assets.projects_by_status.archived}`,
        },
        { label: "已入库文件", value: String(summary.assets.files), hint: "去重后的最新版本" },
        { label: "检索分块", value: String(summary.assets.chunks), hint: `可检索率 ${readyRate}%` },
        {
          label: "近 7 天提问",
          value: String(summary.retrieval.asked_7d),
          hint: `已完成回复 ${summary.retrieval.answered_7d}`,
        },
        {
          label: "拒答 / 无引用率",
          value: `${Math.round(summary.retrieval.no_answer_rate * 100)}%`,
          hint: `平均耗时 ${(summary.retrieval.avg_latency_ms / 1000).toFixed(1)}s`,
        },
        {
          label: "待人工审核",
          value: String(summary.review.pending),
          hint: status?.ingest?.require_review ? "人工审核模式" : "直通入库模式",
        },
      ]
    : [];

  return (
    <div className="page-wrap pb-12">
      <PageHeader
        kicker="OVERVIEW · 仪表盘"
        title="知识库总览"
        description="一屏查看索引健康、问答质量、当前模型与数据源状态，快速处理失败任务和最近入库的集合。"
        actions={
          <>
            <Link href="/chat">
              <Button size="sm">
                <IconChat size={14} />
                去提问
              </Button>
            </Link>
            <Button variant="ghost" size="sm" onClick={() => void load()} disabled={loading}>
              <IconRefresh size={14} />
              刷新
            </Button>
          </>
        }
      />

      {error ? <Alert tone="danger" className="mb-3">{error}</Alert> : null}
      {notice ? <Alert tone="info" className="mb-3">{notice}</Alert> : null}
      {loading && !summary ? <LoadingBlock label="正在汇总运行状态" /> : null}

      {summary ? (
        <>
          {/* 紧凑 KPI 概览条 */}
          <div className="mb-3.5 grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-6">
            {kpis.map((item) => (
              <Card key={item.label} className="px-3.5 py-3">
                <div className="text-[12px] font-medium text-ink3">{item.label}</div>
                <div className="tnum mt-1 text-[24px] font-semibold leading-none text-ink">{item.value}</div>
                {item.hint ? <div className="mt-1.5 truncate text-[11.5px] text-ink3">{item.hint}</div> : null}
              </Card>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            {/* 左栏：索引健康 + 问答趋势 */}
            <div className="flex flex-col gap-4 xl:col-span-7">
              <Card>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[12px] font-medium text-ink3">INDEX HEALTH</div>
                    <h2 className="mt-0.5 text-[15px] font-semibold text-ink">索引健康与失败重试</h2>
                  </div>
                  <Badge tone={summary.index.FAILED > 0 ? "danger" : "ok"}>
                    {summary.index.FAILED > 0 ? `${summary.index.FAILED} 个失败` : "运行良好"}
                  </Badge>
                </div>

                <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-surface2">
                  {(
                    [
                      ["READY", "bg-ok"],
                      ["PARSING", "bg-accent"],
                      ["EMBEDDING", "bg-warn"],
                      ["PENDING", "bg-ink3"],
                      ["FAILED", "bg-danger"],
                      ["SKIPPED", "bg-line2"],
                    ] as const
                  ).map(([key, color]) =>
                    summary.index[key] > 0 ? (
                      <div
                        key={key}
                        className={color}
                        style={{ width: `${(summary.index[key] / Math.max(1, indexTotal)) * 100}%` }}
                        title={`${key}: ${summary.index[key]}`}
                      />
                    ) : null,
                  )}
                </div>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink2">
                  <span>可检索 <b className="tnum font-semibold text-ink">{summary.index.READY}</b></span>
                  <span>处理中 <b className="tnum font-semibold text-ink">{summary.index.PENDING + summary.index.PARSING + summary.index.EMBEDDING}</b></span>
                  <span>失败 <b className="tnum font-semibold text-ink">{summary.index.FAILED}</b></span>
                  <span>可检索率 <b className="tnum font-semibold text-ink">{readyRate}%</b></span>
                </div>

                {failedProjects.length > 0 ? (
                  <div className="mt-3 divide-y divide-line rounded-[9px] border border-line">
                    {failedProjects.slice(0, 4).map((item) => (
                      <div key={item.project_id} className="flex items-center justify-between gap-2 px-3 py-2">
                        <div className="min-w-0">
                          <Link href={`/archive/${item.project_id}`} className="block truncate text-[12.5px] font-medium text-ink hover:text-accent">
                            {item.project_name}
                          </Link>
                          <span className="text-[11.5px] text-danger">{item.count} 个文件索引失败</span>
                        </div>
                        {user.role === "admin" ? (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busyProject === item.project_id}
                            onClick={() => void retryProject(item.project_id)}
                          >
                            {busyProject === item.project_id ? <Spinner size={12} /> : null}
                            重试
                          </Button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 text-[12.5px] text-ink3">当前无失败文件，索引队列平稳。</p>
                )}
                <div
                  className="meta-mono mt-2.5"
                  title="当前队列状态来自后台索引任务；历史失败作业是 index_jobs 表累计记录，不代表当前失败文件数"
                >
                  当前队列：排队 {status?.index_jobs.pending ?? "—"} · 运行 {status?.index_jobs.running ?? "—"} · 历史失败作业 {status?.index_jobs.failed ?? "—"}
                </div>
              </Card>

              <Card>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[12px] font-medium text-ink3">QA QUALITY</div>
                    <h2 className="mt-0.5 text-[15px] font-semibold text-ink">问答质量与近期趋势</h2>
                  </div>
                  <Link href="/chat" className="text-[12px] text-accent hover:underline">
                    去提问 →
                  </Link>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <div className="rounded-[9px] border border-line bg-surface2/40 px-3 py-2.5">
                    <div className="text-[12px] font-medium text-ink3">近 7 天提问</div>
                    <div className="tnum text-[20px] font-semibold text-ink">{summary.retrieval.asked_7d}</div>
                  </div>
                  <div
                    className="rounded-[9px] border border-line bg-surface2/40 px-3 py-2.5"
                    title="已完成回复 = 带引用回答 + 无依据拒答"
                  >
                    <div className="text-[12px] font-medium text-ink3">已完成回复</div>
                    <div className="tnum text-[20px] font-semibold text-ink">{summary.retrieval.answered_7d}</div>
                  </div>
                  <div
                    className="rounded-[9px] border border-line bg-surface2/40 px-3 py-2.5"
                    title="拒答或未生成引用回答占已完成回复的比例"
                  >
                    <div className="text-[12px] font-medium text-ink3">拒答 / 无引用率</div>
                    <div className="tnum text-[20px] font-semibold text-ink">{Math.round(summary.retrieval.no_answer_rate * 100)}%</div>
                  </div>
                  <div className="rounded-[9px] border border-line bg-surface2/40 px-3 py-2.5">
                    <div className="text-[12px] font-medium text-ink3">平均耗时</div>
                    <div className="tnum text-[20px] font-semibold text-ink">{(summary.retrieval.avg_latency_ms / 1000).toFixed(1)}s</div>
                  </div>
                </div>
                <p className="mt-2.5 text-[11.5px] leading-relaxed text-ink3">
                  说明：已完成回复包含带引用回答与拒答；拒答 / 无引用率按已完成回复统计。
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-[12px] text-ink2">
                  <span>近 7 天新索引 <b className="tnum text-ink">{summary.indexing.indexed_7d}</b> 个文件</span>
                  <span>平均索引耗时 <b className="tnum text-ink">{summary.indexing.avg_seconds.toFixed(1)}s</b></span>
                  <span>累计会话 <b className="tnum text-ink">{summary.retrieval.sessions}</b></span>
                </div>
              </Card>
            </div>

            {/* 右栏：当前模型与系统状态 + 数据源与近期集合 */}
            <div className="flex flex-col gap-4 xl:col-span-5">
              <Card>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[12px] font-medium text-ink3">MODELS & SYSTEM</div>
                    <h2 className="mt-0.5 text-[15px] font-semibold text-ink">当前模型与系统运行状态</h2>
                  </div>
                  <Link href="/models" className="inline-flex items-center gap-1 text-[12px] text-accent hover:underline">
                    <IconSettings size={13} />
                    模型设置
                  </Link>
                </div>
                <div className="mt-3 divide-y divide-line text-[12.5px]">
                  <div className="flex items-start justify-between gap-3 py-2">
                    <span className="text-ink3">对话模型</span>
                    <span className="min-w-0 text-right">
                      <span className="block truncate font-medium text-ink">{activeChatModel}</span>
                      <span className="meta-mono">{activeChatProvider}</span>
                    </span>
                  </div>
                  <div className="flex items-start justify-between gap-3 py-2">
                    <span className="text-ink3">本地向量模型</span>
                    <span className="min-w-0 text-right">
                      <span className="block truncate font-medium text-ink">
                        {activeEmbed?.model || status?.ai.embed.model || "—"}
                      </span>
                      <span className="meta-mono">
                        {activeEmbed?.dim ?? status?.ai.embed.dim ?? 1024} 维 · {activeEmbed?.provider || status?.ai.embed.provider || "—"}
                      </span>
                    </span>
                  </div>
                  <div className="flex items-start justify-between gap-3 py-2">
                    <span className="text-ink3">重排模型</span>
                    <span className="min-w-0 text-right">
                      <span className="block truncate font-medium text-ink">{status?.ai.rerank.model || "—"}</span>
                      <span className="meta-mono">{status?.ai.rerank.provider || "—"}</span>
                    </span>
                  </div>
                  <div className="flex items-start justify-between gap-3 py-2">
                    <span className="text-ink3">入库策略</span>
                    <span className="text-right font-medium text-ink">
                      {status?.ingest?.require_review ? "默认人工审核" : "默认直通入库"}
                      <span className="meta-mono block">
                        默认问答 {status?.ingest?.default_answer_mode === "strict_quote" ? "严格逐字" : "归纳引用"}
                      </span>
                    </span>
                  </div>
                  <div className="flex items-start justify-between gap-3 py-2">
                    <span className="text-ink3">向量库</span>
                    <span className="min-w-0 text-right">
                      <span className="block font-medium text-ink">{status?.vector.backend || "—"}</span>
                      <span className="meta-mono">{status?.vector.mode || "—"} · {status?.vector.dim ?? "—"} 维</span>
                    </span>
                  </div>
                </div>
              </Card>

              <Card>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[12px] font-medium text-ink3">SOURCES & RECENT</div>
                    <h2 className="mt-0.5 text-[15px] font-semibold text-ink">数据源状态与近期入库</h2>
                  </div>
                  <Link href="/sources" className="inline-flex items-center gap-1 text-[12px] text-accent hover:underline">
                    <IconServer size={13} />
                    数据源
                  </Link>
                </div>

                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {sources.slice(0, 4).map((source) => (
                    <span
                      key={source.id}
                      className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface2/50 px-2.5 py-1 text-[11.5px] text-ink2"
                    >
                      <span className={source.enabled ? "h-1.5 w-1.5 rounded-full bg-ok" : "h-1.5 w-1.5 rounded-full bg-ink3"} />
                      <span className="max-w-[140px] truncate">
                        {sourceDisplayName(source.name, source.kind)}
                      </span>
                      <span className="text-ink3">{KIND_LABEL[source.kind] ?? source.kind}</span>
                    </span>
                  ))}
                  {sources.length === 0 ? <span className="text-[12px] text-ink3">暂无数据源</span> : null}
                </div>
                <div className="mt-1.5 text-[11.5px] text-ink3">
                  已启用 {enabledSources} / {sources.length} 个数据源
                </div>

                <div className="mt-3 divide-y divide-line rounded-[9px] border border-line">
                  {recentProjects.map((project) => (
                    <div key={project.id} className="flex items-center justify-between gap-2 px-3 py-2">
                      <div className="min-w-0">
                        <Link href={`/archive/${project.id}`} className="block truncate text-[12.5px] font-medium text-ink hover:text-accent">
                          {project.name}
                        </Link>
                        <div className="mt-0.5 flex items-center gap-2 text-[11px] text-ink3">
                          <span>{project.file_count} 文件</span>
                          <span>{PROJECT_STATUS_LABEL[project.status] ?? project.status}</span>
                          <span>{formatRelative(project.updated_at ?? project.created_at)}</span>
                        </div>
                      </div>
                      <Link
                        href={`/chat?project_id=${project.id}`}
                        title="就这个集合提问"
                        className="shrink-0 rounded-[7px] border border-line px-2 py-1 text-[11.5px] text-ink2 transition-colors hover:border-accent/40 hover:bg-accent-soft hover:text-accent"
                      >
                        提问
                      </Link>
                    </div>
                  ))}
                  {recentProjects.length === 0 ? (
                    <div className="px-3 py-6 text-center text-[12px] text-ink3">
                      <EmptyState title="暂无集合" description="上传文档后，最近入库的集合会显示在这里。" />
                    </div>
                  ) : null}
                </div>

                <div className="mt-3 flex flex-wrap gap-1.5">
                  <Link href="/archive" className="inline-flex items-center gap-1 rounded-[8px] border border-line px-2.5 py-1.5 text-[12px] text-ink2 transition-colors hover:border-line2 hover:text-ink">
                    <IconArchive size={13} />
                    全部集合
                    <IconArrowRight size={12} />
                  </Link>
                  {user.role === "admin" ? (
                    <Link href="/review" className="inline-flex items-center gap-1 rounded-[8px] border border-line px-2.5 py-1.5 text-[12px] text-ink2 transition-colors hover:border-line2 hover:text-ink">
                      <IconReview size={13} />
                      入库审核
                      <IconArrowRight size={12} />
                    </Link>
                  ) : null}
                </div>
              </Card>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
