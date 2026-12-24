"use client";

/**
 * 数据源管理（管理员可编辑，成员只读）。
 *
 * 本地目录、对象存储与外部数据库均可登记为数据源；默认直通入库，也可按数据源覆写为人工审核。
 * 向量模型与对话模型已拆至独立的「模型设置」页面。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useCurrentUser } from "@/components/session-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, EmptyState, PageHeader } from "@/components/ui/card";
import { Alert, LoadingBlock, Spinner } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { IconCheck, IconClose, IconPlus, IconRefresh, IconSearch, IconServer } from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import {
  Pagination,
  TABLE_PAGE_SIZES,
  alignPageSize,
  usePersistentPageSize,
} from "@/components/ui/pagination";
import { useGridColumns, usePersistentView, ViewToggle } from "@/components/ui/view-toggle";
import {
  createSource,
  deleteSource,
  fetchSystemStatus,
  getScanJob,
  listSources,
  scanSource,
  testSource,
  updateSource,
  type SourcePayload,
} from "@/lib/api";
import { formatRelative, sourceDisplayName } from "@/lib/format";
import type { DataSource, ScanJobInfo, SourceKind, SystemStatus } from "@/lib/types";

const KIND_LABEL: Record<SourceKind, string> = {
  upload: "本地上传",
  local: "本地目录",
  s3: "对象存储 S3",
  database: "外部数据库",
};

const KIND_HINT: Record<SourceKind, string> = {
  upload: "内置数据源，本地上传的文档长期保存在服务器本地。",
  local: "任意已挂载路径：本地磁盘、U 盘挂载点、SMB/NFS 挂载的共享目录。",
  s3: "阿里云 OSS / AWS S3 / MinIO 等 S3 兼容存储。",
  database: "把已有数据库表中的行当作文档读取，需要一条只读 SELECT。",
};

interface FormState {
  name: string;
  kind: "local" | "s3" | "database";
  visibility: "public" | "restricted";
  group_strategy: "top_dir" | "single";
  enabled: boolean;
  require_review: "inherit" | "false" | "true";
  root: string;
  endpoint_url: string;
  region: string;
  bucket: string;
  prefix: string;
  access_key: string;
  secret_key: string;
  path_style: boolean;
  dsn: string;
  query: string;
  id_column: string;
  content_column: string;
  name_column: string;
  ext_column: string;
  group_column: string;
}

const DEFAULT_ROOT = "/data/documents";

const EMPTY_FORM: FormState = {
  name: "",
  kind: "local",
  visibility: "public",
  group_strategy: "top_dir",
  enabled: true,
  require_review: "inherit",
  root: "",
  endpoint_url: "",
  region: "us-east-1",
  bucket: "",
  prefix: "",
  access_key: "",
  secret_key: "",
  path_style: true,
  dsn: "",
  query: "",
  id_column: "id",
  content_column: "content",
  name_column: "",
  ext_column: "",
  group_column: "",
};

function formFromSource(source: DataSource): FormState {
  const cfg = (source.config ?? {}) as Record<string, unknown>;
  const text = (key: string, fallback = "") => {
    const value = cfg[key];
    return value === undefined || value === null ? fallback : String(value);
  };
  return {
    ...EMPTY_FORM,
    name: source.name,
    kind: source.kind === "upload" ? "local" : source.kind,
    visibility: source.visibility,
    group_strategy: source.group_strategy,
    enabled: source.enabled,
    require_review:
      source.require_review === null || source.require_review === undefined
        ? "inherit"
        : source.require_review
          ? "true"
          : "false",
    root: text("root"),
    endpoint_url: text("endpoint_url"),
    region: text("region", "us-east-1"),
    bucket: text("bucket"),
    prefix: text("prefix"),
    access_key: text("access_key"),
    secret_key: text("secret_key"),
    path_style: Boolean(cfg.path_style ?? true),
    dsn: text("dsn"),
    query: text("query"),
    id_column: text("id_column", "id"),
    content_column: text("content_column", "content"),
    name_column: text("name_column"),
    ext_column: text("ext_column"),
    group_column: text("group_column"),
  };
}

function payloadFromForm(form: FormState): SourcePayload {
  let config: Record<string, unknown> = {};
  if (form.kind === "local") {
    config = { root: form.root.trim() || DEFAULT_ROOT };
  } else if (form.kind === "s3") {
    config = {
      endpoint_url: form.endpoint_url.trim(),
      region: form.region.trim() || "us-east-1",
      bucket: form.bucket.trim(),
      prefix: form.prefix.trim(),
      access_key: form.access_key.trim(),
      secret_key: form.secret_key,
      path_style: form.path_style,
    };
  } else {
    config = {
      dsn: form.dsn.trim(),
      query: form.query.trim(),
      id_column: form.id_column.trim() || "id",
      content_column: form.content_column.trim() || "content",
      name_column: form.name_column.trim() || undefined,
      ext_column: form.ext_column.trim() || undefined,
      group_column: form.group_column.trim() || undefined,
    };
  }
  return {
    name: form.name.trim(),
    kind: form.kind,
    config,
    visibility: form.visibility,
    group_strategy: form.group_strategy,
    enabled: form.enabled,
    require_review: form.require_review === "inherit" ? null : form.require_review === "true",
  };
}

function reviewPolicyLabel(source: DataSource): string {
  if (source.require_review === true) return "人工审核";
  if (source.require_review === false) return "直通入库";
  return `继承默认（${source.global_require_review ? "人工审核" : "直通入库"}）`;
}

function configSummary(source: DataSource): string {
  const cfg = (source.config ?? {}) as Record<string, unknown>;
  if (source.kind === "local" || source.kind === "upload") return String(cfg.root ?? "服务器本地存储");
  if (source.kind === "s3") {
    return `${String(cfg.endpoint_url ?? "")} / ${String(cfg.bucket ?? "")}${cfg.prefix ? `/${String(cfg.prefix)}` : ""}`;
  }
  return `SELECT · ${String(cfg.content_column ?? "content")}`;
}

export default function SourcesPage() {
  const { user } = useCurrentUser();
  const isAdmin = user.role === "admin";
  const [sources, setSources] = useState<DataSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "danger" | "info"; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [scanJobs, setScanJobs] = useState<Record<string, ScanJobInfo>>({});
  const pollingRef = useRef<Set<string>>(new Set());

  const [query, setQuery] = useState("");
  const [view, setView] = usePersistentView("sources", "card");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePersistentPageSize("sources", TABLE_PAGE_SIZES, 10);
  const { ref: cardGridRef, columns: cardColumns } = useGridColumns<HTMLDivElement>();
  const effectivePageSize = view === "card" ? alignPageSize(pageSize, cardColumns) : pageSize;

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DataSource | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [list, sys] = await Promise.all([
        listSources(),
        fetchSystemStatus().catch(() => null),
      ]);
      setSources(list);
      setStatus(sys);
    } catch (err) {
      setError(err instanceof Error ? err.message : "数据源读取失败");
    } finally {
      setLoading(false);
    }
  }, []);

  const pollScanJob = useCallback(
    async (sourceId: string, jobId: string) => {
      if (pollingRef.current.has(jobId)) return;
      pollingRef.current.add(jobId);
      const clearJob = () =>
        setScanJobs((prev) => {
          const next = { ...prev };
          delete next[sourceId];
          return next;
        });
      try {
        for (let i = 0; i < 2400; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          try {
            const job = await getScanJob(jobId);
            setScanJobs((prev) => ({ ...prev, [sourceId]: job }));
            if (job.status === "done") {
              setMessage({ tone: "ok", text: `扫描完成：${job.result?.message ?? "已完成入库处理"}` });
              clearJob();
              await load();
              return;
            }
            if (job.status === "failed" || job.status === "canceled") {
              setMessage({ tone: "danger", text: `扫描失败：${job.error ?? "任务已取消"}` });
              clearJob();
              await load();
              return;
            }
          } catch (err) {
            setMessage({ tone: "danger", text: err instanceof Error ? err.message : "扫描状态查询失败" });
            clearJob();
            return;
          }
        }
        setMessage({ tone: "danger", text: "扫描任务仍在后台执行，请稍后刷新查看结果" });
      } finally {
        pollingRef.current.delete(jobId);
      }
    },
    [load],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    for (const source of sources) {
      const job = source.active_scan_job;
      if (job && (job.status === "pending" || job.status === "running")) {
        setScanJobs((prev) => (prev[source.id]?.id === job.id ? prev : { ...prev, [source.id]: job }));
        void pollScanJob(source.id, job.id);
      }
    }
  }, [pollScanJob, sources]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return sources;
    return sources.filter(
      (source) =>
        source.name.toLowerCase().includes(keyword) ||
        configSummary(source).toLowerCase().includes(keyword) ||
        KIND_LABEL[source.kind].toLowerCase().includes(keyword),
    );
  }, [sources, query]);

  useEffect(() => setPage(1), [query, effectivePageSize, view]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / effectivePageSize));
  const safePage = Math.min(page, totalPages);
  const paged = filtered.slice((safePage - 1) * effectivePageSize, safePage * effectivePageSize);

  function openCreate() {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setModalOpen(true);
  }

  function openEdit(source: DataSource) {
    setEditing(source);
    setForm(formFromSource(source));
    setFormError(null);
    setModalOpen(true);
  }

  async function handleSave() {
    if (!form.name.trim()) {
      setFormError("请填写数据源名称");
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const payload = payloadFromForm(form);
      if (editing) {
        if (editing.kind === "upload") {
          // 内置上传源只允许改名与审核策略，不改动存储路径
          await updateSource(editing.id, {
            name: payload.name,
            require_review: payload.require_review,
          });
        } else {
          await updateSource(editing.id, payload);
        }
        setMessage({ tone: "ok", text: `数据源「${payload.name}」已更新` });
      } else {
        await createSource(payload);
        setMessage({ tone: "ok", text: `数据源「${payload.name}」已创建` });
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function handleTest(source: DataSource) {
    setBusyId(source.id);
    setMessage(null);
    try {
      const result = await testSource(source.id);
      setMessage({
        tone: result.ok ? "ok" : "danger",
        text: `${sourceDisplayName(source.name, source.kind)}：${result.message}`,
      });
      await load();
    } catch (err) {
      setMessage({ tone: "danger", text: err instanceof Error ? err.message : "测试失败" });
    } finally {
      setBusyId(null);
    }
  }

  async function handleScan(source: DataSource) {
    setBusyId(source.id);
    setMessage(null);
    try {
      const result = await scanSource(source.id);
      setMessage({
        tone: "info",
        text: `${sourceDisplayName(source.name, source.kind)}：${result.message}`,
      });
      if (result.job_id) {
        const jobStatus = (result.status ?? "pending") as ScanJobInfo["status"];
        setScanJobs((prev) => ({
          ...prev,
          [source.id]: {
            id: result.job_id as string,
            source_id: source.id,
            status: jobStatus,
            progress: result.progress ?? {},
            error: null,
            attempts: 0,
            created_at: null,
            started_at: null,
            finished_at: null,
          },
        }));
        void pollScanJob(source.id, result.job_id);
      }
    } catch (err) {
      setMessage({ tone: "danger", text: err instanceof Error ? err.message : "扫描失败" });
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(source: DataSource) {
    setBusyId(source.id);
    setMessage(null);
    try {
      const result = await deleteSource(source.id);
      setMessage({ tone: "info", text: result.message });
      await load();
    } catch (err) {
      setMessage({ tone: "danger", text: err instanceof Error ? err.message : "删除失败" });
    } finally {
      setBusyId(null);
    }
  }

  const editingUpload = editing?.kind === "upload";

  function renderScanStatus(source: DataSource) {
    const job = scanJobs[source.id];
    if (!job || (job.status !== "pending" && job.status !== "running")) return null;
    const total = Number(job.progress.groups_total ?? 0);
    const done = Number(job.progress.groups_done ?? 0);
    const files = Number(job.progress.files_scanned ?? 0);
    return (
      <div className="mt-1 text-[12px] font-medium text-accent">
        扫描任务{job.status === "pending" ? "排队中" : "进行中"}
        {total > 0 ? ` · 分组 ${done}/${total}` : ""} · 已扫描 {files} 个文件
      </div>
    );
  }

  function renderSourceActions(source: DataSource, busy: boolean) {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <Button variant="outline" size="sm" onClick={() => void handleTest(source)} disabled={busy}>
          {busy ? <Spinner size={13} /> : <IconCheck size={14} />}
          测试
        </Button>
        {source.kind !== "upload" ? (
          <Button variant="outline" size="sm" onClick={() => void handleScan(source)} disabled={busy || !source.enabled}>
            {busy ? <Spinner size={13} /> : <IconServer size={14} />}
            扫描
          </Button>
        ) : null}
        {isAdmin ? (
          <>
            <Button variant="ghost" size="sm" onClick={() => openEdit(source)} disabled={busy}>
              编辑
            </Button>
            {!source.builtin ? (
              <Button variant="ghost" size="sm" onClick={() => void handleDelete(source)} disabled={busy}>
                <IconClose size={14} />
                {source.enabled ? "停用/删除" : "删除"}
              </Button>
            ) : null}
          </>
        ) : null}
      </div>
    );
  }

  function renderSourceBadges(source: DataSource) {
    return (
      <>
        <Badge tone={source.kind === "upload" ? "accent" : "neutral"}>{KIND_LABEL[source.kind]}</Badge>
        <Badge tone={source.visibility === "public" ? "ok" : "warn"}>
          {source.visibility === "public" ? "全员可读" : "受限"}
        </Badge>
        <Badge tone={(source.require_review_effective ?? source.require_review) ? "warn" : "ok"}>
          入库：{reviewPolicyLabel(source)}
        </Badge>
        {!source.enabled ? <Badge tone="danger">已停用</Badge> : null}
        {source.builtin ? <Badge>内置</Badge> : null}
      </>
    );
  }

  return (
    <div className="page-wrap pb-12">
      <PageHeader
        kicker="SOURCES · 数据源"
        title="数据源"
        description="统一管理本地目录、对象存储与外部数据库。默认直通入库（自动去重、归入或创建集合并入队索引），也可按数据源开启人工审核。"
        actions={
          <>
            {isAdmin ? (
              <Button size="sm" onClick={openCreate}>
                <IconPlus size={14} />
                新建数据源
              </Button>
            ) : null}
            <Button variant="ghost" size="sm" onClick={() => void load()}>
              <IconRefresh size={14} />
              刷新
            </Button>
          </>
        }
      />

      {message ? <Alert tone={message.tone} className="mb-3">{message.text}</Alert> : null}

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="relative w-full max-w-[340px]">
          <IconSearch size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink3" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索名称、类型或路径"
            className="pl-9"
            aria-label="搜索数据源"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink3">
          <ViewToggle value={view} onChange={setView} />
          <span>共 {filtered.length} 个数据源</span>
          <Button variant="ghost" size="sm" className="text-[12.5px]" onClick={() => window.location.assign("/models")}>
            模型设置
          </Button>
        </div>
      </div>

      {loading ? <LoadingBlock label="正在读取数据源" /> : null}
      {error ? <Alert tone="danger">{error}</Alert> : null}

      {!loading && !error && filtered.length === 0 ? (
        <Card>
          <EmptyState
            title={query ? "没有匹配的数据源" : "还没有数据源"}
            description={query ? "换个关键词试试，或清空搜索条件。" : "新建一个本地目录、S3 或数据库数据源，或直接使用本地上传。"}
            action={
              isAdmin && !query ? (
                <Button size="sm" onClick={openCreate}>
                  <IconPlus size={14} />
                  新建数据源
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : null}

      {paged.length > 0 && view === "card" ? (
        <div ref={cardGridRef} className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {paged.map((source) => {
            const busy = busyId === source.id;
            return (
              <div key={source.id} className="card flex flex-col gap-2.5 p-4">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-[14px] font-semibold text-ink">
                    {sourceDisplayName(source.name, source.kind)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">{renderSourceBadges(source)}</div>
                <div className="meta-mono break-all">{configSummary(source)}</div>
                <div className="meta-mono flex flex-wrap gap-2">
                  <span>状态 {source.status}</span>
                  {source.last_scan_at ? <span>· 最近扫描 {formatRelative(source.last_scan_at)}</span> : null}
                  {source.last_error ? <span className="text-danger">· {source.last_error}</span> : null}
                </div>
                {renderScanStatus(source)}
                <div className="hairline mt-auto flex flex-wrap items-center justify-end gap-1.5 pt-3">
                  {renderSourceActions(source, busy)}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {paged.length > 0 && view === "table" ? (
        <Card padded={false} className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1040px] border-collapse text-left text-[12.5px]">
              <thead>
                <tr className="border-b border-line bg-surface2/60 text-[11.5px] text-ink3">
                  <th className="px-4 py-2.5 font-medium">名称</th>
                  <th className="px-3 py-2.5 font-medium">类型</th>
                  <th className="px-3 py-2.5 font-medium">可见范围</th>
                  <th className="px-3 py-2.5 font-medium">入库策略</th>
                  <th className="px-3 py-2.5 font-medium">状态</th>
                  <th className="px-3 py-2.5 font-medium">最近扫描</th>
                  <th className="px-4 py-2.5 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {paged.map((source) => {
                  const busy = busyId === source.id;
                  return (
                    <tr key={source.id} className="border-b border-line/70 align-top transition-colors hover:bg-surface2/40">
                      <td className="max-w-[270px] px-4 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-ink">{sourceDisplayName(source.name, source.kind)}</span>
                          {!source.enabled ? <Badge tone="danger">已停用</Badge> : null}
                          {source.builtin ? <Badge>内置</Badge> : null}
                        </div>
                        <div className="meta-mono mt-1 break-all">{configSummary(source)}</div>
                        {renderScanStatus(source)}
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge tone={source.kind === "upload" ? "accent" : "neutral"}>{KIND_LABEL[source.kind]}</Badge>
                      </td>
                      <td className="px-3 py-2.5 text-ink2">
                        {source.visibility === "public" ? "全员可读" : "受限"}
                      </td>
                      <td className="px-3 py-2.5 text-ink2">{reviewPolicyLabel(source)}</td>
                      <td className="px-3 py-2.5">
                        <span className="meta-mono">{source.status}</span>
                        {source.last_error ? <div className="mt-0.5 break-all text-[11.5px] text-danger">{source.last_error}</div> : null}
                      </td>
                      <td className="meta-mono px-3 py-2.5">
                        {source.last_scan_at ? formatRelative(source.last_scan_at) : "—"}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex justify-end">{renderSourceActions(source, busy)}</div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      {paged.length > 0 ? (
        <div className="mt-3 overflow-hidden rounded-[12px] border border-line bg-surface">
          <Pagination
            total={filtered.length}
            page={safePage}
            pageSize={effectivePageSize}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
            pageSizeStep={view === "card" ? cardColumns : 1}
            pageSizeOptions={TABLE_PAGE_SIZES}
            storageKey="sources"
            className="border-t-0"
          />
        </div>
      ) : null}

      <Modal
        open={modalOpen}
        onClose={() => !saving && setModalOpen(false)}
        title={editing ? "编辑数据源" : "新建数据源"}
        kicker="SOURCE CONFIG"
        description={
          editingUpload
            ? "内置上传源可修改显示名称与入库审核策略，不影响已上传文档与存储路径。"
            : editing
              ? "修改后会自动重建适配器并清空缓存。"
              : "敏感字段加密存储，接口只回显脱敏值。"
        }
        width="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setModalOpen(false)} disabled={saving}>取消</Button>
            <Button onClick={() => void handleSave()} disabled={saving}>
              {saving ? <Spinner size={13} className="border-bg/40 border-t-bg" /> : null}
              保存
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="名称">
              <Input
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder="如：研发文档库 / 项目资料目录"
                disabled={saving}
              />
            </Field>
            {!editingUpload ? (
              <Field label="类型" hint={KIND_HINT[form.kind]}>
                <Select
                  value={form.kind}
                  onChange={(event) => setForm({ ...form, kind: event.target.value as FormState["kind"] })}
                  disabled={saving || Boolean(editing)}
                >
                  <option value="local">本地目录（含共享目录 / U 盘 / 云盘挂载）</option>
                  <option value="s3">对象存储 S3</option>
                  <option value="database">外部数据库</option>
                </Select>
              </Field>
            ) : null}
            {!editingUpload ? (
              <Field label="可见范围">
                <Select
                  value={form.visibility}
                  onChange={(event) => setForm({ ...form, visibility: event.target.value as FormState["visibility"] })}
                  disabled={saving}
                >
                  <option value="public">全员可读</option>
                  <option value="restricted">受限（需在 ACL 中授权）</option>
                </Select>
              </Field>
            ) : null}
            {!editingUpload ? (
              <Field label="分组策略">
                <Select
                  value={form.group_strategy}
                  onChange={(event) => setForm({ ...form, group_strategy: event.target.value as FormState["group_strategy"] })}
                  disabled={saving}
                >
                  <option value="top_dir">顶层目录 / 前缀各成一个集合</option>
                  <option value="single">整个数据源作为一个集合</option>
                </Select>
              </Field>
            ) : null}
            <Field
              label="入库审核策略"
              className="sm:col-span-2"
              hint="直通模式：上传或扫描完成后自动去重、归入或创建集合并入队索引；人工审核模式：生成待审建议单，由管理员在入库审核台确认。"
            >
              <Select
                value={form.require_review}
                onChange={(event) => setForm({ ...form, require_review: event.target.value as FormState["require_review"] })}
                disabled={saving}
              >
                <option value="inherit">
                  继承全局默认（{status?.ingest?.require_review ? "人工审核后入库" : "直通入库"}）
                </option>
                <option value="false">直通入库（自动去重并归入/创建集合）</option>
                <option value="true">人工审核后入库（管理员确认后入库）</option>
              </Select>
            </Field>
          </div>

          {!editingUpload && form.kind === "local" ? (
            <Field label="根目录" hint="支持绝对路径（如 /data/documents、D:/knowledge_base），或相对仓库根目录的路径。">
              <Input
                value={form.root}
                onChange={(event) => setForm({ ...form, root: event.target.value })}
                placeholder={DEFAULT_ROOT}
                disabled={saving}
              />
            </Field>
          ) : null}

          {!editingUpload && form.kind === "s3" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Endpoint" className="sm:col-span-2">
                <Input value={form.endpoint_url} onChange={(event) => setForm({ ...form, endpoint_url: event.target.value })} placeholder="https://oss-cn-hangzhou.aliyuncs.com 或 http://minio:9000" disabled={saving} />
              </Field>
              <Field label="Region">
                <Input value={form.region} onChange={(event) => setForm({ ...form, region: event.target.value })} disabled={saving} />
              </Field>
              <Field label="Bucket">
                <Input value={form.bucket} onChange={(event) => setForm({ ...form, bucket: event.target.value })} disabled={saving} />
              </Field>
              <Field label="前缀 Prefix">
                <Input value={form.prefix} onChange={(event) => setForm({ ...form, prefix: event.target.value })} placeholder="docs/" disabled={saving} />
              </Field>
              <Field label="Access Key">
                <Input value={form.access_key} onChange={(event) => setForm({ ...form, access_key: event.target.value })} disabled={saving} />
              </Field>
              <Field label="Secret Key" hint="编辑时保持 ****** 表示不修改。">
                <Input type="password" value={form.secret_key} onChange={(event) => setForm({ ...form, secret_key: event.target.value })} disabled={saving} />
              </Field>
              <Field label="Path Style" hint="MinIO 一般需要开启；云厂商通常关闭。">
                <Select value={form.path_style ? "true" : "false"} onChange={(event) => setForm({ ...form, path_style: event.target.value === "true" })} disabled={saving}>
                  <option value="true">开启</option>
                  <option value="false">关闭</option>
                </Select>
              </Field>
            </div>
          ) : null}

          {!editingUpload && form.kind === "database" ? (
            <div className="flex flex-col gap-3">
              <Field label="连接串 DSN" hint="PostgreSQL 示例：postgresql+asyncpg://user:pass@host:5432/dbname">
                <Input value={form.dsn} onChange={(event) => setForm({ ...form, dsn: event.target.value })} disabled={saving} />
              </Field>
              <Field label="只读查询 SQL" hint="只允许单条 SELECT / WITH 语句，每行视为一份文档。">
                <Textarea rows={3} value={form.query} onChange={(event) => setForm({ ...form, query: event.target.value })} placeholder="SELECT id, title, content FROM reports WHERE content IS NOT NULL" disabled={saving} />
              </Field>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Field label="主键列">
                  <Input value={form.id_column} onChange={(event) => setForm({ ...form, id_column: event.target.value })} disabled={saving} />
                </Field>
                <Field label="正文列">
                  <Input value={form.content_column} onChange={(event) => setForm({ ...form, content_column: event.target.value })} disabled={saving} />
                </Field>
                <Field label="名称列（可选）">
                  <Input value={form.name_column} onChange={(event) => setForm({ ...form, name_column: event.target.value })} disabled={saving} />
                </Field>
                <Field label="扩展名列（可选）">
                  <Input value={form.ext_column} onChange={(event) => setForm({ ...form, ext_column: event.target.value })} placeholder=".md / .txt" disabled={saving} />
                </Field>
                <Field label="分组列（可选）">
                  <Input value={form.group_column} onChange={(event) => setForm({ ...form, group_column: event.target.value })} placeholder="如 collection_id" disabled={saving} />
                </Field>
              </div>
            </div>
          ) : null}

          {formError ? <Alert tone="danger">{formError}</Alert> : null}
        </div>
      </Modal>
    </div>
  );
}
