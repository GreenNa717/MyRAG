"use client";

/**
 * 多项目对比页。
 *
 * 交互：从档案馆里勾选 2~3 个项目 → 后端返回「维度行 + 差异点」→ 前端渲染表格。
 * 表格行完全由后端 `rows` 驱动，后续新增对比维度不需要改这一页。
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import { Badge, projectTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, EmptyState, PageHeader } from "@/components/ui/card";
import { Alert, LoadingBlock } from "@/components/ui/feedback";
import { IconCompare, IconRefresh } from "@/components/ui/icons";
import { compareProjects, listProjects } from "@/lib/api";
import { cn } from "@/lib/cn";
import { PROJECT_STATUS_LABEL, truncate } from "@/lib/format";
import type { CompareResult, ProjectCard } from "@/lib/types";

/** 对比数量的上下限，与后端保持一致。 */
const MIN_PICK = 2;
const MAX_PICK = 3;

export default function ComparePage() {
  const [projects, setProjects] = useState<ProjectCard[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [result, setResult] = useState<CompareResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [comparing, setComparing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** 拉取可选项目列表。 */
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setProjects(await listProjects({ limit: 500 }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "项目列表读取失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** 勾选 / 取消勾选，超过上限时不再追加。 */
  function toggle(projectId: string) {
    setPicked((prev) => {
      if (prev.includes(projectId)) return prev.filter((item) => item !== projectId);
      if (prev.length >= MAX_PICK) return prev;
      return [...prev, projectId];
    });
    setResult(null);
  }

  /** 执行对比。 */
  async function runCompare() {
    if (picked.length < MIN_PICK) {
      setError("至少选择 2 个项目");
      return;
    }
    setComparing(true);
    setError(null);
    try {
      setResult(await compareProjects(picked));
    } catch (err) {
      setError(err instanceof Error ? err.message : "对比失败");
    } finally {
      setComparing(false);
    }
  }

  /** 按勾选顺序排出参与对比的项目，保证表头顺序与用户选择一致。 */
  const pickedProjects = useMemo(
    () =>
      picked
        .map((id) => projects.find((project) => project.id === id))
        .filter((project): project is ProjectCard => Boolean(project)),
    [picked, projects],
  );

  return (
    <div className="page-wrap pb-16">
      <PageHeader
        kicker="COMPARE · 横向对比"
        title="项目对比"
        description="挑 2~3 个往届项目，把年份、技术标签、资料构成与关键文件放在一张表里看。"
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
              <IconRefresh size={14} />
              刷新列表
            </Button>
            <Button size="sm" onClick={() => void runCompare()} disabled={comparing || picked.length < MIN_PICK}>
              <IconCompare size={14} />
              {comparing ? "对比中…" : `开始对比（${picked.length}/${MAX_PICK}）`}
            </Button>
          </>
        }
      />

      {error ? <Alert tone="danger" className="mb-4">{error}</Alert> : null}

      {loading && projects.length === 0 ? <LoadingBlock label="正在读取项目" /> : null}

      {!loading && projects.length === 0 ? (
        <Card>
          <EmptyState
            title="还没有可对比的项目"
            description="等管理员在审核台批准第一批资料后，这里就会出现项目卡片。"
          />
        </Card>
      ) : null}

      {projects.length > 0 ? (
        <Card>
          <div className="flex flex-col items-center gap-1 text-center">
            <div className="label-mono">STEP 01 · 选择项目</div>
            <h2 className="font-serif text-[16px] font-semibold text-ink">
              已选 {picked.length} / {MAX_PICK}
            </h2>
            <p className="text-[12px] text-ink3">点一下选中，再点一下取消；顺序即表格列顺序。</p>
          </div>

          <div className="mt-5 flex flex-wrap justify-center gap-2">
            {projects.map((project) => {
              const active = picked.includes(project.id);
              return (
                <button
                  key={project.id}
                  type="button"
                  onClick={() => toggle(project.id)}
                  className={cn(
                    "flex max-w-full items-center gap-2 rounded-full border px-3 py-1.5 text-[12.5px] transition-colors duration-150",
                    active
                      ? "border-accent/60 bg-accent-soft text-ink"
                      : "border-line bg-surface text-ink2 hover:border-line2 hover:text-ink",
                  )}
                >
                  <span className="font-mono text-[10px] text-ink3">{project.year ?? "----"}</span>
                  <span className="truncate">{truncate(project.name, 22)}</span>
                  <Badge tone={projectTone(project.status)}>
                    {PROJECT_STATUS_LABEL[project.status] ?? project.status}
                  </Badge>
                </button>
              );
            })}
          </div>
        </Card>
      ) : null}

      {/* 对比结果 */}
      {comparing ? <LoadingBlock label="正在对齐两个项目的资料" /> : null}

      {result ? (
        <>
          <Card className="mt-4 overflow-x-auto">
            <div className="label-mono text-center">STEP 02 · 对比表</div>
            <table className="mt-4 w-full min-w-[640px] border-collapse text-[12.5px]">
              <thead>
                <tr>
                  <th className="w-[110px] border-b border-line px-3 py-2 text-left font-mono text-[10.5px] font-normal tracking-wide text-ink3">
                    维度
                  </th>
                  {result.projects.map((project) => (
                    <th
                      key={project.id}
                      className="border-b border-line px-3 py-2 text-center font-serif text-[13.5px] font-semibold text-ink"
                    >
                      {project.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row) => (
                  <tr
                    key={row.key}
                    className={cn(row.diff ? "bg-surface2/60" : "bg-transparent")}
                  >
                    <th
                      className={cn(
                        "border-b border-line px-3 py-2.5 text-left align-top font-normal",
                        row.diff ? "text-ink" : "text-ink2",
                      )}
                    >
                      <span className="flex items-center gap-1.5">
                        {row.label}
                        {row.diff ? <span className="h-1 w-1 rounded-full bg-accent" title="存在差异" /> : null}
                      </span>
                    </th>
                    {row.values.map((value, index) => (
                      <td
                        key={index}
                        className="whitespace-pre-wrap break-words border-b border-line px-3 py-2.5 text-center align-top leading-relaxed text-ink2"
                      >
                        {value}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-4 text-center font-mono text-[10.5px] text-ink3">
              带点的行表示各项目存在差异 · 共 {result.projects.length} 个项目
            </p>
          </Card>

          <Card className="mt-4">
            <div className="label-mono text-center">STEP 03 · 差异点</div>
            <ul className="mt-4 flex flex-col gap-2.5">
              {result.differences.map((item, index) => (
                <li
                  key={index}
                  className="flex items-start gap-2 rounded-[10px] bg-surface2 px-4 py-3 text-[12.5px] leading-relaxed text-ink2"
                >
                  <span className="mt-[2px] shrink-0 font-mono text-[10px] text-accent">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </Card>
        </>
      ) : null}

      {pickedProjects.length > 0 && !result ? (
        <p className="mt-6 text-center font-mono text-[10.5px] text-ink3">
          候选中：{pickedProjects.map((project) => project.name).join(" / ")}
        </p>
      ) : null}
    </div>
  );
}
