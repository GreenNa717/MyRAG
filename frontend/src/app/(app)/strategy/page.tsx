"use client";

/**
 * 备赛军师页。
 *
 * 输入一段新赛题（粘贴文字或上传文件），输出《备赛开局清单》：
 * 相似项目 → 可复用片段 → 避坑指南 → 分阶段清单。
 * 所有引用都带 chunk_id，点击可直接看原文，和问答页共用同一套预览弹窗。
 */

import { useRef, useState } from "react";

import { CitationPreview } from "@/components/chat/citation-preview";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardTitle, EmptyState, PageHeader } from "@/components/ui/card";
import { Alert, LoadingBlock } from "@/components/ui/feedback";
import { Textarea } from "@/components/ui/form";
import { IconCompass, IconFile, IconUpload } from "@/components/ui/icons";
import { planStrategy, planStrategyFromFile } from "@/lib/api";
import { formatPercent } from "@/lib/format";
import type { StrategyPlan } from "@/lib/types";

/** 一键填入的示例赛题，方便首次体验。 */
const SAMPLE = `2026 年省赛 A 题：智慧校园能耗调度平台
给定全校 30 栋楼宇过去一年的用电数据，要求：
1. 预测未来 24 小时的用电曲线，误差需低于 8%；
2. 在不超过总功率上限的前提下给出空调与照明的最优调度方案；
3. 输出可视化看板与调度前后能耗对比报告；
4. 提交完整源码、技术报告与答辩 PPT。`;

