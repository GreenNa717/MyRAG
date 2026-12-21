"use client";

/**
 * 成员管理页（仅管理员）。
 *
 * 团队账号的生命周期都在这一页处理：
 *   * 建号：新队员入队时创建账号；
 *   * 改角色：在队长 / 普通队员之间切换；
 *   * 毕业归档：把离队账号置为 graduated，禁止登录但保留历史署名；
 *   * 重置密码：队员忘记密码时由管理员直接设新密码。
 *
 * 页面自身不做权限判断的兜底逻辑，真正拦截在后端；这里只负责把
 * 非管理员引到一句清晰提示上，避免出现满屏报错。
 */

import { useCallback, useEffect, useState } from "react";

import { useCurrentUser } from "@/components/session-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardTitle, EmptyState, PageHeader } from "@/components/ui/card";
import { Alert, LoadingBlock } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/form";
import { IconPlus, IconRefresh } from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import { createUser, listUsers, updateUser } from "@/lib/api";
import { formatRelative } from "@/lib/format";
import type { User } from "@/lib/types";

/** 新建成员表单的初始值。 */
const EMPTY_FORM = {
  username: "",
  display_name: "",
  password: "",
  role: "member" as "member" | "admin",
  cohort_year: "",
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
        cohort_year: form.cohort_year ? Number(form.cohort_year) : null,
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

  if (!isAdmin) {
    return (
      <div className="page-wrap pb-16">
        <PageHeader kicker="MEMBERS · 成员" title="成员管理" description="这一页只对管理员开放。" />
        <Card>
          <EmptyState
            title="没有管理权限"
            description="成员建号、毕业归档与密码重置都由管理员处理，需要变更时找队长即可。"
          />
        </Card>
      </div>
    );
  }

  const activeCount = members.filter((item) => item.status === "active").length;

  return (
    <div className="page-wrap pb-16">
      <PageHeader
        kicker="MEMBERS · 队伍名册"
        title="成员管理"
        description="在队成员可以登录与投递资料；毕业归档后账号立即失效，但历史署名永久保留。"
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
        <Card>
          <CardTitle
            label="ROSTER"
            title="成员名册"
            right={<Badge tone="ok">在队 {activeCount}</Badge>}
          />

          <div className="mt-5 flex flex-col divide-y divide-[var(--line)]">
            {members.map((member) => {
              const graduated = member.status === "graduated";
              const busy = busyId === member.id;
              return (
                <div
                  key={member.id}
                  className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:gap-4"
                >
                  {/* 身份 */}
                  <div className="min-w-0 flex-1 text-center sm:text-left">
                    <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start">
                      <span className="text-[14px] font-medium text-ink">{member.display_name}</span>
                      <span className="font-mono text-[10.5px] text-ink3">@{member.username}</span>
                      {graduated ? <Badge tone="neutral">已毕业</Badge> : null}
                    </div>
                    <div className="mt-1 font-mono text-[10.5px] text-ink3">
                      {member.cohort_year ? `${member.cohort_year} 届 · ` : ""}
                      {graduated ? "历史署名保留" : "可登录"}
                    </div>
                  </div>

                  {/* 角色 */}
                  <div className="mx-auto w-[132px] shrink-0">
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
                      aria-label={`${member.display_name} 的角色`}
                    >
                      <option value="member">普通队员</option>
                      <option value="admin">管理员</option>
                    </Select>
                  </div>

                  {/* 操作 */}
                  <div className="flex shrink-0 flex-wrap items-center justify-center gap-2">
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
                      title={member.id === user.id ? "不能把自己归档" : undefined}
                      onClick={() =>
                        void patchMember(
                          member,
                          { status: graduated ? "active" : "graduated" },
                          graduated
                            ? `${member.display_name} 已恢复在队状态`
                            : `${member.display_name} 已办理毕业归档`,
                        )
                      }
                    >
                      {graduated ? "恢复在队" : "毕业归档"}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      ) : null}

      {members.length > 0 ? (
        <p className="mt-6 text-center font-mono text-[10.5px] text-ink3">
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
            <Field label="姓名 / 署名">
              <Input
                value={form.display_name}
                onChange={(event) => setForm({ ...form, display_name: event.target.value })}
                placeholder="例：24届张三"
              />
            </Field>
            <Field label="登录账号">
              <Input
                value={form.username}
                onChange={(event) => setForm({ ...form, username: event.target.value })}
                placeholder="拼音或学号"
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
            <Field label="届别（选填）">
              <Input
                value={form.cohort_year}
                onChange={(event) => setForm({ ...form, cohort_year: event.target.value })}
                placeholder="例：2024"
                inputMode="numeric"
              />
            </Field>
          </div>

          <Field label="角色">
            <Select
              value={form.role}
              onChange={(event) => setForm({ ...form, role: event.target.value as "member" | "admin" })}
            >
              <option value="member">普通队员</option>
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
