"use client";

import { useEffect, useState } from "react";

import { RelatedLinks } from "@/components/archive/related-links";
import { Badge, indexTone } from "@/components/ui/badge";
import { Alert, LoadingBlock } from "@/components/ui/feedback";
import { Modal } from "@/components/ui/modal";
import { listFileLinks, listFileVersions } from "@/lib/api";
import { formatBytes, formatDateTime, INDEX_STATUS_LABEL } from "@/lib/format";
import type { FileVersion, ProjectFile, RelatedFile } from "@/lib/types";

export type PreviewTarget = { chunk_id: string; excerpt?: string };

function metrics(file: FileVersion, previous?: FileVersion) {
  const parts = [formatBytes(file.file_size)];
  for (const [field, label] of [["pages", "页"], ["lines", "行"], ["functions", "个符号"]] as const) {
    const value = file[field];
    const before = previous?.[field];
    if (value == null) continue;
    const delta = before == null ? 0 : value - before;
    parts.push(`${value} ${label}${delta ? `（${delta > 0 ? "+" : ""}${delta}）` : ""}`);
  }
  return parts.join(" · ");
}

export function FileHistory({ file, onClose, onOpen }: {
  file: ProjectFile; onClose: () => void; onOpen: (target: PreviewTarget) => void;
}) {
  const [history, setHistory] = useState<Awaited<ReturnType<typeof listFileVersions>> | null>(null);
  const [links, setLinks] = useState<RelatedFile[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    listFileVersions(file.id).then(async (result) => {
      if (!alive) return;
      setHistory(result);
      if (result.active_id) {
        const related = await listFileLinks(result.active_id);
        if (alive) setLinks(related.links);
      }
    }).catch((err: unknown) => {
      if (alive) setError(err instanceof Error ? err.message : "读取文件履历失败");
    });
    return () => { alive = false; };
  }, [file.id]);

  return (
    <Modal open title={file.file_name} kicker="HISTORY · 文件履历" onClose={onClose} width="lg"
      description="按批准顺序排列，括号内为相对上一版的变化。">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {!history && !error ? <LoadingBlock label="读取文件履历" /> : null}
      <ol className="divide-y divide-line">
        {history?.versions.map((version, index, versions) => {
          const active = history.active_id === version.id;
          return (
            <li key={version.id} className="flex flex-col gap-2 py-4 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm text-ink">v{version.version_no}</span>
                {index === 0 ? <Badge tone="info">最新批准</Badge> : null}
                <Badge tone={active ? "ok" : version.index_status === "READY" ? "neutral" : indexTone(version.index_status)}>
                  {active ? "当前检索" : version.index_status === "READY" ? "历史版本" : INDEX_STATUS_LABEL[version.index_status]}
                </Badge>
                {version.chunk_id ? (
                  <button type="button" className="ml-auto cursor-pointer text-[12px] text-accent hover:underline"
                    onClick={() => onOpen({ chunk_id: version.chunk_id! })}>查看 v{version.version_no} 原文</button>
                ) : null}
              </div>
              <p className="text-[12.5px] text-ink2">{version.uploader ?? "未知提交人"}{version.graduated ? "（已毕业）" : ""}
                {" · "}提交于 {formatDateTime(version.created_at)}
                {version.mtime ? ` · 文件修改于 ${formatDateTime(version.mtime)}` : ""}
              </p>
              <p className="font-mono text-[11.5px] text-ink2">{metrics(version, versions[index + 1])}</p>
              <details className="break-all text-[11.5px] text-ink3">
                <summary className="cursor-pointer">来源路径与 SHA-256</summary>
                <p className="mt-1">{version.relative_path}</p>
                <p className="font-mono">{version.sha256}</p>
              </details>
              {active ? <RelatedLinks links={links} onOpen={onOpen} /> : null}
            </li>
          );
        })}
      </ol>
    </Modal>
  );
}
