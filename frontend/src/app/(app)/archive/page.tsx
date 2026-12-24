"use client";

/**
 * 知识库集合列表页。
 *
 * 支持卡片 / 紧凑表格视图切换、关键词/年份/状态筛选与全站统一分页；
 * 管理员可新建空集合，点击集合卡片或行进入详情，也可直接带集合范围去提问。
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

import { UploadModal } from "@/components/archive/upload-modal";
import { useCurrentUser } from "@/components/session-provider";
import { Badge, projectTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, EmptyState, PageHeader } from "@/components/ui/card";
import { Alert, LoadingBlock, Spinner } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import {
  IconArrowRight,
  IconChat,
  IconFile,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconUpload,
} from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import {
  CARD_PAGE_SIZES,
  Pagination,
  TABLE_PAGE_SIZES,
  alignPageSize,
  usePersistentPageSize,
} from "@/components/ui/pagination";
import { useGridColumns, usePersistentView, ViewToggle } from "@/components/ui/view-toggle";
import { createProject, listProjects } from "@/lib/api";
import { PROJECT_STATUS_LABEL, formatRelative, truncate } from "@/lib/format";
import type { ProjectCard as ProjectCardType } from "@/lib/types";

const ALL_YEARS = "all";

export default function ArchivePage() {
  const { user } = useCurrentUser();
  const isAdmin = user.role === "admin";
  const [projects, setProjects] = useState<ProjectCardType[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [keyword, setKeyword] = useState("");
  const [year, setYear] = useState<string>(ALL_YEARS);
  const [status, setStatus] = useState<string>("all");
  const [view, setView] = usePersistentView("archive", "card");
  const [page, setPage] = useState(1);
  const [uploadOpen, setUploadOpen] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({ name: "", summary: "", year: "", competition: "", track: "", tags: "" });
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [cardPageSize, setCardPageSize] = usePersistentPageSize("archive-cards", CARD_PAGE_SIZES, 12);
  const [tablePageSize, setTablePageSize] = usePersistentPageSize("archive-tables", TABLE_PAGE_SIZES, 20);
  const { ref: cardGridRef, columns: cardColumns } = useGridColumns<HTMLDivElement>();
  const pageSize = view === "card" ? alignPageSize(cardPageSize, cardColumns) : tablePageSize;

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

  useEffect(() => setPage(1), [keyword, year, status, view, pageSize]);

  const years = useMemo(() => {
    const set = new Set<number>();
    projects.forEach((project) => {
      if (project.year) set.add(project.year);
    });
    return Array.from(set).sort((a, b) => b - a);
  }, [projects]);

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

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paged = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  function resetFilters() {
    setKeyword("");
    setYear(ALL_YEARS);
    setStatus("all");
  }

  function openCreate() {
    setCreateForm({ name: "", summary: "", year: "", competition: "", track: "", tags: "" });
    setCreateError(null);
    setCreateOpen(true);
  }

  async function submitCreate() {
    if (!createForm.name.trim()) {
      setCreateError("请填写集合名称");
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      await createProject({
        name: createForm.name.trim(),
        summary: createForm.summary.trim() || null,
        year: createForm.year.trim() ? Number(createForm.year.trim()) : null,
        competition: createForm.competition.trim() || null,
        track: createForm.track.trim() || null,
        tags: createForm.tags
          .split(/[,，]/)
          .map((item) => item.trim())
          .filter(Boolean),
      });
      setCreateOpen(false);
      await load();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "创建失败");
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="page-wrap pb-12">
      <PageHeader
        kicker="LIBRARY · 知识库"
        title="知识库"
        description="把文档、报告与源码整理成可检索的集合，查看文件数、可检索进度与分块规模，并可直接进入集合提问。"
        actions={
          <>
            {isAdmin ? (
              <Button variant="outline" size="sm" onClick={openCreate}>
                <IconPlus size={14} />
                新建空集合
              </Button>
            ) : null}
            <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
              <IconRefresh size={14} />
              刷新
            </Button>
            <Button size="sm" onClick={() => setUploadOpen(true)}>
              <IconUpload size={14} />
              上传文档
            </Button>
          </>
        }
      />

      {/* 筛选条 + 视图切换 */}
      <div className="mb-3 flex flex-col gap-2 xl:flex-row xl:items-center">
        <div className="relative flex-1">
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink3">
            <IconSearch size={15} />
          </span>
          <Input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜集合名、分类、专题、标签…"
            className="pl-9"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={year} onChange={(event) => setYear(event.target.value)} wrapperClassName="w-[130px] shrink-0">
            <option value={ALL_YEARS}>全部年份</option>
            {years.map((item) => (
              <option key={item} value={String(item)}>
                {item} 年
              </option>
            ))}
          </Select>
          <Select value={status} onChange={(event) => setStatus(event.target.value)} wrapperClassName="w-[130px] shrink-0">
            <option value="all">全部状态</option>
            <option value="draft">整理中</option>
            <option value="archived">已归档</option>
            <option value="pending_review">待审核</option>
          </Select>
          <ViewToggle value={view} onChange={setView} />
        </div>
      </div>

      {error ? <Alert tone="danger" className="mb-4">{error}</Alert> : null}
      {loading && projects.length === 0 ? <LoadingBlock label="正在翻阅知识库" /> : null}

      {!loading && projects.length === 0 ? (
        <Card>
          <EmptyState
            title="知识库还是空的"
            description="上传文档或扫描数据源后，集合会自动出现在这里；开启人工审核的批次可在入库审核台确认。"
            action={
              <Button size="sm" variant="outline" onClick={() => setUploadOpen(true)}>
                上传文档
              </Button>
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

      {filtered.length > 0 && view === "card" ? (
        <div ref={cardGridRef} className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
          {paged.map((project) => {
            const ready = project.ready_count ?? 0;
            const processing = project.processing_count ?? 0;
            const percent = project.file_count ? Math.round((ready / project.file_count) * 100) : 0;
            return (
              <div
                key={project.id}
                className="card group flex flex-col gap-2.5 p-4 transition-all duration-150 hover:-translate-y-px hover:border-line2 hover:shadow-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {project.year ? <span className="meta-mono tnum">{project.year}</span> : null}
                      <Badge tone={projectTone(project.status)}>
                        {PROJECT_STATUS_LABEL[project.status] ?? project.status}
                      </Badge>
                    </div>
                    <Link
                      href={`/archive/${project.id}`}
                      className="mt-1 block truncate text-[15px] font-semibold leading-snug text-ink transition-colors hover:text-accent"
                    >
                      {project.name}
                    </Link>
                  </div>
                  <Link
                    href={`/chat?project_id=${project.id}`}
                    title="就这个集合提问"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] border border-line text-ink3 transition-all duration-150 hover:border-accent/50 hover:bg-accent-soft hover:text-accent"
                  >
                    <IconChat size={15} />
                  </Link>
                </div>

                <p className="min-h-[38px] text-[12.5px] leading-relaxed text-ink2">
                  {project.summary ? truncate(project.summary, 72) : "暂无摘要，进入详情查看文件清单。"}
                </p>

                <div className="flex flex-wrap items-center gap-1">
                  {project.competition ? <Badge tone="info">{project.competition}</Badge> : null}
                  {project.track ? <Badge tone="warn">{project.track}</Badge> : null}
                  {project.tags.slice(0, 3).map((tag) => (
                    <Badge key={tag}>{tag}</Badge>
                  ))}
                </div>

                <div className="mt-0.5">
                  <div className="flex items-center justify-between text-[11.5px] text-ink3">
                    <span>
                      可检索 {ready}/{project.file_count}
                      {processing > 0 ? ` · 处理中 ${processing}` : ""}
                      {project.chunks_count ? ` · ${project.chunks_count} 分块` : ""}
                    </span>
                    <span className="tnum">{percent}%</span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface2">
                    <div
                      className="h-full rounded-full bg-accent transition-[width] duration-300"
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                </div>

                <div className="hairline flex items-center justify-between pt-2.5 text-[11.5px] text-ink3">
                  <span className="inline-flex items-center gap-1">
                    <IconFile size={12} />
                    {project.file_count} 个文件
                  </span>
                  <span>更新于 {formatRelative(project.updated_at ?? project.created_at)}</span>
                  <Link
                    href={`/archive/${project.id}`}
                    className="inline-flex items-center gap-1 text-ink2 transition-colors hover:text-ink"
                  >
                    详情
                    <IconArrowRight size={12} />
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {filtered.length > 0 && view === "table" ? (
        <Card padded={false} className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] border-collapse text-left text-[12.5px]">
              <thead>
                <tr className="border-b border-line bg-surface2/60 text-[11.5px] text-ink3">
                  <th className="px-4 py-2.5 font-medium">集合</th>
                  <th className="px-3 py-2.5 font-medium">状态</th>
                  <th className="px-3 py-2.5 font-medium">分类 / 专题</th>
                  <th className="px-3 py-2.5 font-medium">文件 / 可检索</th>
                  <th className="px-3 py-2.5 font-medium">分块</th>
                  <th className="px-3 py-2.5 font-medium">更新时间</th>
                  <th className="px-4 py-2.5 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {paged.map((project) => (
                  <tr key={project.id} className="border-b border-line/70 transition-colors hover:bg-surface2/40">
                    <td className="max-w-[320px] px-4 py-2.5">
                      <Link href={`/archive/${project.id}`} className="block truncate font-medium text-ink hover:text-accent">
                        {project.name}
                      </Link>
                      {project.summary ? (
                        <div className="mt-0.5 truncate text-[11.5px] text-ink3">{project.summary}</div>
                      ) : null}
                    </td>
                    <td className="px-3 py-2.5">
                      <Badge tone={projectTone(project.status)}>
                        {PROJECT_STATUS_LABEL[project.status] ?? project.status}
                      </Badge>
                    </td>
                    <td className="px-3 py-2.5 text-ink2">
                      {[project.competition, project.track].filter(Boolean).join(" / ") || "—"}
                    </td>
                    <td className="tnum px-3 py-2.5 text-ink2">
                      {project.ready_count ?? 0}/{project.file_count}
                      {project.processing_count ? (
                        <span className="ml-1 text-warn">+{project.processing_count} 处理中</span>
                      ) : null}
                    </td>
                    <td className="tnum px-3 py-2.5 text-ink2">{project.chunks_count ?? 0}</td>
                    <td className="px-3 py-2.5 text-ink3">{formatRelative(project.updated_at ?? project.created_at)}</td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center justify-end gap-1">
                        <Link
                          href={`/chat?project_id=${project.id}`}
                          className="rounded-[7px] px-2 py-1 text-[12px] text-ink2 transition-colors hover:bg-surface2 hover:text-accent"
                        >
                          提问
                        </Link>
                        <Link
                          href={`/archive/${project.id}`}
                          className="rounded-[7px] px-2 py-1 text-[12px] text-ink2 transition-colors hover:bg-surface2 hover:text-ink"
                        >
                          详情
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      {filtered.length > 0 ? (
        <div className="mt-3 overflow-hidden rounded-[12px] border border-line bg-surface">
          <Pagination
            total={filtered.length}
            page={safePage}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={view === "card" ? setCardPageSize : setTablePageSize}
            pageSizeStep={view === "card" ? cardColumns : 1}
            pageSizeOptions={view === "card" ? CARD_PAGE_SIZES : TABLE_PAGE_SIZES}
            storageKey={view === "card" ? "archive-cards" : "archive-tables"}
            className="border-t-0"
          />
        </div>
      ) : null}

      <UploadModal
        open={uploadOpen}
        projects={projects}
        onClose={() => setUploadOpen(false)}
        onUploaded={() => void load()}
      />

      <Modal
        open={createOpen}
        onClose={() => !creating && setCreateOpen(false)}
        kicker="NEW COLLECTION"
        title="新建空集合"
        description="先建立空集合，稍后可在集合详情页直接上传文件，或就这个集合提问。"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateOpen(false)} disabled={creating}>取消</Button>
            <Button onClick={() => void submitCreate()} disabled={creating}>
              {creating ? <Spinner size={13} className="border-bg/40 border-t-bg" /> : null}
              创建集合
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="集合名称" className="sm:col-span-2">
            <Input
              value={createForm.name}
              onChange={(event) => setCreateForm({ ...createForm, name: event.target.value })}
              placeholder="如：论文资料 / 产品需求文档"
              disabled={creating}
              maxLength={255}
            />
          </Field>
          <Field label="年份（可选）">
            <Input
              type="number"
              value={createForm.year}
              onChange={(event) => setCreateForm({ ...createForm, year: event.target.value })}
              placeholder="如 2025"
              disabled={creating}
            />
          </Field>
          <Field label="分类（可选）">
            <Input
              value={createForm.competition}
              onChange={(event) => setCreateForm({ ...createForm, competition: event.target.value })}
              placeholder="如：科研 / 企业知识"
              disabled={creating}
            />
          </Field>
          <Field label="专题（可选）">
            <Input
              value={createForm.track}
              onChange={(event) => setCreateForm({ ...createForm, track: event.target.value })}
              placeholder="如：架构设计 / 数据分析"
              disabled={creating}
            />
          </Field>
          <Field label="标签（可选，逗号分隔）" className="sm:col-span-2">
            <Input
              value={createForm.tags}
              onChange={(event) => setCreateForm({ ...createForm, tags: event.target.value })}
              placeholder="如：检索, 配置, 运维"
              disabled={creating}
            />
          </Field>
          <Field label="摘要（可选）" className="sm:col-span-2">
            <Textarea
              rows={2}
              value={createForm.summary}
              onChange={(event) => setCreateForm({ ...createForm, summary: event.target.value })}
              placeholder="一句话说明这个集合收录什么内容"
              disabled={creating}
            />
          </Field>
        </div>
        {createError ? <Alert tone="danger" className="mt-3">{createError}</Alert> : null}
      </Modal>
    </div>
  );
}