export default function StrategyPage() {
  const [problem, setProblem] = useState("");
  const [plan, setPlan] = useState<StrategyPlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewChunkId, setPreviewChunkId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  /** 粘贴文本生成清单。 */
  async function handlePlan() {
    if (problem.trim().length < 10) {
      setError("至少粘贴一段赛题描述（10 字以上）");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      setPlan(await planStrategy(problem.trim()));
    } catch (err) {
      setError(err instanceof Error ? err.message : "生成失败");
    } finally {
      setLoading(false);
    }
  }

  /** 上传赛题文件生成清单。文件只读解析，不进入审核队列。 */
  async function handleFile(file: File | null) {
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      setPlan(await planStrategyFromFile(file));
    } catch (err) {
      setError(err instanceof Error ? err.message : "文件解析失败");
    } finally {
      setUploading(false);
    }
  }

  const busy = loading || uploading;

  return (
    <div className="page-wrap pb-16">
      <PageHeader
        kicker="STRATEGY · 备赛军师"
        title="新赛题，先出开局清单"
        description="把赛题丢进来，军师会从往届资料里找出最相似的方案、能直接复用的代码，以及当年踩过的坑。"
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => setProblem(SAMPLE)}>
              填入示例赛题
            </Button>
            <Button size="sm" onClick={() => void handlePlan()} disabled={busy}>
              <IconCompass size={14} />
              {loading ? "正在分析…" : "生成开局清单"}
            </Button>
          </>
        }
      />

      {error ? <Alert tone="danger" className="mb-4">{error}</Alert> : null}

      <Card>
        <div className="label-mono text-center">STEP 01 · 赛题输入</div>
        <div className="mt-4 flex flex-col gap-3">
          <Textarea
            rows={7}
            value={problem}
            onChange={(event) => setProblem(event.target.value)}
            placeholder="把赛题要求、评分点、数据说明直接粘进来…"
            disabled={busy}
            className="min-h-[150px]"
          />
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()} disabled={busy}>
              <IconUpload size={14} />
              {uploading ? "正在解析文件…" : "上传赛题文件"}
            </Button>
            <span className="label-mono">支持 PDF / Word / PPT / 纯文本，最大 20MB</span>
          </div>
          <input
            ref={fileRef}
            type="file"
            className="hidden"
            accept=".pdf,.docx,.doc,.pptx,.ppt,.md,.txt"
            onChange={(event) => {
              void handleFile(event.target.files?.[0] ?? null);
              event.target.value = "";
            }}
          />
        </div>
      </Card>

      {busy ? <LoadingBlock label={uploading ? "正在解析赛题文件" : "正在比对往届项目"} /> : null}

      {!busy && !plan ? (
        <Card className="mt-4">
          <EmptyState
            title="还没有生成清单"
            description="粘贴赛题正文，或上传赛题原件，点上方按钮即可。"
          />
        </Card>
      ) : null}

      {plan ? (
        <div className="mt-4 flex flex-col gap-4">
          {/* 赛题摘要 */}
          <Card className="p-6">
            <CardTitle label="PROBLEM · 赛题速览" title="本次赛题" align="center" />
            <p className="mx-auto mt-4 max-w-[640px] text-center text-[12.5px] leading-relaxed text-ink2">
              {plan.problem_summary}
            </p>
            <div className="hairline mt-5 flex flex-wrap items-center justify-center gap-2 pt-4">
              <Badge tone="info">{plan.similar_projects.length} 个相似项目</Badge>
              <Badge tone="violet">{plan.reusable.length} 段可复用片段</Badge>
              <Badge tone="warn">{plan.pitfalls.length} 条避坑提示</Badge>
              <Badge>{plan.citations.length} 条引用</Badge>
            </div>
          </Card>

          {/* 相似项目 */}
          <Card className="p-6">
            <CardTitle label="01 · SIMILAR PROJECTS" title="最相似往届项目" align="center" />
            <div className="mt-5 flex flex-col gap-2.5">
              {plan.similar_projects.map((item) => (
                <div
                  key={item.project_id}
                  className="flex flex-col gap-1.5 rounded-[10px] border border-line bg-surface px-4 py-3 text-center"
                >
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <span className="font-serif text-[14px] font-semibold text-ink">{item.name}</span>
                    {item.year ? <Badge>{item.year}</Badge> : null}
                    {item.track ? <Badge tone="warn">{item.track}</Badge> : null}
                    <Badge tone="accent">相似度 {formatPercent(item.score, 0)}</Badge>
                  </div>
                  <p className="text-[12px] leading-relaxed text-ink2">{item.reason}</p>
                </div>
              ))}
            </div>
          </Card>

          {/* 可复用片段 */}
          <Card className="p-6">
            <CardTitle label="02 · REUSABLE ASSETS" title="可直接复用的代码与资料" align="center" />
            <div className="mt-5 flex flex-col gap-2.5">
              {plan.reusable.length === 0 ? (
                <p className="text-center text-[12.5px] text-ink3">库里没有可用于复用的片段。</p>
              ) : null}
              {plan.reusable.map((item) => (
                <button
                  key={item.chunk_id}
                  type="button"
                  onClick={() => setPreviewChunkId(item.chunk_id)}
                  className="flex flex-col gap-1.5 rounded-[10px] border border-line bg-surface px-4 py-3 text-left transition-colors duration-150 hover:border-line2 hover:bg-surface2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <IconFile size={13} />
                      <span className="truncate font-mono text-[11px] text-ink2">{item.path}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {item.symbol ? <Badge tone="violet">{item.symbol}</Badge> : null}
                      {item.line_range ? <Badge>{item.line_range}</Badge> : null}
                    </span>
                  </div>
                  <p className="line-clamp-2 text-[11.5px] leading-relaxed text-ink3">{item.snippet}</p>
                  <span className="font-mono text-[10px] text-ink3">
                    {item.project} · 相关度 {formatPercent(item.score, 0)}
                  </span>
                </button>
              ))}
            </div>
          </Card>

          {/* 避坑指南 */}
          <Card className="p-6">
            <CardTitle label="03 · PITFALLS" title="往年避坑指南" align="center" />
            <ul className="mt-5 flex flex-col gap-2.5">
              {plan.pitfalls.map((item, index) => (
                <li key={`${item.title}-${index}`} className="rounded-[10px] bg-surface2 px-4 py-3">
                  <div className="flex items-center justify-center gap-2 text-center">
                    <span className="font-mono text-[10px] text-danger">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <span className="text-[12.5px] font-medium text-ink">{item.title}</span>
                  </div>
                  <p className="mt-1 text-center text-[11.5px] leading-relaxed text-ink2">{item.detail}</p>
                  {item.source ? (
                    <p className="mt-1 text-center font-mono text-[10px] text-ink3">来源：{item.source}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          </Card>

          {/* 行动清单 */}
          <Card className="p-6">
            <CardTitle label="04 · CHECKLIST" title="备赛开局清单" align="center" />
            <div className="mt-5 flex flex-col gap-4">
              {plan.checklist.map((group) => (
                <div key={group.title}>
                  <div className="flex items-center justify-center gap-2">
                    <span className="font-serif text-[13.5px] font-semibold text-ink">{group.title}</span>
                  </div>
                  <ul className="mt-2 flex flex-col gap-1.5">
                    {group.items.map((item, index) => (
                      <li
                        key={index}
                        className="flex items-start gap-2 rounded-[8px] bg-surface2 px-3 py-2 text-[12px] leading-relaxed text-ink2"
                      >
                        <span className="mt-[2px] shrink-0 font-mono text-[10px] text-ink3">
                          {String(index + 1).padStart(2, "0")}
                        </span>
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </Card>

          {/* 引用条 */}
          {plan.citations.length > 0 ? (
            <Card className="p-6">
              <CardTitle label="05 · CITATIONS" title="引用来源" align="center" />
              <div className="mt-4 flex flex-wrap justify-center gap-1.5">
                {plan.citations.map((citation) => (
                  <button
                    key={citation.chunk_id}
                    type="button"
                    onClick={() => setPreviewChunkId(citation.chunk_id)}
                    title={citation.snippet}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-[3px] transition-colors duration-150 hover:border-line2 hover:bg-surface2"
                  >
                    <span className="font-mono text-[10px] text-accent">[{citation.index}]</span>
                    <span className="truncate text-[11.5px] text-ink2">{citation.path}</span>
                  </button>
                ))}
              </div>
            </Card>
          ) : null}
        </div>
      ) : null}

      <CitationPreview chunkId={previewChunkId} onClose={() => setPreviewChunkId(null)} />
    </div>
  );
}
