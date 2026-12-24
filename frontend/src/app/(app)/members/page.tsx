"use client";

/**
 * 成员管理页（仅管理员）。
 *
 * 账号的生命周期都在这一页处理：
 *   * 建号：新成员加入时创建账号；
 *   * 改角色：在管理员 / 普通成员之间切换；
 *   * 停用账号：把停用账号置为 graduated（兼容枚举），禁止登录但保留历史署名；
 *   * 重置密码：成员忘记密码时由管理员直接设新密码。
 *
 * 页面自身不做权限判断的兜底逻辑，真正拦截在后端；这里只负责把
 * 非管理员引到一句清晰提示上，避免出现满屏报错。
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import { useCurrentUser } from "@/components/session-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardTitle, EmptyState, PageHeader } from "@/components/ui/card";
import { Alert, LoadingBlock } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/form";
import { IconPlus, IconRefresh, IconSearch } from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import {
  Pagination,
  TABLE_PAGE_SIZES,
  alignPageSize,
  usePersistentPageSize,
} from "@/components/ui/pagination";
import { useGridColumns, usePersistentView, ViewToggle } from "@/components/ui/view-toggle";
import { createUser, listUsers, updateUser } from "@/lib/api";
import { formatRelative } from "@/lib/format";
import type { User } from "@/lib/types";

/** 新建成员表单的初始值。 */
const EMPTY_FORM = {
  username: "",
  display_name: "",
  password: "",
  role: "member" as "member" | "admin",
};

