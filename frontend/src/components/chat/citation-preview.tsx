"use client";

/**
 * 引用原文预览弹窗。
 *
 * 点击回答里的 [n] 角标时打开，按 chunk_id 拉取原文片段，
 * 展示文件路径、行号或页码，以及切片正文。
 */

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { RelatedLinks, fileViewHref } from "@/components/archive/related-links";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { Alert, LoadingBlock } from "@/components/ui/feedback";
import { IconFile } from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import { previewChunk } from "@/lib/api";
import { DOC_TYPE_LABEL } from "@/lib/format";
import type { ChunkPreview } from "@/lib/types";

export function CitationPreview({
  chunkId: originalId,
  excerpt: originalExcerpt,
  onClose,
}: {
  chunkId: string | null;
  excerpt?: string;
  onClose: () => void;
}) {
  return originalId ? (
    <PreviewBody key={originalId} originalId={originalId} originalExcerpt={originalExcerpt} onClose={onClose} />
  ) : null;
}

function PreviewBody({ originalId, originalExcerpt, onClose }: {
  originalId: string; originalExcerpt?: string; onClose: () => void;
}) {
  const chunkId = originalId;
  const excerpt = originalExcerpt;
  const [loaded, setData] = useState<ChunkPreview | null>(null);
  const data = loaded?.chunk_id === chunkId ? loaded : null;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // 历史会话可能只有截断摘要。只在新取回的原文中精确匹配，找不到时保留正常预览。
  const offset = data && excerpt ? data.content.indexOf(excerpt) : -1;
  const highlightLine = data && offset >= 0 ? data.content.slice(0, offset).split("\n").length - 1 : undefined;

  useEffect(() => {
    if (offset < 0) return;
    bodyRef.current?.querySelector("[data-evidence]")?.scrollIntoView({ block: "center" });
  }, [data, offset]);

  useEffect(() => {
    if (!chunkId) return;
    let alive = true;
    setLoading(true);
    setError(null);
    setData(null);

    previewChunk(chunkId)
      .then((preview) => {
        if (alive) setData(preview);
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : "原文读取失败");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [chunkId]);

  return (
    <Modal
      open={Boolean(chunkId)}
      onClose={onClose}
      title={data?.file_name ?? "引用原文"}
      kicker={`SOURCE · 原文片段${data ? ` · v${data.version_no}` : ""}`}
      description={data?.relative_path}
      width="lg"
      footer={data ? (
        <Link
          href={fileViewHref(data.file_id, {
            line: data.start_line,
            page: data.page_start ?? data.page_num,
          })}
        >
          <Button size="sm" variant="outline">
            <IconFile size={14} />
            查看完整文件与下载
          </Button>
        </Link>
      ) : undefined}
    >
      {loading ? <LoadingBlock label="正在读取原文" /> : null}
      {error ? <Alert tone="danger">{error}</Alert> : null}

      {data ? (
        <div ref={bodyRef} className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Badge tone="info">{DOC_TYPE_LABEL[data.doc_type] ?? data.doc_type}</Badge>
            {data.language ? <Badge>{data.language}</Badge> : null}
            {data.start_line ? (
              <Badge>
                L{data.start_line}-L{data.end_line ?? data.start_line}
              </Badge>
            ) : null}
            {data.page_start ? (
              <Badge>
                {data.page_end && data.page_end !== data.page_start
                  ? `第 ${data.page_start}-${data.page_end} 页`
                  : `第 ${data.page_start} 页`}
              </Badge>
            ) : data.page_num ? (
              <Badge>第 {data.page_num} 页</Badge>
            ) : null}
            {data.section_path && data.section_path !== data.symbol_name ? (
              <Badge tone="info">{data.section_path}</Badge>
            ) : null}
            {data.symbol_name ? <Badge tone="violet">{data.symbol_name}</Badge> : null}
          </div>

          {/* 源码走高亮 + 真实行号；文档与规范保持纯文本，避免把正文当成代码 */}
          {data.doc_type === "code" ? (
            <CodeBlock
              code={data.content || "// 该片段没有可展示的正文"}
              language={data.language}
              startLine={data.start_line ?? 1}
              highlightIndex={highlightLine}
            />
          ) : (
            <pre className="max-h-[52vh] overflow-auto whitespace-pre-wrap break-words rounded-[10px] border border-line bg-surface2 px-4 py-3 text-[12.5px] leading-[1.9] text-ink2">
              {offset >= 0 && excerpt ? (
                <>
                  {data.content.slice(0, offset)}
                  <mark data-evidence className="rounded-sm bg-accent-soft text-accent underline decoration-accent/40 underline-offset-4">
                    {data.content.slice(offset, offset + excerpt.length)}
                  </mark>
                  {data.content.slice(offset + excerpt.length)}
                </>
              ) : data.content || "（该片段没有可展示的正文）"}
            </pre>
          )}

          {data.related_files.length ? (
            <div className="flex flex-col gap-2 border-t border-line pt-3">
              <span className="text-[12px] font-medium text-ink3">{data.doc_type === "code" ? "反查报告" : "查看相关源码"}</span>
              <RelatedLinks links={data.related_files} />
            </div>
          ) : null}
          <p className="text-center text-[11.5px] text-ink3">
            预览只读取索引里的切片，不会改动 NAS 上的原始文件。
          </p>
        </div>
      ) : null}
    </Modal>
  );
}
