"use client";

/**
 * 文件查看页。
 *
 * 从文件清单、关联标签或引用预览进入：
 * 源码/文本直接展示全文并支持行号定位，PDF/图片用浏览器原生预览，
 * Office 等文档展示索引提取的正文；顶部可下载原文件。
 */

import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";

import { Badge, docTypeTone, indexTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, PageHeader } from "@/components/ui/card";
import { CodeBlock } from "@/components/ui/code-block";
import { Alert, LoadingBlock, Spinner } from "@/components/ui/feedback";
import { IconArchive, IconArrowLeft, IconDownload } from "@/components/ui/icons";
import { downloadFile, fetchFileBlob, previewFile } from "@/lib/api";
import { cn } from "@/lib/cn";
import { DOC_TYPE_LABEL, INDEX_STATUS_LABEL, formatBytes } from "@/lib/format";
import type { FilePreview } from "@/lib/types";

/** 解析 URL 中的定位参数，只接受正整数。 */
function parsePositive(raw: string | null): number | null {
  if (!raw) return null;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export default function FileViewerPage() {
  return (
    <Suspense
      fallback={
        <div className="page-wrap pb-16">
          <LoadingBlock label="正在打开文件" />
        </div>
      }
    >
      <FileViewer />
    </Suspense>
  );
}

function FileViewer() {
  const params = useParams<{ id: string }>();
  const fileId = params?.id ?? "";
  const searchParams = useSearchParams();
  const router = useRouter();
  const line = parsePositive(searchParams?.get("line") ?? null);
  const page = parsePositive(searchParams?.get("page") ?? null);

  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!fileId) return;
    let alive = true;
    setLoading(true);
    setError(null);
    setPreview(null);
    previewFile(fileId)
      .then((data) => {
        if (alive) setPreview(data);
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : "文件读取失败");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [fileId]);

  const needsBlob = preview?.kind === "pdf" || preview?.kind === "image";
  useEffect(() => {
    if (!preview || !needsBlob) return;
    let alive = true;
    let objectUrl: string | null = null;
    setMediaLoading(true);
    setMediaError(null);
    setMediaUrl(null);
    fetchFileBlob(preview.id)
      .then((blob) => {
        if (!alive) return;
        objectUrl = URL.createObjectURL(blob);
        setMediaUrl(objectUrl);
      })
      .catch((err: unknown) => {
        if (alive) setMediaError(err instanceof Error ? err.message : "文件预览加载失败");
      })
      .finally(() => {
        if (alive) setMediaLoading(false);
      });
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [preview, needsBlob]);

  const highlightedLine = preview?.kind === "text" ? line : null;
  useEffect(() => {
    if (!preview || highlightedLine == null) return;
    const timer = window.setTimeout(() => {
      bodyRef.current?.querySelector("[data-evidence]")?.scrollIntoView({ block: "center" });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [preview, highlightedLine]);

  const textLines = useMemo(() => preview?.content?.split("\n") ?? [], [preview]);

  async function handleDownload() {
    if (!preview || downloading) return;
    setDownloading(true);
    setDownloadError(null);
    try {
      await downloadFile(preview.id, preview.file_name);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : "下载失败");
    } finally {
      setDownloading(false);
    }
  }

  if (loading) {
    return (
      <div className="page-wrap pb-16">
        <LoadingBlock label="正在读取文件" />
      </div>
    );
  }

  if (error || !preview) {
    return (
      <div className="page-wrap pb-16">
        <PageHeader
          kicker="FILE · 文件查看"
          title="打不开这个文件"
          description={error ?? "文件不存在或无权查看。"}
        />
        <div className="flex justify-center">
          <Button variant="outline" size="sm" onClick={() => router.back()}>
            <IconArrowLeft size={14} />
            返回上一页
          </Button>
        </div>
      </div>
    );
  }

  const locationLabel = [
    line ? `L${line}` : "",
    page ? `第 ${page} 页` : "",
  ].filter(Boolean).join(" · ");

  const rawUnavailable = preview.from_index && preview.kind === "text";
  const downloadDisabled = downloading || rawUnavailable;
  const downloadTitle = rawUnavailable ? "原始文件当前不可访问，恢复数据源连接后可下载" : undefined;

  const downloadButton = (
    <Button size="sm" onClick={() => void handleDownload()} disabled={downloadDisabled} title={downloadTitle}>
      {downloading ? <Spinner size={13} className="border-bg/40 border-t-bg" /> : <IconDownload size={14} />}
      {downloading ? "正在下载…" : "下载原文件"}
    </Button>
  );

  return (
    <div className="page-wrap pb-16">
      <div className="flex flex-wrap items-center gap-3 pt-6 text-[12px]">
        <button
          type="button"
          onClick={() => router.back()}
          className="inline-flex cursor-pointer items-center gap-1.5 text-ink2 transition-colors hover:text-ink"
        >
          <IconArrowLeft size={13} />
          返回上一页
        </button>
        {preview.project_id ? (
          <Link
            href={`/archive/${preview.project_id}`}
            className="inline-flex items-center gap-1.5 text-ink3 transition-colors hover:text-ink"
          >
            <IconArchive size={13} />
            {preview.project_name ?? "所属集合"}
          </Link>
        ) : null}
      </div>

      <PageHeader
        className="pt-3"
        kicker={`FILE · 文件查看${preview.version_no > 1 ? ` · v${preview.version_no}` : ""}`}
        title={preview.file_name}
        description={preview.relative_path}
        actions={downloadButton}
      />
      {downloadError ? <Alert tone="danger" className="mb-3">{downloadError}</Alert> : null}

      <Card padded={false} className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={docTypeTone(preview.doc_type)}>
              {DOC_TYPE_LABEL[preview.doc_type] ?? preview.doc_type}
            </Badge>
            {preview.language ? <Badge>{preview.language}</Badge> : null}
            <Badge tone={indexTone(preview.index_status)}>
              {INDEX_STATUS_LABEL[preview.index_status] ?? preview.index_status}
            </Badge>
            <span className="meta-mono tnum">{formatBytes(preview.file_size)}</span>
          </div>
          {locationLabel ? <Badge tone="info">定位 {locationLabel}</Badge> : null}
        </div>

        <div ref={bodyRef} className="flex flex-col gap-3 p-4">
          {preview.note ? <Alert tone="info">{preview.note}</Alert> : null}
          {preview.truncated ? (
            <Alert tone="warn">文件较大，仅展示前一部分内容，完整内容请下载原文件查看。</Alert>
          ) : null}

          {preview.kind === "text" && preview.doc_type === "code" && preview.content != null ? (
            <CodeBlock
              code={preview.content || "// 文件内容为空"}
              language={preview.language}
              startLine={1}
              highlightIndex={line ? line - 1 : undefined}
              maxHeightClass="max-h-[72vh]"
            />
          ) : null}

          {preview.kind === "text" && preview.doc_type !== "code" && preview.content != null ? (
            <pre className="max-h-[72vh] overflow-auto rounded-[10px] border border-line bg-surface2 py-3 font-mono text-[12px] leading-[1.8] text-ink2">
              <code>
                {textLines.map((contentLine, index) => {
                  const active = line === index + 1;
                  return (
                    <div
                      key={index}
                      data-evidence={active ? "" : undefined}
                      className={cn(
                        "flex gap-3 px-4",
                        active && "bg-accent-soft ring-1 ring-inset ring-accent/30",
                      )}
                    >
                      <span className="w-[42px] shrink-0 select-none text-right text-ink3">
                        {index + 1}
                      </span>
                      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                        {contentLine || " "}
                      </span>
                    </div>
                  );
                })}
              </code>
            </pre>
          ) : null}

          {preview.kind === "document" && preview.content ? (
            <pre className="max-h-[72vh] overflow-auto whitespace-pre-wrap break-words rounded-[10px] border border-line bg-surface2 px-4 py-3 text-[13px] leading-[1.9] text-ink2">
              {preview.content}
            </pre>
          ) : null}

          {needsBlob && mediaLoading ? <LoadingBlock label="正在准备预览" /> : null}
          {mediaError ? <Alert tone="danger">{mediaError}</Alert> : null}

          {mediaUrl && preview.kind === "pdf" ? (
            <iframe
              title={preview.file_name}
              src={page ? `${mediaUrl}#page=${page}` : mediaUrl}
              className="h-[74vh] w-full rounded-[10px] border border-line bg-surface2"
            />
          ) : null}

          {mediaUrl && preview.kind === "image" ? (
            <div className="flex justify-center rounded-[10px] border border-line bg-surface2 p-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={mediaUrl}
                alt={preview.file_name}
                className="max-h-[72vh] max-w-full rounded-[6px] object-contain"
              />
            </div>
          ) : null}

          {preview.kind === "binary" ||
          ((preview.kind === "document" || preview.kind === "text") && !preview.content) ? (
            <div className="flex flex-col items-center gap-3 py-10 text-center">
              <span className="text-[13px] text-ink2">
                {preview.kind === "text"
                  ? preview.note ?? "暂无可预览内容。"
                  : "该文件暂不支持在线预览，下载后可用本地应用打开。"}
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void handleDownload()}
                disabled={downloadDisabled}
                title={downloadTitle}
              >
                <IconDownload size={14} />
                下载原文件
              </Button>
            </div>
          ) : null}
        </div>
      </Card>

      <p className="mt-5 text-center text-[11.5px] leading-relaxed text-ink3">
        查看与下载只读取原始文件，不会修改文件内容。
      </p>
    </div>
  );
}
