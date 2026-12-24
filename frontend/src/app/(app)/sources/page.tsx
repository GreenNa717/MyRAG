"use client";

/**
 * 数据源管理（管理员可编辑，成员只读）。
 *
 * 本地目录（云服务器磁盘 / U 盘 / 已挂载 NAS）、S3 兼容对象存储、外部数据库表
 * 都可以登记为数据源。默认直通入库；每个数据源可覆写为「人工审核后入库」。
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { useCurrentUser } from "@/components/session-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, EmptyState, PageHeader } from "@/components/ui/card";
import { Alert, LoadingBlock, Spinner } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { IconCheck, IconClose, IconPlus, IconRefresh, IconServer } from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import {
  createEmbeddingProfile,
  createSource,
  deleteSource,
  fetchSystemStatus,
  getScanJob,
  listSources,
  scanSource,
  switchEmbeddingProfile,
  testSource,
  updateSource,
  type SourcePayload,
} from "@/lib/api";
import { formatRelative } from "@/lib/format";
import type {
  DataSource,
  EmbeddingProfileInfo,
  ScanJobInfo,
  SourceKind,
  SystemStatus,
} from "@/lib/types";

const KIND_LABEL: Record<SourceKind, string> = {
  upload: "网页投递",
  local: "本地目录",
  s3: "对象存储 S3",
  database: "外部数据库",
};

const KIND_HINT: Record<SourceKind, string> = {
  upload: "内置数据源，网页拖拽上传的文件长期保存在服务器本地。",
  local: "任意已挂载路径：云服务器磁盘、U 盘挂载点、SMB/NFS 挂载的 NAS。",
  s3: "阿里云 OSS / AWS S3 / MinIO 等 S3 兼容存储。",
  database: "把已有数据库表中的行当作资料读取，需要一条只读 SELECT。",
};

/** 表单状态：配置字段统一用字符串，提交时再拼成 config 对象。 */
interface FormState {
  name: string;
  kind: "local" | "s3" | "database";
  visibility: "public" | "restricted";
  group_strategy: "top_dir" | "single";
  enabled: boolean;
  /** 入库审核策略：inherit 继承全局默认，false 直通入库，true 人工审核 */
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

const EMPTY_FORM: FormState = {
  name: "",
  kind: "local",
  visibility: "public",
  group_strategy: "top_dir",
  enabled: true,
  require_review: "inherit",
  root: "./mock_nas",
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

/** 把后端数据源还原成表单。 */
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
    root: text("root", "./mock_nas"),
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

/** 把表单拼成提交给后端的 payload。 */
function payloadFromForm(form: FormState): SourcePayload {
  let config: Record<string, unknown> = {};
  if (form.kind === "local") {
    config = { root: form.root.trim() || "./mock_nas" };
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
    // null 表示恢复继承全局默认 INGEST_REQUIRE_REVIEW
    require_review: form.require_review === "inherit" ? null : form.require_review === "true",
  };
}

/** 数据源卡片上的入库审核策略文案。 */
function reviewPolicyLabel(source: DataSource): string {
  if (source.require_review === true) return "人工审核";
  if (source.require_review === false) return "直通入库";
  const fallback = source.global_require_review ? "人工审核" : "直通入库";
  return `继承默认（${fallback}）`;
}

/** 配置摘要，给卡片展示用。 */
function configSummary(source: DataSource): string {
  const cfg = (source.config ?? {}) as Record<string, unknown>;
  if (source.kind === "local" || source.kind === "upload") return String(cfg.root ?? "./mock_nas");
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
  // 每个数据源当前的后台扫描任务，用于卡片上展示进度
  const [scanJobs, setScanJobs] = useState<Record<string, ScanJobInfo>>({});
  const pollingRef = useRef<Set<string>>(new Set());

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DataSource | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // 向量模型档案：新建弹窗、切换中按钮状态
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileBusyId, setProfileBusyId] = useState<string | null>(null);
  const [profileForm, setProfileForm] = useState({
    name: "",
    provider: "openai-compatible",
    base_url: "",
    api_key: "",
    model: "BAAI/bge-m3",
    dim: 1024,
  });

  const embeddingProfiles = status?.embedding?.profiles ?? [];
  const hasBuildingProfile = embeddingProfiles.some((item) => item.status === "building");

  /** 拉取数据源列表与系统状态。 */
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

  /** 轮询后台扫描任务，直到完成/失败后刷新数据源列表。 */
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
              setMessage({
                tone: "ok",
                text: `扫描完成：${job.result?.message ?? "已完成入库处理"}`,
              });
              clearJob();
              await load();
              return;
            }
            if (job.status === "failed" || job.status === "canceled") {
              setMessage({
                tone: "danger",
                text: `扫描失败：${job.error ?? "任务已取消"}`,
              });
              clearJob();
              await load();
              return;
            }
          } catch (err) {
            setMessage({
              tone: "danger",
              text: err instanceof Error ? err.message : "扫描状态查询失败",
            });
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

  // 有档案正在后台补齐向量时，定时刷新系统状态展示进度，完成后自动停止
  useEffect(() => {
    if (!hasBuildingProfile) return;
    const timer = setInterval(() => {
      fetchSystemStatus()
        .then((sys) => setStatus(sys))
        .catch(() => undefined);
    }, 2000);
    return () => clearInterval(timer);
  }, [hasBuildingProfile]);

  /** 切换向量模型：完整则立即切换，否则后台补齐期间旧模型继续服务。 */
  async function handleSwitchProfile(profile: EmbeddingProfileInfo) {
    setProfileBusyId(profile.id);
    setMessage(null);
    try {
      const result = await switchEmbeddingProfile(profile.id);
      setMessage({
        tone: result.switch_status === "building" ? "info" : "ok",
        text: `${profile.name}：${result.message}`,
      });
      await load();
    } catch (err) {
      setMessage({ tone: "danger", text: err instanceof Error ? err.message : "切换失败" });
    } finally {
      setProfileBusyId(null);
    }
  }

  /** 登记新的向量模型档案。 */
  async function handleCreateProfile() {
    if (!profileForm.model.trim()) {
      setProfileError("请填写向量模型名称");
      return;
    }
    if (profileForm.provider !== "mock" && !profileForm.base_url.trim()) {
      setProfileError("请填写模型服务地址 BASE_URL");
      return;
    }
    setProfileSaving(true);
    setProfileError(null);
    try {
      const created = await createEmbeddingProfile({
        ...profileForm,
        name: profileForm.name.trim(),
        base_url: profileForm.base_url.trim(),
        model: profileForm.model.trim(),
        dim: Number(profileForm.dim) || 1024,
      });
      setProfileModalOpen(false);
      setMessage({ tone: "ok", text: `${created.name}：${created.message}` });
      await load();
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : "创建失败");
    } finally {
      setProfileSaving(false);
    }
  }

  // 刷新页面后若数据源仍有活跃扫描任务，自动恢复进度轮询
  useEffect(() => {
    for (const source of sources) {
      const job = source.active_scan_job;
      if (job && (job.status === "pending" || job.status === "running")) {
        setScanJobs((prev) =>
          prev[source.id]?.id === job.id ? prev : { ...prev, [source.id]: job },
        );
        void pollScanJob(source.id, job.id);
      }
    }
  }, [pollScanJob, sources]);

  /** 打开新建弹窗。 */
  function openCreate() {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setModalOpen(true);
  }

  /** 打开编辑弹窗。 */
  function openEdit(source: DataSource) {
    setEditing(source);
    setForm(formFromSource(source));
    setFormError(null);
    setModalOpen(true);
  }

  /** 提交新建或修改。 */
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
        await updateSource(editing.id, payload);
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

  /** 测试连通性。 */
  async function handleTest(source: DataSource) {
    setBusyId(source.id);
    setMessage(null);
    try {
      const result = await testSource(source.id);
      setMessage({
        tone: result.ok ? "ok" : "danger",
        text: `${source.name}：${result.message}`,
      });
      await load();
    } catch (err) {
      setMessage({ tone: "danger", text: err instanceof Error ? err.message : "测试失败" });
    } finally {
      setBusyId(null);
    }
  }

  /** 触发扫描：默认异步入队，随后轮询进度。 */
  async function handleScan(source: DataSource) {
    setBusyId(source.id);
    setMessage(null);
    try {
      const result = await scanSource(source.id);
      setMessage({ tone: "info", text: `${source.name}：${result.message}` });
      if (result.job_id) {
        const status = (result.status ?? "pending") as ScanJobInfo["status"];
        setScanJobs((prev) => ({
          ...prev,
          [source.id]: {
            id: result.job_id as string,
            source_id: source.id,
            status,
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

  /** 删除或停用。 */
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

  return (
    <div className="page-wrap pb-16">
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

      {message ? (
        <Alert tone={message.tone} className="mb-4">
          {message.text}
        </Alert>
      ) : null}

      {status ? (
        <Card className="mb-4">
          <div className="grid grid-cols-2 gap-4 text-center md:grid-cols-4">
            <div>
              <div className="label-mono">VECTOR · 向量库</div>
              <div className="mt-1 font-mono text-[12px] text-ink">
                {status.vector.backend} · {status.vector.mode}
              </div>
              <div className="mt-0.5 text-[11px] text-ink3">
                {status.vector.model} / {status.vector.dim} 维
              </div>
            </div>
            <div>
              <div className="label-mono">EMBED · 向量模型</div>
              <div className="mt-1 font-mono text-[12px] text-ink">
                {status.ai.embed.provider} / {status.ai.embed.model}
              </div>
              <div className="mt-0.5 text-[11px] text-ink3">{status.ai.embed.dim} 维</div>
            </div>
            <div>
              <div className="label-mono">CHAT · 对话模型</div>
              <div className="mt-1 font-mono text-[12px] text-ink">
                {status.ai.chat.provider}
              </div>
              <div className="mt-0.5 text-[11px] text-ink3">
                {status.ai.chat.model || "默认模型"}
              </div>
            </div>
            <div>
              <div className="label-mono">JOBS · 索引任务</div>
              <div className="mt-1 font-mono text-[12px] text-ink">
                待 {status.index_jobs.pending} · 跑 {status.index_jobs.running}
              </div>
              <div className="mt-0.5 text-[11px] text-ink3">
                完成 {status.index_jobs.done} · 失败 {status.index_jobs.failed}
              </div>
              {status.scan_jobs ? (
                <div className="mt-0.5 text-[11px] text-ink3">
                  扫描待 {status.scan_jobs.pending} · 跑 {status.scan_jobs.running}
                </div>
              ) : null}
            </div>
          </div>
        </Card>
      ) : null}

      {status?.embedding ? (
        <Card className="mb-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="label-mono">EMBEDDING PROFILES · 向量模型</div>
              <p className="mt-1 text-[12px] leading-relaxed text-ink3">
                切换新模型时旧模型继续服务，后台只补缺失分块并自动切换；切回曾用模型可直接复用历史向量。
              </p>
            </div>
            {isAdmin ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setProfileError(null);
                  setProfileModalOpen(true);
                }}
              >
                <IconPlus size={14} />
                登记模型
              </Button>
            ) : null}
          </div>
          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
            {embeddingProfiles.map((profile) => {
              const coverage = profile.coverage ?? { total: 0, embedded: 0, missing: 0, percent: 0 };
              const building = profile.status === "building";
              return (
                <div key={profile.id} className="rounded-[10px] border border-line bg-surface2/40 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-medium text-ink">{profile.name}</span>
                    {profile.is_active ? <Badge tone="ok">当前生效</Badge> : null}
                    {building ? <Badge tone="warn">后台补齐中</Badge> : null}
                    {profile.status === "failed" ? <Badge tone="danger">构建失败</Badge> : null}
                    <span className="font-mono text-[10.5px] text-ink3">
                      {profile.provider} / {profile.model} / {profile.dim} 维
                    </span>
                  </div>
                  <div className="mt-1 truncate font-mono text-[10.5px] text-ink3">
                    {profile.model_key}
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface">
                      <div className="h-full bg-accent" style={{ width: `${coverage.percent}%` }} />
                    </div>
                    <span className="shrink-0 font-mono text-[10.5px] text-ink3">
                      {coverage.embedded}/{coverage.total} · {coverage.percent}%
                    </span>
                  </div>
                  {profile.last_error ? (
                    <div className="mt-1 text-[11px] text-danger">{profile.last_error}</div>
                  ) : null}
                  {isAdmin && !profile.is_active ? (
                    <div className="mt-2 flex justify-end">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={profileBusyId === profile.id}
                        onClick={() => void handleSwitchProfile(profile)}
                      >
                        {profileBusyId === profile.id ? <Spinner size={13} /> : null}
                        {profile.status === "failed"
                          ? "重试并切换"
                          : coverage.missing > 0
                            ? "后台补齐并切换"
                            : "立即切换"}
                      </Button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </Card>
      ) : null}

      {loading ? <LoadingBlock label="正在读取数据源" /> : null}
      {error ? <Alert tone="danger">{error}</Alert> : null}

      {!loading && !error && sources.length === 0 ? (
        <Card>
          <EmptyState
            title="还没有数据源"
            description="新建一个本地目录、S3 或数据库数据源，或直接使用网页投递。"
            action={
              isAdmin ? (
                <Button size="sm" onClick={openCreate}>
                  <IconPlus size={14} />
                  新建数据源
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : null}

      <div className="grid grid-cols-1 gap-3">
        {sources.map((source) => {
          const busy = busyId === source.id;
          return (
            <Card key={source.id} className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[14px] font-medium text-ink">{source.name}</span>
                  <Badge tone={source.kind === "upload" ? "accent" : "neutral"}>
                    {KIND_LABEL[source.kind]}
                  </Badge>
                  <Badge tone={source.visibility === "public" ? "ok" : "warn"}>
                    {source.visibility === "public" ? "全员可读" : "受限"}
                  </Badge>
                  <Badge
                    tone={
                      source.require_review_effective ?? source.require_review ? "warn" : "ok"
                    }
                  >
                    入库：{reviewPolicyLabel(source)}
                  </Badge>
                  {!source.enabled ? <Badge tone="danger">已停用</Badge> : null}
                  {source.builtin ? <Badge>内置</Badge> : null}
                </div>
                <div className="mt-1 truncate font-mono text-[11px] text-ink3">
                  {configSummary(source)}
                </div>
                <div className="mt-1 flex flex-wrap gap-2 font-mono text-[10.5px] text-ink3">
                  <span>状态 {source.status}</span>
                  {source.last_scan_at ? (
                    <span>· 最近扫描 {formatRelative(source.last_scan_at)}</span>
                  ) : null}
                  {source.last_error ? (
                    <span className="text-danger">· {source.last_error}</span>
                  ) : null}
                </div>
                {(() => {
                  const job = scanJobs[source.id];
                  if (!job || (job.status !== "pending" && job.status !== "running")) {
                    return null;
                  }
                  const total = Number(job.progress.groups_total ?? 0);
                  const done = Number(job.progress.groups_done ?? 0);
                  const files = Number(job.progress.files_scanned ?? 0);
                  return (
                    <div className="mt-1 font-mono text-[10.5px] text-accent">
                      扫描任务{job.status === "pending" ? "排队中" : "进行中"}
                      {total > 0 ? ` · 分组 ${done}/${total}` : ""} · 已扫描 {files} 个文件
                    </div>
                  );
                })()}
              </div>
              <div className="flex flex-wrap items-center gap-2">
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
                {isAdmin && !source.builtin ? (
                  <>
                    <Button variant="ghost" size="sm" onClick={() => openEdit(source)} disabled={busy}>
                      编辑
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => void handleDelete(source)} disabled={busy}>
                      <IconClose size={14} />
                      {source.enabled ? "停用/删除" : "删除"}
                    </Button>
                  </>
                ) : null}
              </div>
            </Card>
          );
        })}
      </div>

      {/* 新建 / 编辑弹窗 */}
      <Modal
        open={modalOpen}
        onClose={() => !saving && setModalOpen(false)}
        title={editing ? "编辑数据源" : "新建数据源"}
        kicker="SOURCE CONFIG"
        description={editing ? "修改后会自动重建适配器并清空缓存。" : "敏感字段加密存储，接口只回显脱敏值。"}
        width="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setModalOpen(false)} disabled={saving}>
              取消
            </Button>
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
                placeholder="如：研发文档库 / 共享资料目录"
                disabled={saving}
              />
            </Field>
            <Field label="类型" hint={KIND_HINT[form.kind]}>
              <Select
                value={form.kind}
                onChange={(event) =>
                  setForm({ ...form, kind: event.target.value as FormState["kind"] })
                }
                disabled={saving || Boolean(editing)}
              >
                <option value="local">本地目录（含 NAS / U 盘 / 云盘挂载）</option>
                <option value="s3">对象存储 S3</option>
                <option value="database">外部数据库</option>
              </Select>
            </Field>
            <Field label="可见范围">
              <Select
                value={form.visibility}
                onChange={(event) =>
                  setForm({ ...form, visibility: event.target.value as FormState["visibility"] })
                }
                disabled={saving}
              >
                <option value="public">全员可读</option>
                <option value="restricted">受限（需在 ACL 中授权）</option>
              </Select>
            </Field>
            <Field label="分组策略">
              <Select
                value={form.group_strategy}
                onChange={(event) =>
                  setForm({
                    ...form,
                    group_strategy: event.target.value as FormState["group_strategy"],
                  })
                }
                disabled={saving}
              >
                <option value="top_dir">顶层目录 / 前缀各成一个集合</option>
                <option value="single">整个数据源作为一个集合</option>
              </Select>
            </Field>
            <Field
              label="入库审核策略"
              className="sm:col-span-2"
              hint="直通模式：扫描完成后自动去重、归入或创建集合并入队索引；人工审核模式：生成待审建议单，由管理员在入库审核台确认。"
            >
              <Select
                value={form.require_review}
                onChange={(event) =>
                  setForm({
                    ...form,
                    require_review: event.target.value as FormState["require_review"],
                  })
                }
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

          {form.kind === "local" ? (
            <Field label="根目录" hint="支持绝对路径，或相对仓库根目录的路径。">
              <Input
                value={form.root}
                onChange={(event) => setForm({ ...form, root: event.target.value })}
                placeholder="./mock_nas 或 /mnt/nas"
                disabled={saving}
              />
            </Field>
          ) : null}

          {form.kind === "s3" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Endpoint" className="sm:col-span-2">
                <Input
                  value={form.endpoint_url}
                  onChange={(event) => setForm({ ...form, endpoint_url: event.target.value })}
                  placeholder="https://oss-cn-hangzhou.aliyuncs.com 或 http://minio:9000"
                  disabled={saving}
                />
              </Field>
              <Field label="Region">
                <Input
                  value={form.region}
                  onChange={(event) => setForm({ ...form, region: event.target.value })}
                  disabled={saving}
                />
              </Field>
              <Field label="Bucket">
                <Input
                  value={form.bucket}
                  onChange={(event) => setForm({ ...form, bucket: event.target.value })}
                  disabled={saving}
                />
              </Field>
              <Field label="前缀 Prefix">
                <Input
                  value={form.prefix}
                  onChange={(event) => setForm({ ...form, prefix: event.target.value })}
                  placeholder="docs/"
                  disabled={saving}
                />
              </Field>
              <Field label="Access Key">
                <Input
                  value={form.access_key}
                  onChange={(event) => setForm({ ...form, access_key: event.target.value })}
                  disabled={saving}
                />
              </Field>
              <Field label="Secret Key" hint="编辑时保持 ****** 表示不修改。">
                <Input
                  type="password"
                  value={form.secret_key}
                  onChange={(event) => setForm({ ...form, secret_key: event.target.value })}
                  disabled={saving}
                />
              </Field>
              <Field label="Path Style" hint="MinIO 一般需要开启；云厂商通常关闭。">
                <Select
                  value={form.path_style ? "true" : "false"}
                  onChange={(event) => setForm({ ...form, path_style: event.target.value === "true" })}
                  disabled={saving}
                >
                  <option value="true">开启</option>
                  <option value="false">关闭</option>
                </Select>
              </Field>
            </div>
          ) : null}

          {form.kind === "database" ? (
            <div className="flex flex-col gap-3">
              <Field label="连接串 DSN" hint="PostgreSQL 示例：postgresql+asyncpg://user:pass@host:5432/dbname">
                <Input
                  value={form.dsn}
                  onChange={(event) => setForm({ ...form, dsn: event.target.value })}
                  disabled={saving}
                />
              </Field>
              <Field label="只读查询 SQL" hint="只允许单条 SELECT / WITH 语句，每行视为一份资料。">
                <Textarea
                  rows={3}
                  value={form.query}
                  onChange={(event) => setForm({ ...form, query: event.target.value })}
                  placeholder="SELECT id, title, content FROM reports WHERE content IS NOT NULL"
                  disabled={saving}
                />
              </Field>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Field label="主键列">
                  <Input
                    value={form.id_column}
                    onChange={(event) => setForm({ ...form, id_column: event.target.value })}
                    disabled={saving}
                  />
                </Field>
                <Field label="正文列">
                  <Input
                    value={form.content_column}
                    onChange={(event) => setForm({ ...form, content_column: event.target.value })}
                    disabled={saving}
                  />
                </Field>
                <Field label="名称列（可选）">
                  <Input
                    value={form.name_column}
                    onChange={(event) => setForm({ ...form, name_column: event.target.value })}
                    disabled={saving}
                  />
                </Field>
                <Field label="扩展名列（可选）">
                  <Input
                    value={form.ext_column}
                    onChange={(event) => setForm({ ...form, ext_column: event.target.value })}
                    placeholder=".md / .txt"
                    disabled={saving}
                  />
                </Field>
                <Field label="分组列（可选）">
                  <Input
                    value={form.group_column}
                    onChange={(event) => setForm({ ...form, group_column: event.target.value })}
                    placeholder="如 collection_id"
                    disabled={saving}
                  />
                </Field>
              </div>
            </div>
          ) : null}

          {formError ? <Alert tone="danger">{formError}</Alert> : null}
        </div>
      </Modal>

      {/* 登记向量模型档案 */}
      <Modal
        open={profileModalOpen}
        onClose={() => !profileSaving && setProfileModalOpen(false)}
        title="登记向量模型"
        kicker="EMBEDDING PROFILE"
        description="登记后可点击切换；后台只补缺失分块，期间旧模型继续服务，完成后自动切换。"
        width="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setProfileModalOpen(false)} disabled={profileSaving}>
              取消
            </Button>
            <Button onClick={() => void handleCreateProfile()} disabled={profileSaving}>
              {profileSaving ? <Spinner size={13} className="border-bg/40 border-t-bg" /> : null}
              保存
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="档案名称">
              <Input
                value={profileForm.name}
                onChange={(event) => setProfileForm({ ...profileForm, name: event.target.value })}
                placeholder="如：硅基流动 bge-m3"
                disabled={profileSaving}
              />
            </Field>
            <Field label="供应商">
              <Select
                value={profileForm.provider}
                onChange={(event) =>
                  setProfileForm({ ...profileForm, provider: event.target.value })
                }
                disabled={profileSaving}
              >
                <option value="openai-compatible">OpenAI 兼容接口</option>
                <option value="ollama">Ollama</option>
                <option value="mock">Mock（测试用）</option>
              </Select>
            </Field>
            <Field label="服务地址 BASE_URL" className="sm:col-span-2">
              <Input
                value={profileForm.base_url}
                onChange={(event) => setProfileForm({ ...profileForm, base_url: event.target.value })}
                placeholder="https://api.siliconflow.cn/v1"
                disabled={profileSaving || profileForm.provider === "mock"}
              />
            </Field>
            <Field label="API Key">
              <Input
                type="password"
                value={profileForm.api_key}
                onChange={(event) => setProfileForm({ ...profileForm, api_key: event.target.value })}
                placeholder="sk-..."
                disabled={profileSaving || profileForm.provider === "mock"}
              />
            </Field>
            <Field label="模型名称">
              <Input
                value={profileForm.model}
                onChange={(event) => setProfileForm({ ...profileForm, model: event.target.value })}
                placeholder="BAAI/bge-m3"
                disabled={profileSaving}
              />
            </Field>
            <Field label="向量维度" hint="必须与模型实际输出维度一致，例如 bge-m3 为 1024。">
              <Input
                type="number"
                min={1}
                max={8192}
                value={profileForm.dim}
                onChange={(event) =>
                  setProfileForm({ ...profileForm, dim: Number(event.target.value) || 1024 })
                }
                disabled={profileSaving}
              />
            </Field>
          </div>
          {profileError ? <Alert tone="danger">{profileError}</Alert> : null}
        </div>
      </Modal>
    </div>
  );
}