export default function MembersPage() {
  const { user } = useCurrentUser();
  const isAdmin = user.role === "admin";

  const [members, setMembers] = useState<User[]>([]);
  const [loading, setLoading] = useState(isAdmin);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** 正在处理中的成员 id，用于禁用该行按钮，避免重复提交。 */
  const [busyId, setBusyId] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [passwordTarget, setPasswordTarget] = useState<User | null>(null);
  const [newPassword, setNewPassword] = useState("");

  const [keyword, setKeyword] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [view, setView] = usePersistentView("members", "card");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePersistentPageSize("members", TABLE_PAGE_SIZES, 10);
  const { ref: cardGridRef, columns: cardColumns } = useGridColumns<HTMLDivElement>();
  const effectivePageSize = view === "card" ? alignPageSize(pageSize, cardColumns) : pageSize;

  useEffect(() => setPage(1), [keyword, roleFilter, statusFilter, effectivePageSize, view]);

  const filteredMembers = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return members.filter((member) => {
      if (roleFilter !== "all" && member.role !== roleFilter) return false;
      if (statusFilter !== "all" && member.status !== statusFilter) return false;
      if (!query) return true;
      return (
        member.display_name.toLowerCase().includes(query) ||
        member.username.toLowerCase().includes(query)
      );
    });
  }, [members, keyword, roleFilter, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredMembers.length / effectivePageSize));
  const safePage = Math.min(page, totalPages);
  const pagedMembers = filteredMembers.slice(
    (safePage - 1) * effectivePageSize,
    safePage * effectivePageSize,
  );

  /** 拉取成员列表。 */
  const load = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    setError(null);
    try {
      setMembers(await listUsers());
    } catch (err) {
      setError(err instanceof Error ? err.message : "成员列表读取失败");
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 提交新建成员。 */
  async function handleCreate() {
    if (!form.username.trim() || !form.display_name.trim() || form.password.length < 6) {
      setFormError("账号、姓名必填，密码至少 6 位");
      return;
    }
    setCreating(true);
    setFormError(null);
    try {
      const created = await createUser({
        username: form.username.trim(),
        display_name: form.display_name.trim(),
        password: form.password,
        role: form.role,
      });
      setMembers((prev) => [...prev, created]);
      setCreateOpen(false);
      setForm({ ...EMPTY_FORM });
      setNotice(`已创建成员 ${created.display_name}（@${created.username}）`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "创建失败");
    } finally {
      setCreating(false);
    }
  }

  /** 统一处理成员字段修改，成功后用返回值覆盖列表里的那一行。 */
  async function patchMember(target: User, payload: Parameters<typeof updateUser>[1], tip: string) {
    setBusyId(target.id);
    setError(null);
    setNotice(null);
    try {
      const updated = await updateUser(target.id, payload);
      setMembers((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setNotice(tip);
    } catch (err) {
      setError(err instanceof Error ? err.message : "修改失败");
    } finally {
      setBusyId(null);
    }
  }

  /** 提交密码重置。 */
  async function handleResetPassword() {
    if (!passwordTarget) return;
    if (newPassword.length < 6) {
      setFormError("新密码至少 6 位");
      return;
    }
    await patchMember(passwordTarget, { password: newPassword }, `已重置 ${passwordTarget.display_name} 的密码`);
    setPasswordTarget(null);
    setNewPassword("");
    setFormError(null);
  }

  function renderRoleSelect(member: User, busy: boolean) {
    return (
      <Select
        value={member.role}
        disabled={busy}
        onChange={(event) =>
          void patchMember(
            member,
            { role: event.target.value as "member" | "admin" },
            `${member.display_name} 的角色已更新`,
          )
        }
        wrapperClassName="w-[126px] shrink-0"
        className="h-9 text-[12.5px]"
        aria-label={`${member.display_name} 的角色`}
      >
        <option value="member">普通成员</option>
        <option value="admin">管理员</option>
      </Select>
    );
  }

  function renderMemberActions(member: User, busy: boolean, graduated: boolean) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => {
            setPasswordTarget(member);
            setNewPassword("");
            setFormError(null);
          }}
        >
          重置密码
        </Button>
        <Button
          variant={graduated ? "subtle" : "danger"}
          size="sm"
          disabled={busy || member.id === user.id}
          title={member.id === user.id ? "不能停用自己的账号" : undefined}
          onClick={() =>
            void patchMember(
              member,
              { status: graduated ? "active" : "graduated" },
              graduated
                ? `${member.display_name} 已恢复启用`
                : `${member.display_name} 已停用`,
            )
          }
        >
          {graduated ? "恢复启用" : "停用账号"}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="page-wrap pb-16">
        <PageHeader kicker="MEMBERS · 成员" title="成员管理" description="这一页只对管理员开放。" />
        <Card>
          <EmptyState
            title="没有管理权限"
            description="成员建号、停用/恢复与密码重置都由管理员处理，需要变更时联系管理员即可。"
          />
        </Card>
      </div>
    );
  }

  const activeCount = members.filter((item) => item.status === "active").length;

  return (
    <div className="page-wrap pb-16">
      <PageHeader
        kicker="MEMBERS · 成员名册"
        title="成员管理"
        description="启用账号可以登录与上传文档；停用后账号立即失效，但历史署名永久保留。"
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
              <IconRefresh size={14} />
              刷新
            </Button>
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <IconPlus size={14} />
              新建成员
            </Button>
          </>
        }
      />

      {error ? <Alert tone="danger" className="mb-4">{error}</Alert> : null}
      {notice ? <Alert tone="ok" className="mb-4">{notice}</Alert> : null}

      {loading && members.length === 0 ? <LoadingBlock label="正在读取成员名册" /> : null}

      {members.length > 0 ? (
        <Card padded={false} className="overflow-hidden">
          <div className="flex flex-col gap-2.5 border-b border-line px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle
                label="ROSTER"
                title="成员名册"
                right={
                  <div className="flex items-center gap-1.5">
                    <Badge tone="ok">可用 {activeCount}</Badge>
                    <Badge>共 {members.length}</Badge>
                  </div>
                }
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[180px] flex-1">
                <IconSearch size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink3" />
                <Input
                  value={keyword}
                  onChange={(event) => setKeyword(event.target.value)}
                  placeholder="搜索显示名或账号"
                  className="h-9 pl-8 text-[12.5px]"
                  aria-label="搜索成员"
                />
              </div>
              <Select
                value={roleFilter}
                onChange={(event) => setRoleFilter(event.target.value)}
                wrapperClassName="w-[120px] shrink-0"
                className="h-9 text-[12.5px]"
                aria-label="筛选角色"
              >
                <option value="all">全部角色</option>
                <option value="admin">管理员</option>
                <option value="member">普通成员</option>
              </Select>
              <Select
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
                wrapperClassName="w-[120px] shrink-0"
                className="h-9 text-[12.5px]"
                aria-label="筛选状态"
              >
                <option value="all">全部状态</option>
                <option value="active">可用</option>
                <option value="graduated">已停用</option>
              </Select>
              <ViewToggle value={view} onChange={setView} className="ml-auto" />
            </div>
          </div>

          {pagedMembers.length === 0 ? (
            <EmptyState
              title="没有匹配的成员"
              description="换个关键词，或清空角色与状态筛选。"
              action={
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setKeyword("");
                    setRoleFilter("all");
                    setStatusFilter("all");
                  }}
                >
                  清空筛选
                </Button>
              }
            />
          ) : view === "card" ? (
            <div ref={cardGridRef} className="grid grid-cols-1 gap-3 p-4 md:grid-cols-2 xl:grid-cols-3">
              {pagedMembers.map((member) => {
                const graduated = member.status === "graduated";
                const busy = busyId === member.id;
                return (
                  <div key={member.id} className="card flex flex-col gap-2.5 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[14px] font-semibold text-ink">{member.display_name}</span>
                          <span className="meta-mono">@{member.username}</span>
                        </div>
                        <div className="meta-mono mt-0.5">
                          {member.cohort_year ? `分组备注 ${member.cohort_year} · ` : ""}
                          {graduated ? "历史署名保留" : "可登录"}
                        </div>
                      </div>
                      <Badge tone={graduated ? "neutral" : "ok"} className="shrink-0 whitespace-nowrap">
                        {graduated ? "已停用" : "可用"}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[12px] text-ink3">角色</span>
                      {renderRoleSelect(member, busy)}
                    </div>
                    <div className="hairline flex flex-wrap items-center justify-end gap-2 pt-2.5">
                      {renderMemberActions(member, busy, graduated)}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] border-collapse text-left text-[12.5px]">
                <thead>
                  <tr className="border-b border-line bg-surface2/60 text-[11.5px] text-ink3">
                    <th className="px-4 py-2.5 font-medium">成员</th>
                    <th className="px-3 py-2.5 font-medium">角色</th>
                    <th className="px-3 py-2.5 font-medium">状态</th>
                    <th className="px-3 py-2.5 font-medium">备注</th>
                    <th className="px-4 py-2.5 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedMembers.map((member) => {
                    const graduated = member.status === "graduated";
                    const busy = busyId === member.id;
                    return (
                      <tr key={member.id} className="border-b border-line/70 transition-colors hover:bg-surface2/40">
                        <td className="px-4 py-2.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-ink">{member.display_name}</span>
                            <span className="meta-mono">@{member.username}</span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5">{renderRoleSelect(member, busy)}</td>
                        <td className="px-3 py-2.5">
                          <Badge tone={graduated ? "neutral" : "ok"} className="whitespace-nowrap">
                            {graduated ? "已停用" : "可用"}
                          </Badge>
                        </td>
                        <td className="meta-mono px-3 py-2.5">
                          {member.cohort_year ? `分组备注 ${member.cohort_year} · ` : ""}
                          {graduated ? "历史署名保留" : "可登录"}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="flex justify-end">{renderMemberActions(member, busy, graduated)}</div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <Pagination
            total={filteredMembers.length}
            page={safePage}
            pageSize={effectivePageSize}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
            pageSizeStep={view === "card" ? cardColumns : 1}
            pageSizeOptions={TABLE_PAGE_SIZES}
            storageKey="members"
          />
        </Card>
      ) : null}

      {members.length > 0 ? (
        <p className="meta-mono mt-3">
          共 {members.length} 个账号 · 最近刷新 {formatRelative(new Date().toISOString())}
        </p>
      ) : null}

      {/* 新建成员 */}
      <Modal
        open={createOpen}
        onClose={() => {
          setCreateOpen(false);
          setFormError(null);
        }}
        title="新建成员"
        kicker="NEW MEMBER · 建号"
        description="账号用于登录，姓名用于历史署名。"
        footer={
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setCreateOpen(false);
                setFormError(null);
              }}
              disabled={creating}
            >
              取消
            </Button>
            <Button size="sm" onClick={() => void handleCreate()} disabled={creating}>
              {creating ? "正在创建…" : "创建账号"}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="姓名 / 显示名">
              <Input
                value={form.display_name}
                onChange={(event) => setForm({ ...form, display_name: event.target.value })}
                placeholder="例：张三"
              />
            </Field>
            <Field label="登录账号">
              <Input
                value={form.username}
                onChange={(event) => setForm({ ...form, username: event.target.value })}
                placeholder="拼音、工号或邮箱前缀"
                autoComplete="off"
              />
            </Field>
            <Field label="初始密码" hint="至少 6 位，登录后可自行修改。">
              <Input
                type="password"
                value={form.password}
                onChange={(event) => setForm({ ...form, password: event.target.value })}
                autoComplete="new-password"
              />
            </Field>
          </div>

          <Field label="角色">
            <Select
              value={form.role}
              onChange={(event) => setForm({ ...form, role: event.target.value as "member" | "admin" })}
            >
              <option value="member">普通成员</option>
              <option value="admin">管理员</option>
            </Select>
          </Field>

          {formError ? <Alert tone="danger">{formError}</Alert> : null}
        </div>
      </Modal>

      {/* 重置密码 */}
      <Modal
        open={Boolean(passwordTarget)}
        onClose={() => setPasswordTarget(null)}
        title={`重置密码 · ${passwordTarget?.display_name ?? ""}`}
        kicker="RESET PASSWORD"
        description="设置后请第一时间告知本人，旧密码立即失效。"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setPasswordTarget(null)}>
              取消
            </Button>
            <Button size="sm" onClick={() => void handleResetPassword()}>
              确认重置
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label="新密码" hint="至少 6 位。">
            <Input
              type="password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              autoComplete="new-password"
            />
          </Field>
          {formError ? <Alert tone="danger">{formError}</Alert> : null}
        </div>
      </Modal>
    </div>
  );
}
