"use client";

/**
 * 知识库集合列表页。
 *
 * 集合卡片由自动入库或管理员手工创建产生，全员可浏览。
 * 筛选（关键词 / 年份 / 状态）在前端完成：集合量级很小，
 * 一次性拉全量后本地过滤，交互比每次请求更跟手。
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

import { UploadModal } from "@/components/archive/upload-modal";
import { Badge, projectTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, EmptyState, PageHeader } from "@/components/ui/card";
import { Alert, LoadingBlock } from "@/components/ui/feedback";
import { Input, Select } from "@/components/ui/form";
import { IconArrowRight, IconFile, IconRefresh, IconSearch, IconUpload } from "@/components/ui/icons";
import { listProjects } from "@/lib/api";
import { PROJECT_STATUS_LABEL, formatRelative, truncate } from "@/lib/format";
import type { ProjectCard as ProjectCardType } from "@/lib/types";

/** 年份选项里表示「全部」的哨兵值。 */
const ALL_YEARS = "all";

export default function ArchivePage() {
  const [projects, setProjects] = useState<ProjectCardType[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [keyword, setKeyword] = useState("");
  const [year, setYear] = useState<string>(ALL_YEARS);
  const [status, setStatus] = useState<string>("all");
  const [uploadOpen, setUploadOpen] = useState(false);

  /** 拉取全量项目卡片。 */
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setProjects(await listProjects({ limit: 500 }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "集合列表读取失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** 年份下拉选项：从现有项目里提取，倒序。 */
  const years = useMemo(() => {
    const set = new Set<number>();
    projects.forEach((project) => {
      if (project.year) set.add(project.year);
    });
    return Array.from(set).sort((a, b) => b - a);
  }, [projects]);

  /** 应用筛选条件。 */
  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return projects.filter((project) => {
      if (year !== ALL_YEARS && String(project.year) !== year) return false;
      if (status !== "all" && project.status !== status) return false;
      if (!query) return true;
      const haystack = [project.name, project.competition, project.track, project.summary, ...project.tags]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [projects, keyword, year, status]);

  /** 清空筛选。 */
  function resetFilters() {
    setKeyword("");
    setYear(ALL_YEARS);
    setStatus("all");
  }

  return (
    <div className="page-wrap pb-16">
      <PageHeader
        kicker="LIBRARY · 知识集合"
        title="知识库"
        description="把文档、报告与源码整理成可检索的集合，按年份、专题和状态快速查找。"
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
              <IconRefresh size={14} />
              刷新
            </Button>
            <Button size="sm" onClick={() => setUploadOpen(true)}>
              <IconUpload size={14} />
              投递资料
            </Button>
          </>
        }
      />

      {/* 筛选条 */}
      <div className="mb-5 flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink3">
            <IconSearch size={15} />
          </span>
          <Input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜集合名、专题、标签…"
            className="pl-9"
          />
        </div>
        <Select value={year} onChange={(event) => setYear(event.target.value)} className="sm:w-[140px]">
          <option value={ALL_YEARS}>全部年份</option>
          {years.map((item) => (
            <option key={item} value={String(item)}>
              {item} 年
            </option>
          ))}
        </Select>
        <Select value={status} onChange={(event) => setStatus(event.target.value)} className="sm:w-[140px]">
          <option value="all">全部状态</option>
          <option value="draft">整理中</option>
          <option value="archived">已归档</option>
          <option value="pending_review">待审核</option>
        </Select>
      </div>

      {error ? <Alert tone="danger" className="mb-4">{error}</Alert> : null}
      {loading && projects.length === 0 ? <LoadingBlock label="正在翻阅知识库" /> : null}

      {!loading && projects.length === 0 ? (
        <Card>
          <EmptyState
            title="知识库还是空的"
            description="上传资料或扫描数据源后，集合会自动出现在这里；开启人工审核的批次可在入库审核台确认。"
            action={
              <Link href="/review">
                <Button size="sm" variant="outline">
                  去入库审核
                </Button>
              </Link>
            }
          />
        </Card>
      ) : null}

      {projects.length > 0 && filtered.length === 0 ? (
        <Card>
          <EmptyState
            title="没有匹配的集合"
            description="换个关键词，或清空筛选条件再看看。"
            action={
              <Button size="sm" variant="outline" onClick={resetFilters}>
                清空筛选
              </Button>
            }
          />
        </Card>
      ) : null}

      {filtered.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {filtered.map((project) => (
            <Link
              key={project.id}
              href={`/archive/${project.id}`}
              className="card group flex flex-col items-center gap-3 p-5 text-center transition-colors duration-150 hover:border-line2"
            >
              <div className="flex items-center justify-center gap-2">
                {project.year ? (
                  <span className="font-mono text-[10.5px] tracking-wider text-ink3">{project.year}</span>
                ) : null}
                <Badge tone={projectTone(project.status)}>
                  {PROJECT_STATUS_LABEL[project.status] ?? project.status}
                </Badge>
              </div>

              <h2 className="font-serif text-[17px] font-semibold leading-snug text-ink">
                {project.name}
              </h2>

              <p className="min-h-[38px] text-[12px] leading-relaxed text-ink2">
                {project.summary ? truncate(project.summary, 56) : "暂无摘要，进入详情查看文件清单。"}
              </p>

              <div className="flex flex-wrap items-center justify-center gap-1">
                {project.competition ? <Badge tone="info">{project.competition}</Badge> : null}
                {project.track ? <Badge tone="warn">{project.track}</Badge> : null}
                {project.tags.slice(0, 2).map((tag) => (
                  <Badge key={tag}>{tag}</Badge>
                ))}
              </div>

              <div className="hairline mt-auto flex w-full items-center justify-between pt-3">
                <span className="inline-flex items-center gap-1 font-mono text-[10.5px] text-ink3">
                  <IconFile size={12} />
                  {project.file_count} 文件
                </span>
                <span className="font-mono text-[10.5px] text-ink3">{formatRelative(project.created_at)}</span>
                <span className="text-ink3 transition-colors duration-150 group-hover:text-ink">
                  <IconArrowRight size={14} />
                </span>
              </div>
            </Link>
          ))}
        </div>
      ) : null}

      {projects.length > 0 ? (
        <p className="mt-8 text-center font-mono text-[10.5px] text-ink3">
          共 {filtered.length} / {projects.length} 个集合
        </p>
      ) : null}

      <UploadModal
        open={uploadOpen}
        projects={projects}
        onClose={() => setUploadOpen(false)}
        onUploaded={() => void load()}
      />
    </div>
  );
}
