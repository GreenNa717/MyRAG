"use client";

/**
 * 入库审核（仅管理员）。
 *
 * 默认「直通入库」：上传与扫描完成后自动去重、归入或创建集合并入队索引，
 * 这里保留已通过的审计记录；仅开启了「人工审核后入库」的数据源需要在此确认。
 *
 * 审核的原子单位是「投放批次」：
 *   左侧选批次 → 右侧看 AI 建议 → 勾选要入库的文件 → 批准或退回。
 * 批准后文件立即归属集合，切分与向量化在后台异步执行。
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useCurrentUser } from "@/components/session-provider";
import { Badge, docTypeTone, reviewTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, EmptyState, PageHeader } from "@/components/ui/card";
import { Alert, LoadingBlock, Spinner } from "@/components/ui/feedback";
import { Field, Input, Segmented, Select, Textarea } from "@/components/ui/form";
import { IconCheck, IconRefresh, IconServer } from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Pagination,
  TABLE_PAGE_SIZES,
  usePersistentPageSize,
} from "@/components/ui/pagination";
import {
  approveReview,
  getReview,
  listProjects,
  listReviewsPage,
  listSources,
  rejectReview,
  scanNas,
  scanSource,
  type ApprovePayload,
} from "@/lib/api";
import { DOC_TYPE_LABEL, REVIEW_STATUS_LABEL, formatBytes, formatRelative } from "@/lib/format";
import type {
  ApproveResult,
  DataSource,
  ProjectCard,
  ReviewDetail,
  ReviewSummary,
} from "@/lib/types";

/** 来源类型的中文角标。 */
const SOURCE_LABEL: Record<string, string> = {
  web_upload: "本地上传",
  nas_scan: "共享目录",
  local_scan: "本地目录",
  s3_scan: "对象存储",
  db_scan: "外部数据库",
};

/** 左侧列表的筛选状态。 */
type Tab = "pending" | "approved" | "rejected" | "all";

/** 集合建议的可编辑字段（输入框统一用字符串，提交时再转数字）。 */
interface ProposalDraft {
  name: string;
  competition: string;
  year: string;
  track: string;
  summary: string;
}

const EMPTY_DRAFT: ProposalDraft = { name: "", competition: "", year: "", track: "", summary: "" };

