"use client";

/**
 * 历史对话弹窗。
 *
 * 打开时拉取最近 50 个会话，点击任意一条回到当时的上下文。
 * 每个账号只能看到自己的会话，过滤在后端完成。
 */

import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Alert, LoadingBlock } from "@/components/ui/feedback";
import { Modal } from "@/components/ui/modal";
import { listChatSessions } from "@/lib/api";
import { CHAT_MODE_LABEL, formatRelative } from "@/lib/format";
import type { ChatSessionSummary } from "@/lib/types";

export function HistoryModal({
  open,
  onClose,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (session: ChatSessionSummary) => void;
}) {
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setError(null);

    listChatSessions()
      .then((list) => {
        if (alive) setSessions(list);
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : "历史对话读取失败");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [open]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="历史对话"
      kicker="SESSIONS · 最近 50 条"
      description="只显示当前账号的提问记录"
    >
      {loading ? <LoadingBlock label="正在读取会话" /> : null}
      {error ? <Alert tone="danger">{error}</Alert> : null}

      {!loading && !error && sessions.length === 0 ? (
        <p className="py-10 text-center text-[12.5px] text-ink3">还没有历史对话，先问第一个问题吧。</p>
      ) : null}

      <ul className="flex flex-col gap-1">
        {sessions.map((session) => (
          <li key={session.id}>
            <button
              type="button"
              onClick={() => onPick(session)}
              className="w-full rounded-[10px] border border-transparent px-3 py-2.5 text-left transition-colors duration-150 hover:border-line hover:bg-surface2"
            >
              <div className="flex items-center justify-between gap-3">
                <span className="truncate text-[13px] text-ink">{session.title}</span>
                <Badge>{CHAT_MODE_LABEL[session.mode] ?? session.mode}</Badge>
              </div>
              <div className="mt-1 font-mono text-[10.5px] text-ink3">
                {formatRelative(session.created_at)}
              </div>
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
