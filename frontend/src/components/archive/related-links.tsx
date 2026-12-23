import type { RelatedFile } from "@/lib/types";

/** 档案清单、文件履历与引用预览共用同一套定位标签。 */
export function RelatedLinks({ links, onOpen }: { links: RelatedFile[]; onOpen: (target: RelatedFile) => void }) {
  if (!links.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
      {links.map((link, index) => (
        <button
          key={`${link.chunk_id}-${link.line}-${index}`}
          type="button"
          className="max-w-full cursor-pointer break-all rounded-md border border-line bg-surface px-2.5 py-1 text-left text-accent transition-colors hover:border-accent/60 hover:bg-accent-soft focus-visible:outline-accent"
          title={[link.reason, link.excerpt].filter(Boolean).join("\n")}
          onClick={() => onOpen(link)}
        >
          {link.relation} · {link.file_name}
          {link.symbol ? ` · ${link.symbol}` : link.section ? ` · ${link.section}` : ""}
          {link.page ? ` · 第 ${link.page} 页` : link.line ? ` · L${link.line}` : ""}
        </button>
      ))}
    </div>
  );
}
