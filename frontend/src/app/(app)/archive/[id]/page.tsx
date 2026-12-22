"use client";

/**
 * 项目详情页。
 *
 * 展示项目卡片信息与文件清单、索引状态；
 * 管理员可以对未归档项目执行「归档锁死」，锁死后任何成员都不能再修改。
 */

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useCurrentUser } from "@/components/session-provider";
import { Badge, docTypeTone, indexTone, projectTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, PageHeader } from "@/components/ui/card";
import { Alert, LoadingBlock } from "@/components/ui/feedback";
import { IconArrowLeft, IconChat, IconFile, IconLock, IconRefresh } from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import { archiveProject, getProject } from "@/lib/api";
import {
  DOC_TYPE_LABEL,
  INDEX_STATUS_LABEL,
  PROJECT_STATUS_LABEL,
  formatBytes,
  formatDateTime,
} from "@/lib/format";
import type { ProjectDetail } from "@/lib/types";

export default function ProjectDetailPage() {
  const params = useParams<{ id: string }>();
  const projectId = params?.id ?? "";
  const { user } = useCurrentUser();

  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  /** 拉取项目详情。 */
  const load = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setError(null);
    try {
      setProject(await getProject(projectId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "项目读取失败");
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 文件索引状态汇总，用于顶部徽章。 */
  const indexCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    project?.files.forEach((file) => {
      counts[file.index_status] = (counts[file.index_status] ?? 0) + 1;
    });
    return counts;
  }, [project]);

  /** 执行归档锁死。 */
  async function handleArchive() {
    if (!project) return;
    setArchiving(true);
    try {
      await archiveProject(project.id);
      setArchiveOpen(false);
      setNotice("项目已归档锁死，文件与元数据都不再允许修改。");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "归档失败");
    } finally {
      setArchiving(false);
    }
  }

  if (loading) {
    return (
      <div className="page-wrap pb-16">
        <LoadingBlock label="正在打开项目" />
      </div>
    );
  }

  if (error || !project) {
    return (
      <div className="page-wrap pb-16">
        <PageHeader kicker="ARCHIVE · 项目详情" title="打不开这个项目" description={error ?? undefined} />
        <div className="flex justify-center">
          <Link href="/archive">
            <Button variant="outline" size="sm">
              <IconArrowLeft size={14} />
              返回档案馆
            </Button>
          </Link>
        </div>
      </div>
    );
  }

  const archived = project.status === "archived";

  return (
    <div className="page-wrap pb-16">
      <div className="pt-6">
        <Link
          href="/archive"
          className="inline-flex items-center gap-1.5 font-mono text-[10.5px] text-ink3 transition-colors duration-150 hover:text-ink2"
        >
          <IconArrowLeft size={13} />
          返回档案馆
        </Link>
      </div>

      <PageHeader
        className="pt-4"
        kicker={`ARCHIVE · ${project.year ?? "未标年份"} · ${project.source === "manual" ? "手工建项" : "AI 建项"}`}
        title={project.name}
        description={project.summary ?? "这个项目还没有摘要，文件清单已经整理在下面。"}
        actions={
          <>
            <Link href="/chat">
              <Button size="sm" variant="outline">
                <IconChat size={14} />
                就这个项目提问
              </Button>
            </Link>
            <Button variant="ghost" size="sm" onClick={() => void load()}>
              <IconRefresh size={14} />
              刷新
            </Button>
            {user.role === "admin" && !archived ? (
              <Button size="sm" variant="danger" onClick={() => setArchiveOpen(true)}>
                <IconLock size={14} />
                归档锁死
              </Button>
            ) : null}
          </>
        }
      />

      {notice ? (
        <Alert tone="ok" className="mb-4">
          {notice}
        </Alert>
      ) : null}
      {archived ? (
        <Alert tone="info" className="mb-4">
          该项目已于 {formatDateTime(project.locked_at)} 归档锁死，只读可检索。
        </Alert>
      ) : null}

      {/* 基本信息 */}
      <Card className="mb-4">
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Badge tone={projectTone(project.status)}>
            {PROJECT_STATUS_LABEL[project.status] ?? project.status}
          </Badge>
          {project.competition ? <Badge tone="info">{project.competition}</Badge> : null}
          {project.track ? <Badge tone="warn">{project.track}</Badge> : null}
          {project.tags.map((tag) => (
            <Badge key={tag}>{tag}</Badge>
          ))}
        </div>

        <div className="mt-5 grid grid-cols-2 gap-y-4 sm:grid-cols-4">
          <div className="flex flex-col items-center gap-1 text-center">
            <span className="label-mono">文件</span>
            <span className="font-serif text-[22px] leading-none text-ink">{project.file_count}</span>
          </div>
          <div className="flex flex-col items-center gap-1 text-center">
            <span className="label-mono">可检索</span>
            <span className="font-serif text-[22px] leading-none text-ink">{indexCounts.READY ?? 0}</span>
          </div>
          <div className="flex flex-col items-center gap-1 text-center">
            <span className="label-mono">处理中</span>
            <span className="font-serif text-[22px] leading-none text-ink">
              {(indexCounts.PENDING ?? 0) + (indexCounts.PARSING ?? 0) + (indexCounts.EMBEDDING ?? 0)}
            </span>
          </div>
          <div className="flex flex-col items-center gap-1 text-center">
            <span className="label-mono">索引失败</span>
            <span className="font-serif text-[22px] leading-none text-ink">{indexCounts.FAILED ?? 0}</span>
          </div>
        </div>

        <p className="hairline mt-5 pt-3 text-center font-mono text-[10.5px] text-ink3">
          建项 {formatDateTime(project.created_at)}
          {project.locked_at ? ` · 锁定 ${formatDateTime(project.locked_at)}` : ""}
        </p>
      </Card>

      {/* 文件清单 */}
      <Card padded={false} className="overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-5 py-3">
          <span className="label-mono">FILES · 文件清单</span>
          <span className="font-mono text-[10.5px] text-ink3">{project.files.length} 份</span>
        </div>

        {project.files.length === 0 ? (
          <p className="px-5 py-12 text-center text-[12.5px] text-ink3">项目里还没有文件。</p>
        ) : (
          <ul>
            {project.files.map((file, index) => (
              <li
                key={file.id}
                className={index === 0 ? "" : "border-t border-line"}
                style={{ padding: "12px 20px" }}
              >
                <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                  <div className="flex min-w-0 items-start gap-2.5">
                    <span className="mt-0.5 shrink-0 text-ink3">
                      <IconFile size={15} />
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-[13px] text-ink">{file.file_name}</span>
                        <Badge tone={docTypeTone(file.doc_type)}>
                          {DOC_TYPE_LABEL[file.doc_type] ?? file.doc_type}
                        </Badge>
                        {file.version_no > 1 ? <Badge tone="violet">v{file.version_no}</Badge> : null}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[10px] text-ink3">
                        {file.relative_path} · {formatBytes(file.file_size)}
                        {file.pages_total || file.pages_done ? (
                          <>
                            {" "}· 页/单元 {file.pages_done ?? 0}/{file.pages_total ?? 0}
                          </>
                        ) : null}
                        {file.chunks_count ? <> · 分块 {file.chunks_count}</> : null}
                        {file.parse_engine ? <> · {file.parse_engine}</> : null}
                        {file.job_status === "running" ? <> · 索引中…</> : null}
                        {file.ocr_needed ? <> · 疑似扫描页 {file.ocr_needed}</> : null}
                      </div>
                      {file.error_msg ? (
                        <div className="mt-1 text-[11px] leading-relaxed text-danger">{file.error_msg}</div>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2 sm:justify-end">
                    <Badge tone={indexTone(file.index_status)}>
                      {INDEX_STATUS_LABEL[file.index_status] ?? file.index_status}
                    </Badge>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <p className="mt-6 text-center text-[11.5px] leading-relaxed text-ink3">
        档案馆对所有数据源只读：这里的所有操作只改数据库索引，不会移动或覆盖原始文件。
      </p>

      {/* 归档确认 */}
      <Modal
        open={archiveOpen}
        onClose={() => setArchiveOpen(false)}
        title="归档后不可再修改"
        kicker="LOCK · 归档锁死"
        description="文件依旧可被检索与引用，只是项目信息与文件归属全部冻结。"
        footer={
          <>
            <Button variant="ghost" onClick={() => setArchiveOpen(false)} disabled={archiving}>
              再想想
            </Button>
            <Button variant="danger" onClick={() => void handleArchive()} disabled={archiving}>
              <IconLock size={14} />
              确认归档
            </Button>
          </>
        }
      >
        <p className="text-center text-[12.5px] leading-relaxed text-ink2">
          即将锁死「{project.name}」。归档后普通成员不能再修改项目，管理员也不能再向该项目追加文件。
        </p>
      </Modal>
    </div>
  );
}
