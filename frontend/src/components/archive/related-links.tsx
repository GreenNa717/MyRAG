import Link from "next/link";

import type { RelatedFile } from "@/lib/types";

/** 生成文件查看页地址，可带行号或页码定位到对应位置。 */
export function fileViewHref(
  fileId: string,
  target?: { line?: number | null; page?: number | null },
): string {
  const params = new URLSearchParams();
  if (target?.line) params.set("line", String(target.line));
  if (target?.page) params.set("page", String(target.page));
  const query = params.toString();
  return `/files/${fileId}${query ? `?${query}` : ""}`;
}

/** 档案清单、文件履历与引用预览共用同一套定位标签，点击进入文件查看页。 */
export function RelatedLinks({ links }: { links: RelatedFile[] }) {
  if (!links.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
      {links.map((link, index) => (
        <Link
          key={`${link.chunk_id}-${link.line}-${index}`}
          href={fileViewHref(link.id, { line: link.line, page: link.page })}
          className="max-w-full cursor-pointer break-all rounded-md border border-line bg-surface px-2.5 py-1 text-left text-accent transition-colors hover:border-accent/60 hover:bg-accent-soft focus-visible:outline-accent"
          title={[link.reason, link.excerpt].filter(Boolean).join("\n") || `查看 ${link.file_name}`}
        >
          {link.relation} · {link.file_name}
          {link.symbol ? ` · ${link.symbol}` : link.section ? ` · ${link.section}` : ""}
          {link.page ? ` · 第 ${link.page} 页` : link.line ? ` · L${link.line}` : ""}
        </Link>
      ))}
    </div>
  );
}
