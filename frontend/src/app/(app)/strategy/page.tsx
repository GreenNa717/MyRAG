"use client";

import Link from "next/link";
import { useRef, useState } from "react";

import { EvidenceLink } from "@/components/archive/evidence-link";
import { CitationPreview } from "@/components/chat/citation-preview";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardTitle, PageHeader } from "@/components/ui/card";
import { Alert, LoadingBlock } from "@/components/ui/feedback";
import { Textarea } from "@/components/ui/form";
import { IconCompass, IconUpload } from "@/components/ui/icons";
import { planStrategy, planStrategyFromFile } from "@/lib/api";
import type { ProjectCitation, StrategyPlan } from "@/lib/types";

const SAMPLE = `校园道路应急调度
在带权路网上规划车辆到目标点的最短路径，比较 Dijkstra 和其他算法的运行耗时。
给定终点时应提前终止搜索，单次查询不超过 1 秒。
提交可运行源码、路径示例和性能测试报告。`;

/** 在当前清单中记录完成状态。切换题目时随组件卸载，导出的纯文本可离线使用。 */
function Checklist({ plan }: { plan: StrategyPlan }) {
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const total = plan.checklist.reduce((n, group) => n + group.items.length, 0);

  function toggle(id: string) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function download() {
    const lines = ["专题规划与调研清单", plan.problem_summary, ...plan.warnings];
    plan.checklist.forEach((group, i) => {
      lines.push("", group.title);
      group.items.forEach((item, j) => lines.push(`[${checked.has(`${i}-${j}`) ? "x" : " "}] ${item}`));
    });
    if (plan.citations.length) lines.push("", "参考原文");
    for (const ref of plan.citations) {
      const at = ref.line ? `L${ref.line}` : ref.page_start ? `第 ${ref.page_start} 页` : ref.section_path;
      lines.push(`[${ref.index}] ${ref.project} · ${ref.path} ${at ?? ""}`, ref.snippet);
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob(["\ufeff", lines.join("\r\n")], { type: "text/plain;charset=utf-8" }));
    link.download = "专题规划调研清单.txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  return (
    <Card>
      <CardTitle label="CHECKLIST · 调研清单" title="专题规划与调研清单" align="center" />
      <div className="my-4 flex flex-wrap items-center justify-center gap-4">
        <span aria-live="polite" className="font-mono text-xs text-accent">已完成 {checked.size} / {total}</span>
        <Button size="sm" variant="outline" onClick={download}>导出清单与出处</Button>
      </div>
      {plan.checklist.map((group, i) => (
        <section key={group.title} className="hairline grid gap-2 py-4 md:grid-cols-[190px_1fr]">
          <h3 className="pt-1 font-serif text-[14px] font-semibold text-ink">
            <span className="mr-2 font-mono text-[11px] text-accent">0{i + 1}</span>{group.title}
          </h3>
          <div className="min-w-0">
            {group.items.map((item, j) => {
              const id = `${i}-${j}`;
              return (
                <label key={j} className="flex cursor-pointer items-start gap-2 py-1 text-[13px] leading-relaxed text-ink2">
                  <input type="checkbox" className="mt-1 shrink-0 accent-accent" checked={checked.has(id)} onChange={() => toggle(id)} />
                  <span className={checked.has(id) ? "text-ink3 line-through" : ""}>{item}</span>
                </label>
              );
            })}
          </div>
        </section>
      ))}
    </Card>
  );
}

