"use client";

/**
 * 网页投递弹窗。
 *
 * 队员把文件（可含 zip）拖进来，附一句大白话说明即可提交；
 * 提交后不会直接进档案馆，而是生成一条待审建议单，由管理员在审核台确认。
 * 组件只负责「选文件 → 上传 → 给出结果」，不关心后端如何生成建议单。
 */

import { useCallback, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { Field, Textarea } from "@/components/ui/form";
import { IconClose, IconUpload } from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import { uploadFileChunked, uploadFiles, type UploadResult } from "@/lib/api";
import { formatBytes } from "@/lib/format";

/** 超过该体积的单文件走分片上传，避免大文档一次性占用浏览器与服务端内存。 */
const CHUNKED_THRESHOLD = 16 * 1024 * 1024;

export function UploadModal({
  open,
  onClose,
  onUploaded,
}: {
  open: boolean;
  onClose: () => void;
  /** 上传成功后的回调，父页面据此刷新审核队列等数据。 */
  onUploaded?: (result: UploadResult) => void;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [note, setNote] = useState("");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<UploadResult | null>(null);
  const [progress, setProgress] = useState<{ uploaded: number; total: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  /** 追加新选中的文件，同名同大小视为重复直接忽略。 */
  const addFiles = useCallback((picked: FileList | null) => {
    if (!picked || picked.length === 0) return;
    const incoming = Array.from(picked);
    setFiles((prev) => {
      const seen = new Set(prev.map((file) => `${file.name}:${file.size}`));
      const merged = [...prev];
      incoming.forEach((file) => {
        const key = `${file.name}:${file.size}`;
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(file);
        }
      });
      return merged;
    });
    setResult(null);
  }, []);

  /** 移除一个待投递文件。 */
  function removeFile(index: number) {
    setFiles((prev) => prev.filter((_, i) => i !== index));
  }

  /** 关闭时清空状态，避免下次打开残留上次的选择。 */
  function handleClose() {
    if (uploading) return;
    setFiles([]);
    setNote("");
    setError(null);
    setResult(null);
    setProgress(null);
    onClose();
  }

  /** 提交投递。 */
  async function handleSubmit() {
    if (files.length === 0) {
      setError("先选至少一个文件");
      return;
    }
    setUploading(true);
    setError(null);
    setProgress(null);
    try {
      // 单个大文件走分片上传；多文件或小文件仍走一次 multipart 提交
      const uploaded =
        files.length === 1 && files[0].size > CHUNKED_THRESHOLD
          ? await uploadFileChunked(files[0], note.trim(), (done, total) =>
              setProgress({ uploaded: done, total }),
            )
          : await uploadFiles(files, note.trim());
      setResult(uploaded);
      setFiles([]);
      setNote("");
      setProgress(null);
      onUploaded?.(uploaded);
    } catch (err) {
      setError(err instanceof Error ? err.message : "投递失败，请稍后再试");
    } finally {
      setUploading(false);
    }
  }

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="投递资料"
      kicker="UPLOAD · 待审核箱"
      description="代码、报告、赛题原件都可以扔进来，多个文件或 zip 一起传。"
      width="md"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={handleClose} disabled={uploading}>
            取消
          </Button>
          <Button size="sm" onClick={() => void handleSubmit()} disabled={uploading || files.length === 0}>
            <IconUpload size={14} />
            {uploading ? "正在上传…" : `投递 ${files.length || 0} 个文件`}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {/* 选择区：点击整块区域唤起文件选择 */}
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="flex flex-col items-center gap-2 rounded-[12px] border border-dashed border-line2 bg-surface2/60 px-6 py-8 text-center transition-colors duration-150 hover:border-accent/60 hover:bg-surface2"
        >
          <span className="text-ink3">
            <IconUpload size={22} />
          </span>
          <span className="text-[13px] text-ink">点击选择文件</span>
          <span className="text-[11.5px] leading-relaxed text-ink3">
            支持 PDF / Word / PPT / 源码 / zip，单文件最大 2GB；超大文件自动分片上传
          </span>
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(event) => {
            addFiles(event.target.files);
            event.target.value = "";
          }}
        />

        {/* 已选文件清单 */}
        {files.length > 0 ? (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="label-mono">已选 {files.length} 个文件</span>
              <span className="font-mono text-[10.5px] text-ink3">合计 {formatBytes(totalBytes)}</span>
            </div>
            <ul className="flex max-h-[180px] flex-col gap-1.5 overflow-y-auto">
              {files.map((file, index) => (
                <li
                  key={`${file.name}-${index}`}
                  className="flex items-center gap-2 rounded-[8px] border border-line bg-surface px-3 py-2"
                >
                  <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink">{file.name}</span>
                  <span className="shrink-0 font-mono text-[10.5px] text-ink3">{formatBytes(file.size)}</span>
                  <button
                    type="button"
                    onClick={() => removeFile(index)}
                    aria-label={`移除 ${file.name}`}
                    className="shrink-0 rounded-[6px] p-1 text-ink3 transition-colors duration-150 hover:bg-surface2 hover:text-danger"
                  >
                    <IconClose size={13} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <Field
          label="附言（选填）"
          hint="用大白话说清这是哪个比赛、哪一届、哪一版，AI 判断归属会更准。"
        >
          <Textarea
            rows={3}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="例：2024 省赛 A 题，小王改完的终版代码和报告"
            disabled={uploading}
          />
        </Field>

        {progress ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between font-mono text-[10.5px] text-ink3">
              <span>正在分片上传</span>
              <span>
                {formatBytes(progress.uploaded)} / {formatBytes(progress.total)}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-surface2">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-150"
                style={{
                  width: `${progress.total ? Math.round((progress.uploaded / progress.total) * 100) : 0}%`,
                }}
              />
            </div>
          </div>
        ) : null}

        {error ? <Alert tone="danger">{error}</Alert> : null}

        {result ? (
          <Alert tone="ok">
            已收到 {result.file_count} 个文件，审核单已生成。
            {result.message}；管理员批准后才会进入档案馆并可被问答检索。
          </Alert>
        ) : null}
      </div>
    </Modal>
  );
}
