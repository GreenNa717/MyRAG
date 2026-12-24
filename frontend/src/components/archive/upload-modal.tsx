"use client";

/**
 * 上传文档弹窗。
 *
 * 文档、报告、源码与压缩包拖进来即可提交：
 *   * 默认直通入库：自动去重、归入或创建集合并入队索引；
 *   * 数据源开启人工审核时则生成待审建议单，由管理员在入库审核台确认；
 *   * 可选择「新建集合」或「加入已有集合」，也支持由后端按建议自动命名。
 * 组件只负责「选文件 → 选归属 → 上传 → 给出结果」。
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { IconClose, IconUpload } from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import { ScrollArea } from "@/components/ui/scroll-area";
import { uploadFileChunked, uploadFiles, type UploadResult, type UploadTarget } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import type { ProjectCard } from "@/lib/types";

/** 超过该体积的单文件走分片上传，避免大文档一次性占用浏览器与服务端内存。 */
const CHUNKED_THRESHOLD = 16 * 1024 * 1024;

export function UploadModal({
  open,
  projects = [],
  defaultProjectId,
  onClose,
  onUploaded,
}: {
  open: boolean;
  /** 可追加的已有集合（来自知识库列表，已归档集合不可追加） */
  projects?: ProjectCard[];
  /** 从集合详情打开时默认锁定该集合，省去重新选择 */
  defaultProjectId?: string;
  onClose: () => void;
  /** 上传成功后的回调，父页面据此刷新集合列表等数据。 */
  onUploaded?: (result: UploadResult) => void;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [note, setNote] = useState("");
  const [newName, setNewName] = useState("");
  const [targetMode, setTargetMode] = useState<"new" | "existing">("new");
  const [existingId, setExistingId] = useState("");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<UploadResult | null>(null);
  const [progress, setProgress] = useState<{ uploaded: number; total: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const selectableProjects = projects.filter((project) => project.status !== "archived");

  useEffect(() => {
    if (open && defaultProjectId) {
      setTargetMode("existing");
      setExistingId(defaultProjectId);
    }
  }, [open, defaultProjectId]);

  /** 文件名与体积无法判断内容相同。保留所有选择，服务端在审核时按内容判重。 */
  const addFiles = useCallback((picked: FileList | null) => {
    if (!picked || picked.length === 0) return;
    const incoming = Array.from(picked);
    setFiles((prev) => [...prev, ...incoming]);
    setProgress(null);
    setError(null);
    setResult(null);
  }, []);

  /** 移除一个待上传文件。 */
  function removeFile(index: number) {
    setFiles((prev) => prev.filter((_, i) => i !== index));
    setProgress(null);
    setError(null);
  }

  /** 关闭时清空状态，避免下次打开残留上次的选择。 */
  function handleClose() {
    if (uploading) return;
    setFiles([]);
    setNote("");
    setNewName("");
    setExistingId("");
    setTargetMode("new");
    setError(null);
    setResult(null);
    setProgress(null);
    onClose();
  }

  /** 提交上传。 */
  async function handleSubmit() {
    if (files.length === 0) {
      setError("先选至少一个文件");
      return;
    }
    if (targetMode === "existing" && !existingId) {
      setError("请选择一个要加入的已有集合，或改为新建集合");
      return;
    }
    const target: UploadTarget =
      targetMode === "existing" && existingId
        ? { project_id: existingId }
        : newName.trim()
          ? { project_name: newName.trim() }
          : {};
    setUploading(true);
    setError(null);
    setProgress(null);
    try {
      // 单个大文件走分片上传；多文件或小文件仍走一次 multipart 提交
      const uploaded =
        files.length === 1 && files[0].size > CHUNKED_THRESHOLD
          ? await uploadFileChunked(
              files[0],
              note.trim(),
              (done, total) => setProgress({ uploaded: done, total }),
              target,
            )
          : await uploadFiles(files, note.trim(), target);
      setResult(uploaded);
      setFiles([]);
      setNote("");
      setProgress(null);
      onUploaded?.(uploaded);
    } catch (err) {
      setError(err instanceof Error ? err.message : "上传失败，请稍后再试");
    } finally {
      setUploading(false);
    }
  }

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="上传文档"
      kicker="UPLOAD · 上传文档"
      description="文档、报告、源码与压缩包都可以上传，多个文件或 zip 一起传；默认自动去重并直通入库。"
      width="md"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={handleClose} disabled={uploading}>
            取消
          </Button>
          <Button size="sm" onClick={() => void handleSubmit()} disabled={uploading || files.length === 0}>
            <IconUpload size={14} />
            {uploading ? "正在上传…" : error && progress ? "重试上传" : `上传 ${files.length} 个文件`}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {/* 选择区：点击整块区域唤起文件选择 */}
        <button
          type="button"
          disabled={uploading}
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
              <span className="text-[12px] font-medium text-ink3">已选 {files.length} 个文件</span>
              <span className="meta-mono tnum">合计 {formatBytes(totalBytes)}</span>
            </div>
            <ScrollArea maxHeight={180} viewportClassName="pr-1.5">
              <ul className="flex flex-col gap-1.5">
                {files.map((file, index) => (
                <li
                  key={`${file.name}-${index}`}
                  className="flex items-center gap-2 rounded-[8px] border border-line bg-surface px-3 py-2"
                >
                  <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink">{file.name}</span>
                  <span className="shrink-0 font-mono text-[10.5px] text-ink3">{formatBytes(file.size)}</span>
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => removeFile(index)}
                    aria-label={`移除 ${file.name}`}
                    className="shrink-0 rounded-[6px] p-1 text-ink3 transition-colors duration-150 hover:bg-surface2 hover:text-danger"
                  >
                    <IconClose size={13} />
                  </button>
                  </li>
                ))}
              </ul>
            </ScrollArea>
          </div>
        ) : null}

        {/* 归属集合：新建（自动/指定名称）或加入已有集合 */}
        <div className="flex flex-col gap-3 rounded-[12px] border border-line bg-surface2/40 p-4">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[12px] font-medium text-ink3">归属集合</span>
            <div
              className="flex items-center rounded-[10px] border border-line bg-surface p-0.5"
              role="group"
              aria-label="归属方式"
            >
              {([
                { value: "new", label: "新建集合" },
                { value: "existing", label: "加入已有集合" },
              ] as const).map((item) => {
                const active = targetMode === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    aria-pressed={active}
                    disabled={uploading}
                    onClick={() => setTargetMode(item.value)}
                    className={
                      active
                        ? "rounded-[8px] bg-ink px-2.5 py-1.5 text-[12px] text-bg"
                        : "rounded-[8px] px-2.5 py-1.5 text-[12px] text-ink2 transition-colors duration-150 hover:text-ink"
                    }
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>
          {targetMode === "new" ? (
            <Field
              label="集合名称（选填）"
              hint="留空则按资料内容自动命名；填写后优先复用同名可写集合，否则新建该名称的集合。"
            >
              <Input
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                placeholder="例：产品需求文档、论文资料、项目复盘"
                disabled={uploading}
                maxLength={255}
              />
            </Field>
          ) : (
            <Field label="已有集合" hint="已归档集合不可追加文件；直通模式下将校验集合可见性与成员写权限。">
              <Select
                value={existingId}
                onChange={(event) => setExistingId(event.target.value)}
                disabled={uploading}
              >
                <option value="">请选择集合</option>
                {selectableProjects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>

        <Field
          label="附言（选填）"
          hint="用一两句话说明文档主题、版本或来源，便于后续检索与审核判断。"
        >
          <Textarea
            rows={3}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="例：2025 年产品需求文档终版，包含接口说明与验收标准"
            disabled={uploading}
          />
        </Field>

        {progress ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between font-mono text-[10.5px] text-ink3">
              <span>{uploading ? "正在分片上传" : "上传中断"}</span>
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
            已收到 {result.file_count} 个文件。{result.auto_approved
              ? `${result.message || "已自动入库"}；已入队索引，稍候即可被问答检索。`
              : `${result.message || "审核单已生成"}；管理员批准后进入知识库并可被问答检索。`}
          </Alert>
        ) : null}
      </div>
    </Modal>
  );
}