/** 专题规划和知识库共用原文预览。编号只指向实际展示的摘录，同一分块内不同句子可分别高亮。 */
function PlanResult({ plan, name }: { plan: StrategyPlan; name: string }) {
  const [preview, setPreview] = useState<ProjectCitation | null>(null);
  const source = (index: number) => plan.citations[index - 1];
  const ids = plan.similar_projects.map((p) => p.project_id);
  return (
    <div className="mt-5 flex min-w-0 flex-col gap-4 [overflow-wrap:anywhere]">
      {plan.warnings.map((warning) => <Alert key={warning} tone="warn">{warning}</Alert>)}
      <Card>
        <CardTitle label={name || "本次专题"} title={ids.length ? `匹配到 ${ids.length} 个参考集合` : "没有找到相关参考资料"} align="center" />
        <p className="mx-auto mt-2 max-w-[650px] text-center text-[13px] leading-relaxed text-ink2">{plan.problem_summary}</p>
        {!ids.length && <p className="mt-4 text-center text-[13px] text-ink2">下方仅根据需求描述整理建议。可补充技术名词、函数名或具体指标后重试。</p>}
        {ids.length >= 2 && (
          <div className="mt-4 text-center">
            <Link className="text-[13px] font-medium text-accent hover:underline" target="_blank" rel="noopener" href={`/compare?ids=${ids.join(",")}`}>
              对比这 {ids.length} 个集合 ↗
            </Link>
          </div>
        )}
        {plan.similar_projects.map((item, i) => {
          const ref = source(item.citation_index);
          return (
            <section key={item.project_id} className="hairline mt-5 grid gap-2 pt-4 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] md:gap-6">
              <div>
                <Link href={`/archive/${item.project_id}`} className="font-serif text-[15px] font-semibold text-ink hover:text-accent">
                  <span className="mr-2 font-mono text-xs text-accent">0{i + 1}</span>{item.name}
                </Link>
                <p className="mt-1.5 text-xs leading-relaxed text-ink2">{item.reason}</p>
              </div>
              <div className="border-l-2 border-line pl-4">
                <p className="text-[13px] leading-relaxed text-ink2">{ref.snippet}</p>
                <EvidenceLink source={ref} open={setPreview} numbered />
              </div>
            </section>
          );
        })}
      </Card>

      {ids.length > 0 && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardTitle label="REFERENCE · 复用前核对接口" title="可复用资料与源码" align="center" />
            {!plan.reusable.some((item) => item.doc_type === "code") && <p className="mt-3 text-center text-xs text-ink3">没有匹配的源码，以下为文档依据。</p>}
            {plan.reusable.map((item) => (
              <section key={item.chunk_id} className="hairline mt-4 pt-3 text-[12.5px] leading-relaxed">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={item.doc_type === "code" ? "accent" : "neutral"}>{item.doc_type === "code" ? "源码" : "文档"}</Badge>
                  <span className="text-ink2">{item.project}</span>
                </div>
                {item.symbol && <p className="mt-2 font-mono font-medium text-ink">{item.symbol}</p>}
                <p className="mt-2 text-ink2">{item.snippet}</p>
                <EvidenceLink source={source(item.citation_index)} open={setPreview} numbered />
              </section>
            ))}
          </Card>
          <Card>
            <CardTitle label="REVIEW · 历史原文" title="风险与注意事项" align="center" />
            {!plan.pitfalls.length && <p className="mt-4 text-center text-[13px] text-ink3">匹配资料中未发现明确的风险或注意事项记录。</p>}
            {plan.pitfalls.map((item) => (
              <section key={item.citation_index} className="hairline mt-4 pt-3 text-[12.5px] leading-relaxed">
                <p className="font-medium text-ink">{source(item.citation_index).project} · {item.title}</p>
                <p className="mt-2 text-ink2">{item.detail}</p>
                <EvidenceLink source={source(item.citation_index)} open={setPreview} numbered />
              </section>
            ))}
          </Card>
        </div>
      )}
      <Checklist plan={plan} />
      <CitationPreview chunkId={preview?.chunk_id ?? null} excerpt={preview?.snippet} onClose={() => setPreview(null)} />
    </div>
  );
}

export default function StrategyPage() {
  const [problem, setProblem] = useState("");
  const [plan, setPlan] = useState<StrategyPlan | null>(null);
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  /** 编辑、换文件或请求失败后清除上一次需求的结果。 */
  function edit(value: string) {
    setProblem(value);
    setError("");
    setPlan(null);
    setFileName("");
  }

  async function generate(file?: File) {
    if (busy) return;
    setPlan(null);
    setError("");
    setFileName(file?.name ?? "");
    if (file && file.size > 20 * 1024 * 1024) return setError("文件超过 20 MB 上限");
    if (!file && (problem.trim().length < 10 || problem.trim().length > 20000)) return setError("请输入 10 到 20000 字有效需求正文");
    setBusy(true);
    try {
      const result = file ? await planStrategyFromFile(file) : await planStrategy(problem.trim());
      setPlan(result);
      if (file) setProblem("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "生成失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page-wrap pb-16">
      <PageHeader kicker="PLANNING · 专题规划" title="专题规划 / 调研清单" description="输入研究课题、工程需求或业务目标，从知识库生成带原文出处的参考集合、可复用资料与风险提示。" />
      <Card>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-1">
          <label className="label-mono" htmlFor="problem">需求描述 · {problem.length} / 20000</label>
          <Button variant="ghost" size="sm" onClick={() => edit(SAMPLE)} disabled={busy}>填入示例课题</Button>
        </div>
        <Textarea id="problem" rows={5} value={problem} onChange={(e) => edit(e.target.value)} disabled={busy}
          placeholder="粘贴课题、需求目标、约束与交付要求，或直接上传文档…" className="leading-relaxed" />
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()} disabled={busy}><IconUpload size={14} />上传需求文档</Button>
          <Button size="sm" onClick={() => void generate()} disabled={busy}><IconCompass size={14} />生成调研清单</Button>
        </div>
        <p className="mt-3 text-center text-[11.5px] text-ink3">上传后自动分析，不入库。支持 PDF、DOCX、PPTX、MD、TXT，最大 20 MB。</p>
        <input ref={fileRef} type="file" className="hidden" accept=".pdf,.docx,.pptx,.md,.txt" disabled={busy}
          onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void generate(file); }} />
      </Card>
      {error && <Alert tone="danger" className="mt-4">{error}</Alert>}
      {busy && <LoadingBlock label={fileName ? "正在提取需求并查找参考资料" : "正在匹配知识库参考资料"} />}
      {plan && <PlanResult plan={plan} name={fileName} />}
    </div>
  );
}
