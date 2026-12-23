import type { ProjectCitation } from "@/lib/types";

/** 优先显示精确行或页，不把编号当成文件间的可比得分。 */
export function EvidenceLink({ source, open, numbered = false }: {
  source: ProjectCitation;
  open: (source: ProjectCitation) => void;
  numbered?: boolean;
}) {
  const page = source.page_start ?? source.page_num;
  const location = source.line ? `L${source.line}` : page ? `第 ${page} 页` : source.section_path;
  return (
    <button
      type="button"
      onClick={() => open(source)}
      title={source.path}
      className="inline-flex max-w-full cursor-pointer items-baseline gap-1.5 rounded-sm py-1 text-left font-mono text-[11.5px] text-accent underline-offset-4 hover:underline focus-visible:outline-accent"
    >
      {numbered && <span>[{source.index}]</span>}
      <span className="min-w-0 break-all">{source.file_name}</span>
      {location && <span className="break-all">{location}</span>}
    </button>
  );
}
