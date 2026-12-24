"use client";

import Link from "next/link";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";

import { EvidenceLink } from "@/components/archive/evidence-link";
import { CitationPreview } from "@/components/chat/citation-preview";
import { Button } from "@/components/ui/button";
import { Card, CardTitle, EmptyState, PageHeader } from "@/components/ui/card";
import { Alert, LoadingBlock } from "@/components/ui/feedback";
import { Input, Segmented } from "@/components/ui/form";
import { IconCompare, IconRefresh } from "@/components/ui/icons";
import { compareProjects, listProjects } from "@/lib/api";
import { cn } from "@/lib/cn";
import type { CompareResult, ProjectCard, ProjectCitation } from "@/lib/types";

const MAX_PICK = 3;
const PAGE_SIZE = 500;

/** 静态构建时仅把 URL 选项留到客户端读取。 */
export default function ComparePage() {
  return <Suspense fallback={<LoadingBlock label="正在加载对比分析" />}><CompareWorkspace /></Suspense>;
}

function CompareWorkspace() {
  const ids = useSearchParams().get("ids") ?? "";
  const [projects, setProjects] = useState<ProjectCard[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<CompareResult | null>(null);
  const [busy, setBusy] = useState<"list" | "compare" | null>("list");
  const [error, setError] = useState("");
  const generation = useRef(0);

  /** 刷新时重新核验选项。过期请求不得覆盖新选择或保留已不可见的原文。 */
  const load = useCallback(async (initial: string[], auto: boolean) => {
    const seq = ++generation.current;
    setBusy("list");
    setResult(null);
    setError("");
    try {
      // 专题规划可能推荐较早的集合，不能只在最新一页里校验选中项。
      const list = new Map<string, ProjectCard>();
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const page = await listProjects({ limit: PAGE_SIZE, offset, comparable: true });
        if (seq !== generation.current) return;
        const previous = list.size;
        for (const project of page) list.set(project.id, project);
        if (page.length < PAGE_SIZE) break;
        if (list.size === previous) throw new Error("集合分页未更新，请刷新列表重试。");
      }
      setProjects([...list.values()]);
      const selected = initial.filter((id) => list.has(id));
      setPicked(selected);
      if (selected.length !== initial.length) {
        setError("部分集合已不在可选列表中，请重新选择。");
      } else if (auto && selected.length >= 2) {
        setBusy("compare");
        const data = await compareProjects(selected);
        if (seq === generation.current) setResult(data);
      }
    } catch (err) {
      if (seq === generation.current) {
        setProjects([]);
        setPicked([]);
        setError(err instanceof Error ? err.message : "集合读取失败");
      }
    } finally {
      if (seq === generation.current) setBusy(null);
    }
  }, []);

  useEffect(() => {
    const initial = [...new Set(ids.split(",").filter(Boolean))].slice(0, MAX_PICK);
    void load(initial, true);
    return () => { generation.current++; };
  }, [load, ids]);

  function toggle(id: string) {
    setPicked((prev) => prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id].slice(0, MAX_PICK));
    setResult(null);
    setError("");
  }

  async function compare() {
    if (busy || picked.length < 2) return;
    const seq = ++generation.current;
    setBusy("compare");
    setResult(null);
    setError("");
    try {
      const data = await compareProjects(picked);
      if (seq === generation.current) setResult(data);
    } catch (err) {
      if (seq === generation.current) setError(err instanceof Error ? err.message : "对比失败");
    } finally {
      if (seq === generation.current) setBusy(null);
    }
  }

  const matches = projects.filter((p) => picked.includes(p.id) ||
    [p.name, p.year, p.track, p.competition, ...p.tags].join(" ").toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <div className="page-wrap pb-16">
      <PageHeader kicker="COMPARE · 对比分析" title="对比分析" description="按选择顺序并排查看 2 到 3 个集合的设计、实现、实验记录与局限风险，点击文件名可核对原文。" />
      {error && <Alert tone="danger" className="mb-4">{error}</Alert>}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="label-mono">已选 {picked.length} / {MAX_PICK} · 序号即列顺序</span>
          <Button size="sm" variant="ghost" onClick={() => void load(picked, false)} disabled={!!busy}><IconRefresh size={14} />刷新列表</Button>
        </div>
        {projects.length > 0 && (
          <>
            <Input aria-label="筛选集合" placeholder="按集合、年份、专题或标签筛选" className="mt-3" value={query} onChange={(e) => setQuery(e.target.value)} />
            <div className="mt-3 grid max-h-[280px] grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
              {matches.map((p) => {
                const order = picked.indexOf(p.id);
                return (
                  <button key={p.id} type="button" aria-pressed={order >= 0} disabled={!!busy || (order < 0 && picked.length === MAX_PICK)}
                    onClick={() => toggle(p.id)} className={cn("flex min-w-0 cursor-pointer items-center gap-2 rounded-[10px] border px-3 py-3 text-left transition-colors duration-150 disabled:cursor-default disabled:opacity-60",
                      order >= 0 ? "border-accent/60 bg-accent-soft" : "border-line bg-surface hover:border-line2")}>
                    <span className="w-6 shrink-0 text-center font-mono text-xs text-accent">{order >= 0 ? `0${order + 1}` : "+"}</span>
                    <span className="min-w-0">
                      <span className="block break-all font-serif text-[14px] font-medium text-ink">{p.name}</span>
                      <span className="mt-1 block truncate text-[11.5px] text-ink2">{[p.year, p.track, `${p.file_count} 份文件`].filter(Boolean).join(" · ")}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            {!matches.length && <p className="py-4 text-center text-sm text-ink3">没有匹配的集合</p>}
            <div className="mt-5 flex justify-center gap-2">
              <Button size="sm" variant="outline" disabled={!picked.length || !!busy} onClick={() => { setPicked([]); setResult(null); setError(""); }}>清空选择</Button>
              <Button size="sm" disabled={picked.length < 2 || !!busy} onClick={() => void compare()}><IconCompare size={14} />开始对比</Button>
            </div>
          </>
        )}
        {!busy && !error && projects.length < 2 && <EmptyState title="可选集合不足两个" description="请先确认集合已入库，且有当前账号可见的文件。" />}
      </Card>
      {busy && <LoadingBlock label={busy === "list" ? "正在读取集合" : `正在对齐 ${picked.length} 个集合的原文`} />}
      {result && <Comparison result={result} />}
    </div>
  );
}

/** 手机端在表格内部横滑，首列固定。没有原文的格子保持空缺，不将缺失标成技术差异。 */
function Comparison({ result }: { result: CompareResult }) {
  const [filter, setFilter] = useState<"all" | "diff">("all");
  const [preview, setPreview] = useState<ProjectCitation | null>(null);
  const differences = result.rows.filter((row) => row.diff);
  const rows = filter === "diff" ? differences : result.rows;
  return (
    <>
      <Card className="mt-4 min-w-0 overflow-hidden" padded={false}>
        <div className="flex flex-wrap items-center justify-between gap-3 p-5">
          <CardTitle label="EVIDENCE · 当前检索版本" title="方案与实现" />
          <Segmented<"all" | "diff"> value={filter} onChange={setFilter} options={[
            { value: "all", label: `全部 ${result.rows.length}` }, { value: "diff", label: `只看差异 ${differences.length}` },
          ]} />
        </div>
        <div className="overflow-x-auto" role="region" aria-label="对比分析表" tabIndex={0}>
          <table className={cn("w-full table-fixed border-separate border-spacing-0 text-[13px] leading-relaxed", result.projects.length === 3 ? "min-w-[840px]" : "min-w-[600px]")}>
            <thead>
              <tr>
                <th scope="col" className="sticky left-0 w-[106px] border-y border-line bg-surface2 py-3 text-xs font-normal text-ink2">维度</th>
                {result.projects.map((p, i) => (
                  <th scope="col" key={p.id} className="break-all border-y border-line bg-surface2 px-4 py-3 font-serif text-[14px] text-ink">
                    <Link href={`/archive/${p.id}`} className="hover:text-accent"><span className="mr-2 font-mono text-[11px] text-accent">0{i + 1}</span>{p.name}</Link>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key} className={row.diff ? "bg-accent-soft/40" : ""}>
                  <th scope="row" className={cn("sticky left-0 border-b border-line px-2 py-3 align-top text-xs font-medium", row.diff ? "bg-surface2 text-accent" : "bg-surface text-ink2")}>
                    {row.diff && <span className="mr-1.5 inline-block size-1.5 rounded-full bg-accent" title="存在差异" />}{row.label}
                  </th>
                  {row.values.map((value, i) => {
                    const source = row.sources?.[i];
                    return (
                      <td key={result.projects[i].id} className={cn("border-b border-line px-4 py-3 align-top text-ink2 [overflow-wrap:anywhere]", !source && "text-center")}>
                        <p className={cn("whitespace-pre-wrap", source?.doc_type === "code" && "font-mono text-xs", value === "暂无记录" && "text-ink3")}>{value}</p>
                        {source && <EvidenceLink source={source} open={setPreview} />}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!rows.length && <p className="p-4 text-center text-sm text-ink2">已有记录中未发现可对比的差异。</p>}
        <p className="p-4 text-center text-[11.5px] leading-relaxed text-ink3">圆点表示记录内容有差异。缺失项不参与判断，不同测试条件下的指标不宜直接排名。</p>
      </Card>
      <Card className="mt-4">
        <CardTitle label="NOTES · 对比摘要" title="差异点" align="center" />
        {result.differences.map((note, i) => (
          <p key={i} className="hairline mt-3 flex items-start gap-3 pt-3 text-[13px] leading-relaxed text-ink2 [overflow-wrap:anywhere]">
            <span className="font-mono text-xs text-accent">{String(i + 1).padStart(2, "0")}</span>{note}
          </p>
        ))}
        {!result.differences.length && <p className="mt-3 text-center text-sm text-ink3">暂无可归纳的技术或资料构成差异。</p>}
      </Card>
      <CitationPreview chunkId={preview?.chunk_id ?? null} excerpt={preview?.snippet} onClose={() => setPreview(null)} />
    </>
  );
}