export default function ReviewPage() {
  const { user } = useCurrentUser();
  const [tab, setTab] = useState<Tab>("pending");
  const [reviews, setReviews] = useState<ReviewSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePersistentPageSize("reviews", TABLE_PAGE_SIZES, 20);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [switchedNotice, setSwitchedNotice] = useState<string | null>(null);
  const autoSwitched = useRef(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ReviewDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [target, setTarget] = useState<"new" | "existing">("new");
  const [existingProjectId, setExistingProjectId] = useState("");
  const [draft, setDraft] = useState<ProposalDraft>(EMPTY_DRAFT);
  const [projects, setProjects] = useState<ProjectCard[]>([]);

  const [submitting, setSubmitting] = useState(false);
  const [actionMessage, setActionMessage] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);
  const [approveResult, setApproveResult] = useState<ApproveResult | null>(null);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");

  const [scanning, setScanning] = useState(false);
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  const [sources, setSources] = useState<DataSource[]>([]);
  const [scanSourceId, setScanSourceId] = useState("");

  const isAdmin = user.role === "admin";

  /** 拉取审核单分页列表。selectFirst 仅在切换筛选时需要。 */
  const loadReviews = useCallback(
    async (status: Tab, selectFirst: boolean, targetPage = page, targetSize = pageSize) => {
      setListLoading(true);
      setListError(null);
      try {
        const result = await listReviewsPage(
          status,
          (Math.max(1, targetPage) - 1) * targetSize,
          targetSize,
        );
        setReviews(result.items);
        setTotal(result.total);
        // 默认直通入库模式下「待审核」常为 0：首次进入自动切到已入库审计记录
        if (status === "pending" && result.total === 0 && !autoSwitched.current) {
          autoSwitched.current = true;
          setSwitchedNotice("当前没有待人工审核的批次，已自动切换到「已入库」批次审计记录。");
          setTab("approved");
          return;
        }
        if (selectFirst) setSelectedId(result.items[0]?.id ?? null);
      } catch (err) {
        setListError(err instanceof Error ? err.message : "审核单读取失败");
      } finally {
        setListLoading(false);
      }
    },
    [page, pageSize],
  );

  useEffect(() => setPage(1), [tab, pageSize]);

  /** 切换筛选或翻页时清空右侧选择。 */
  useEffect(() => {
    if (!isAdmin) return;
    setSelectedId(null);
    setDetail(null);
    setApproveResult(null);
    setActionMessage(null);
    void loadReviews(tab, true, page, pageSize);
  }, [tab, page, pageSize, isAdmin, loadReviews]);

  /** 首次进入加载集合列表，供「加入已有集合」使用。 */
  useEffect(() => {
    if (!isAdmin) return;
    listProjects({ limit: 200 })
      .then(setProjects)
      .catch(() => setProjects([]));
  }, [isAdmin]);

  /** 加载可扫描的数据源（内置本地上传不需要扫描）。 */
  useEffect(() => {
    if (!isAdmin) return;
    listSources()
      .then((list) => {
        const scannable = list.filter((item) => item.kind !== "upload" && item.enabled);
        setSources(scannable);
        setScanSourceId((prev) => prev || scannable[0]?.id || "");
      })
      .catch(() => setSources([]));
  }, [isAdmin]);

  /** 选中审核单后拉取详情，并重置表单与勾选状态。 */
  useEffect(() => {
    if (!selectedId) return;
    let alive = true;
    setDetailLoading(true);
    setDetailError(null);
    setApproveResult(null);
    setActionMessage(null);

    getReview(selectedId)
      .then((data) => {
        if (!alive) return;
        setDetail(data);

        // 默认勾选全部文件；批次里被标记跳过的文件默认不勾
        const nextChecked: Record<string, boolean> = {};
        data.files.forEach((file) => {
          nextChecked[file.id] = data.status !== "rejected" && file.index_status !== "SKIPPED";
        });
        setChecked(nextChecked);

        // 用 AI 建议预填集合卡，管理员可随时改；上传时指定了目标集合则默认挂入该集合
        const proposal = data.ai_suggestion?.project_proposal;
        setDraft({
          name: proposal?.name ?? "",
          competition: proposal?.competition ?? "",
          year: proposal?.year ? String(proposal.year) : "",
          track: proposal?.track ?? "",
          summary: proposal?.summary ?? "",
        });
        const targetProjectId = data.ai_suggestion?.target_project_id ?? "";
        setTarget(targetProjectId ? "existing" : "new");
        setExistingProjectId(
          targetProjectId || data.ai_suggestion?.pairing_suggestions?.[0]?.project_id || "",
        );
      })
      .catch((err: unknown) => {
        if (alive) setDetailError(err instanceof Error ? err.message : "审核单详情读取失败");
      })
      .finally(() => {
        if (alive) setDetailLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [selectedId]);

  const files = detail?.files ?? [];
  const checkedIds = useMemo(() => files.filter((file) => checked[file.id]).map((file) => file.id), [files, checked]);
  const allChecked = files.length > 0 && checkedIds.length === files.length;
  const pending = detail?.status === "pending";

  /** 全选 / 全不选。 */
  function toggleAll() {
    const next: Record<string, boolean> = {};
    files.forEach((file) => {
      next[file.id] = !allChecked;
    });
    setChecked(next);
  }

  /** 批准入库。 */
  async function handleApprove() {
    if (!detail || !pending || checkedIds.length === 0) return;
    if (target === "existing" && !existingProjectId) {
      setActionMessage({ tone: "danger", text: "请先选择要加入的已有集合，或切换为「新建集合」。" });
      return;
    }

    setSubmitting(true);
    setActionMessage(null);
    try {
      const payload: ApprovePayload = { file_ids: checkedIds };

      if (target === "existing") {
        payload.project_id = existingProjectId;
      } else {
        payload.project = {
          name: draft.name.trim() || undefined,
          competition: draft.competition.trim() || undefined,
          year: draft.year.trim() ? Number(draft.year) : undefined,
          track: draft.track.trim() || undefined,
          summary: draft.summary.trim() || undefined,
          tags: detail.ai_suggestion?.project_proposal?.tags ?? [],
        };
      }

      const result = await approveReview(detail.id, payload);
      setApproveResult(result);
      setActionMessage(null);
      // 其他批次可能先一步获批，显示本次实际入库的文件和跳过原因。
      setChecked(Object.fromEntries(result.approved_file_ids.map((id) => [id, true])));
      setDetail({
        ...detail,
        status: "approved",
        ai_suggestion: { ...detail.ai_suggestion, duplicates: result.duplicates },
      });
      void loadReviews(tab, false, page, pageSize);
    } catch (err) {
      setActionMessage({ tone: "danger", text: err instanceof Error ? err.message : "批准失败" });
    } finally {
      setSubmitting(false);
    }
  }

  /** 退回批次。 */
  async function handleReject() {
    if (!detail) return;
    setSubmitting(true);
    try {
      await rejectReview(detail.id, rejectReason.trim());
      setChecked({});
      setDetail({ ...detail, status: "rejected" });
      setRejectOpen(false);
      setRejectReason("");
      setActionMessage({ tone: "ok", text: "已退回，批次不会进入知识库。" });
      void loadReviews(tab, false, page, pageSize);
    } catch (err) {
      setActionMessage({ tone: "danger", text: err instanceof Error ? err.message : "退回失败" });
    } finally {
      setSubmitting(false);
    }
  }

  /** 扫描数据源：直通模式自动入库；开启人工审核的数据源只生成待审批次。 */
  async function handleScan() {
    setScanning(true);
    setScanMessage(null);
    try {
      const result = scanSourceId ? await scanSource(scanSourceId) : await scanNas();
      setScanMessage(result.message);
      void loadReviews(tab, false, page, pageSize);
    } catch (err) {
      setScanMessage(err instanceof Error ? err.message : "扫描失败");
    } finally {
      setScanning(false);
    }
  }

  /* 非管理员：不渲染审核内容，只给一个返回入口 */
  if (!isAdmin) {
    return (
      <div className="page-wrap pb-16">
        <PageHeader kicker="REVIEW · 仅管理员" title="入库审核" />
        <Card>
          <EmptyState
            title="这里是管理员的入库审核区"
            description="开启人工审核后，批次入库需要管理员确认；普通成员可以先去对话页检索已入库资料。"
            action={
              <Link href="/chat">
                <Button size="sm">去提问</Button>
              </Link>
            }
          />
        </Card>
      </div>
    );
  }

  const suggestion = detail?.ai_suggestion;

  return (
    <div className="page-wrap-fluid pb-10">
      <PageHeader
        kicker="REVIEW · 入库审核"
        title="入库审核"
        description="默认直通入库：上传与扫描完成后自动去重、归入或创建集合并入队索引，这里保留已通过的审计记录。仅开启了「人工审核后入库」的数据源批次需要管理员确认。"
        actions={
          <>
            {sources.length > 0 ? (
              <Select
                value={scanSourceId}
                onChange={(event) => setScanSourceId(event.target.value)}
                wrapperClassName="w-[180px] max-w-[180px] shrink-0"
                className="h-9 text-[12.5px]"
                title="选择要扫描的数据源"
              >
                {sources.map((source) => (
                  <option key={source.id} value={source.id}>
                    {source.name}
                  </option>
                ))}
              </Select>
            ) : null}
            <Button variant="outline" size="sm" onClick={() => void handleScan()} disabled={scanning}>
              {scanning ? <Spinner size={13} /> : <IconServer size={14} />}
              扫描数据源
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void loadReviews(tab, false, page, pageSize)}>
              <IconRefresh size={14} />
              刷新
            </Button>
          </>
        }
      />

      {switchedNotice ? (
        <Alert tone="info" className="mb-3">{switchedNotice}</Alert>
      ) : null}
      {scanMessage ? (
        <Alert tone="info" className="mb-3">
          {scanMessage}
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-[380px_minmax(0,1fr)]">
        {/* 左：批次列表 */}
        <Card padded={false} className="flex flex-col overflow-hidden lg:sticky lg:top-3 lg:max-h-[calc(100dvh-120px)]">
          <div className="flex flex-col gap-3 border-b border-line px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-ink">批次列表</span>
              <span className="meta-mono tnum">共 {total} 条</span>
            </div>
            <Segmented
              value={tab}
              onChange={setTab}
              options={[
                { value: "pending", label: "待审" },
                { value: "approved", label: "已批" },
                { value: "rejected", label: "退回" },
                { value: "all", label: "全部" },
              ]}
              className="self-start"
            />
          </div>

          <ScrollArea className="min-h-0 flex-1" viewportClassName="p-2">
            {listLoading ? <LoadingBlock label="正在读取批次" /> : null}
            {listError ? <Alert tone="danger">{listError}</Alert> : null}
            {!listLoading && !listError && reviews.length === 0 ? (
              <div className="px-4 py-10 text-center text-[12.5px] leading-relaxed text-ink3">
                <p>这个筛选下没有批次。</p>
                <p className="mt-1">默认直通模式下新批次会自动入库，不再需要人工确认。</p>
                {tab === "pending" ? (
                  <Button size="sm" variant="outline" className="mt-3" onClick={() => setTab("approved")}>
                    查看已入库记录
                  </Button>
                ) : null}
              </div>
            ) : null}

            <ul className="flex flex-col gap-1">
              {reviews.map((review) => {
                const active = review.id === selectedId;
                return (
                  <li key={review.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(review.id)}
                      className={`w-full rounded-[10px] border px-3 py-3 text-left transition-colors duration-150 ${
                        active
                          ? "border-line2 bg-surface2"
                          : "border-transparent hover:border-line hover:bg-surface2"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="meta-mono min-w-0 truncate">
                          {SOURCE_LABEL[review.source_type] ?? review.source_type} ·{" "}
                          {review.origin_path ?? "本地上传"}
                        </span>
                        <Badge tone={reviewTone(review.status)} className="shrink-0 whitespace-nowrap">
                          {REVIEW_STATUS_LABEL[review.status] ?? review.status}
                        </Badge>
                      </div>
                      <p className="mt-1.5 line-clamp-2 text-[12.5px] leading-relaxed text-ink">
                        {review.summary}
                      </p>
                      <div className="mt-1.5 flex items-center gap-2 font-mono text-[10px] text-ink3">
                        <span>{review.file_count} 文件</span>
                        <span>·</span>
                        <span>{formatRelative(review.created_at)}</span>
                        {review.duplicate_count > 0 ? (
                          <span className="text-danger">· 重复 {review.duplicate_count}</span>
                        ) : null}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </ScrollArea>
          {total > 0 ? (
            <Pagination
              total={total}
              page={page}
              pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={setPageSize}
              pageSizeOptions={TABLE_PAGE_SIZES}
              storageKey="reviews"
              compact
            />
          ) : null}
        </Card>

        {/* 右：批次详情 */}
        <Card padded={false} className="min-h-[460px] overflow-hidden">
          {!selectedId ? (
            <EmptyState title="选择左侧一条建议单" description="选中后可查看 AI 建议、勾选文件并完成批准。" />
          ) : detailLoading ? (
            <LoadingBlock label="正在读取建议单" />
          ) : detailError ? (
            <div className="p-6">
              <Alert tone="danger">{detailError}</Alert>
            </div>
          ) : detail ? (
            <div className="flex flex-col">
              {/* 详情头部 */}
              <div className="border-b border-line px-6 py-4">
                <div className="text-[12px] font-medium text-ink3">
                  {SOURCE_LABEL[detail.batch.source_type ?? ""] ?? "SOURCE"} ·{" "}
                  {detail.batch.origin_path ?? "本地上传"}
                </div>
                <h2 className="mt-1 text-[19px] font-semibold text-ink">
                  {suggestion?.project_proposal?.name || suggestion?.scan_group || "未命名批次"}
                </h2>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Badge tone={reviewTone(detail.status)}>
                    {REVIEW_STATUS_LABEL[detail.status] ?? detail.status}
                  </Badge>
                  <Badge>{detail.files.length} 个候选文件</Badge>
                  {suggestion?.stats?.total_bytes ? (
                    <Badge>{formatBytes(suggestion.stats.total_bytes)}</Badge>
                  ) : null}
                </div>
                {detail.user_note ? (
                  <p className="mt-3 max-w-[620px] text-[12px] leading-relaxed text-ink2">
                    附言：{detail.user_note}
                  </p>
                ) : null}
              </div>

              <div className="flex flex-col gap-5 px-6 py-5">
                {actionMessage ? <Alert tone={actionMessage.tone}>{actionMessage.text}</Alert> : null}

                {approveResult ? (
                  <div className="flex flex-wrap items-center justify-center gap-3 rounded-[10px] border border-ok/35 bg-ok-soft px-4 py-3 text-center">
                    <span className="text-[12.5px] text-ok">
                      {approveResult.project_id
                        ? `已批准 ${approveResult.approved_count} 个文件加入「${approveResult.project_name}」，正在后台索引`
                        : "所选文件均已入库，无需重复创建集合"}
                      {approveResult.skipped_count > 0 ? `，跳过 ${approveResult.skipped_count} 个（重复 ${approveResult.duplicate_count} 个）` : ""}
                    </span>
                    {approveResult.project_id ? (
                      <Link href={`/archive/${approveResult.project_id}`}>
                        <Button size="sm" variant="outline">
                          查看集合
                        </Button>
                      </Link>
                    ) : null}
                  </div>
                ) : null}

                {/* AI 统计与建议 */}
                {suggestion?.stats ? (
                  <div className="grid grid-cols-3 gap-2 rounded-[10px] border border-line bg-surface2 px-3 py-2.5">
                    <div>
                      <div className="tnum text-[18px] font-semibold text-ink">{suggestion.stats.file_count ?? 0}</div>
                      <div className="text-[12px] font-medium text-ink3">文件</div>
                    </div>
                    <div>
                      <div className="tnum text-[18px] font-semibold text-ink">{suggestion.stats.code_count ?? 0}</div>
                      <div className="text-[12px] font-medium text-ink3">源码</div>
                    </div>
                    <div>
                      <div className="tnum text-[18px] font-semibold text-ink">{suggestion.stats.report_count ?? 0}</div>
                      <div className="text-[12px] font-medium text-ink3">文档</div>
                    </div>
                  </div>
                ) : null}

                {/* 目标集合 */}
                <section className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[12px] font-medium text-ink3">TARGET · 入库目标</span>
                    <Segmented
                      value={target}
                      onChange={(value) => setTarget(value)}
                      options={[
                        { value: "new", label: "新建集合" },
                        { value: "existing", label: "加入已有" },
                      ]}
                    />
                  </div>

                  {target === "new" ? (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Field label="集合名称" className="sm:col-span-2">
                        <Input
                          value={draft.name}
                          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                          placeholder="如：产品需求文档 / 论文资料"
                          disabled={!pending}
                        />
                      </Field>
                      <Field label="分类">
                        <Input
                          value={draft.competition}
                          onChange={(event) => setDraft({ ...draft, competition: event.target.value })}
                          placeholder="如：算法 / 产品 / 市场研究"
                          disabled={!pending}
                        />
                      </Field>
                      <Field label="年份">
                        <Input
                          value={draft.year}
                          onChange={(event) => setDraft({ ...draft, year: event.target.value })}
                          placeholder="如：2025"
                          inputMode="numeric"
                          disabled={!pending}
                        />
                      </Field>
                      <Field label="专题 / 子分类">
                        <Input
                          value={draft.track}
                          onChange={(event) => setDraft({ ...draft, track: event.target.value })}
                          placeholder="如：图像识别 / 接口设计"
                          disabled={!pending}
                        />
                      </Field>
                      <Field label="一句话摘要" className="sm:col-span-2">
                        <Textarea
                          rows={2}
                          value={draft.summary}
                          onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
                          placeholder="给未来的成员留一句说明（可选）"
                          disabled={!pending}
                        />
                      </Field>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      <Field label="选择集合">
                        <Select
                          value={existingProjectId}
                          onChange={(event) => setExistingProjectId(event.target.value)}
                          disabled={!pending}
                        >
                          <option value="">选择已有集合</option>
                          {projects.map((project) => (
                            <option key={project.id} value={project.id}>
                              {project.name}
                              {project.year ? `（${project.year}）` : ""}
                              {project.status === "archived" ? " · 已归档" : ""}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      {suggestion?.pairing_suggestions?.length ? (
                        <p className="text-center text-[11px] text-ink3">
                          AI 猜测最接近：
                          {suggestion.pairing_suggestions
                            .map((item) => `${item.project_name}（${item.score}）`)
                            .join("、")}
                        </p>
                      ) : null}
                    </div>
                  )}
                </section>

                {/* 问题与重复项 */}
                {suggestion?.duplicates?.length ? (
                  <section className="rounded-[10px] border border-line bg-surface2 px-4 py-3">
                    <div className="text-[12px] font-medium text-ink3">DUPLICATES · 精确重复 {suggestion.duplicates.length}</div>
                    <ul className="mt-1 flex flex-col gap-1">
                      {suggestion.duplicates.map((item) => (
                        <li key={item.relative_path} className="text-[11.5px] leading-relaxed text-ink2">
                          <span className="font-mono text-[10px] text-danger">DUP</span>{" "}
                          {item.relative_path}
                          <span className="text-ink3"> → {item.existing_file_name ?? "本批次内重复"}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}

                {suggestion?.similar_versions?.length ? (
                  <section className="rounded-[10px] border border-line bg-surface2 px-4 py-3">
                    <div className="text-[12px] font-medium text-ink3">SIMILAR · 疑似旧版 {suggestion.similar_versions.length}</div>
                    <ul className="mt-1 flex flex-col gap-1">
                      {suggestion.similar_versions.slice(0, 5).map((item) => (
                        <li key={item.relative_path} className="text-[11.5px] leading-relaxed text-ink2">
                          <span className="font-mono text-[10px] text-warn">SIM</span>{" "}
                          {item.relative_path}
                          <span className="text-ink3">
                            {" "}
                            ↔ {item.existing_file_name} · 相似度 {item.score} ·{" "}
                            {{ current: "本次较新", existing: "历史较新", equal: "修改时间相同", unknown: "修改时间未知" }[item.newer]} ·{" "}
                            {item.completeness === "unknown" ? "完整度未知" : (
                              <>本次 {item.current_lines} 行，历史 {item.existing_lines} 行
                                {item.completeness === "equal" ? "，行数相同" : ""}</>
                            )}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}

                {suggestion?.issues?.length ? (
                  <section className="rounded-[10px] border border-warn/35 bg-warn-soft px-4 py-3">
                    <div className="text-[12px] font-medium text-ink3">ISSUES · 未处理 {suggestion.issues.length}</div>
                    <ul className="mt-1 flex flex-col gap-1">
                      {suggestion.issues.map((issue) => (
                        <li key={`${issue.relative_path}-${issue.reason}`} className="text-[11.5px] leading-relaxed text-ink2">
                          <span className="font-mono text-[10px] text-warn">SKIP</span>{" "}
                          {issue.relative_path} · {issue.reason}
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}

                {/* 文件清单 */}
                <section className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[12px] font-medium text-ink3">
                      FILES · 勾选入库（{checkedIds.length}/{files.length}）
                    </span>
                    <Button variant="ghost" size="sm" onClick={toggleAll} disabled={!pending}>
                      {allChecked ? "全不选" : "全选"}
                    </Button>
                  </div>

                  <ul className="flex flex-col gap-1">
                    {files.map((file) => {
                      const isChecked = Boolean(checked[file.id]);
                      return (
                        <li key={file.id}>
                          <label
                            className={`flex cursor-pointer items-start gap-3 rounded-[10px] border px-3 py-2 transition-colors duration-150 ${
                              isChecked ? "border-line bg-surface" : "border-transparent bg-surface2"
                            } ${pending ? "hover:border-line2" : "cursor-default"}`}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              disabled={!pending}
                              onChange={(event) =>
                                setChecked((prev) => ({ ...prev, [file.id]: event.target.checked }))
                              }
                              className="mt-1 h-3.5 w-3.5 shrink-0"
                              style={{ accentColor: "var(--accent)" }}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="truncate text-[12.5px] text-ink">{file.file_name}</span>
                                <Badge tone={docTypeTone(file.doc_type)}>
                                  {DOC_TYPE_LABEL[file.doc_type] ?? file.doc_type}
                                </Badge>
                                {file.language ? <Badge>{file.language}</Badge> : null}
                              </div>
                              <div className="mt-0.5 truncate font-mono text-[10px] text-ink3">
                                {file.relative_path} · {formatBytes(file.file_size)}
                                {file.origin_archive ? ` · 来自 ${file.origin_archive}` : ""}
                              </div>
                            </div>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              </div>

              {/* 底部操作条 */}
              <div className="flex flex-wrap items-center justify-center gap-2 border-t border-line px-6 py-4">
                {pending ? (
                  <>
                    <Button onClick={() => void handleApprove()} disabled={submitting || checkedIds.length === 0}>
                      {submitting ? <Spinner size={13} className="border-bg/40 border-t-bg" /> : <IconCheck size={15} />}
                      批准 {checkedIds.length} 个文件入库
                    </Button>
                    <Button variant="danger" onClick={() => setRejectOpen(true)} disabled={submitting}>
                      退回批次
                    </Button>
                  </>
                ) : (
                  <span className="text-[12px] font-medium text-ink3">该批次已处理，不可重复操作</span>
                )}
              </div>
            </div>
          ) : (
            <EmptyState title="建议单读取失败" description="请刷新列表后重试。" />
          )}
        </Card>
      </div>

      {/* 退回理由弹窗 */}
      <Modal
        open={rejectOpen}
        onClose={() => setRejectOpen(false)}
        title="退回这条批次？"
        kicker="REJECT"
        description="文件不会进入知识库，批次仍保留在审核记录里。"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRejectOpen(false)} disabled={submitting}>
              取消
            </Button>
            <Button variant="danger" onClick={() => void handleReject()} disabled={submitting}>
              {submitting ? <Spinner size={13} /> : null}
              确认退回
            </Button>
          </>
        }
      >
        <Field label="退回原因（可选）" hint="写清原因，方便上传人下次补正。">
          <Textarea
            rows={3}
            value={rejectReason}
            onChange={(event) => setRejectReason(event.target.value)}
            placeholder="如：压缩包里都是编译产物，请重新整理源码后再上传。"
          />
        </Field>
      </Modal>
    </div>
  );
}
