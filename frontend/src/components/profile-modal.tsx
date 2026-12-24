"use client";

/**
 * 个人设置弹窗：修改显示名，或凭旧密码修改登录密码。
 * 保存成功后立即同步 Context 与本地缓存，无需重新登录。
 */

import { useEffect, useState } from "react";

import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { ApiError, updateMe } from "@/lib/api";
import { useCurrentUser } from "@/components/session-provider";

export function ProfileModal({
  open,
  onClose,
  onLogout,
}: {
  open: boolean;
  onClose: () => void;
  onLogout?: () => void;
}) {
  const { user, updateUser } = useCurrentUser();
  const [displayName, setDisplayName] = useState(user.display_name);
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!open) return;
    setDisplayName(user.display_name);
    setOldPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setError("");
    setNotice("");
  }, [open, user.display_name]);

  async function submit() {
    setError("");
    setNotice("");
    const name = displayName.trim();
    if (!name) {
      setError("显示名不能为空");
      return;
    }
    const changingName = name !== user.display_name;
    const changingPassword = Boolean(newPassword || oldPassword || confirmPassword);
    if (!changingName && !changingPassword) {
      setNotice("没有需要保存的修改");
      return;
    }
    if (changingPassword) {
      if (!oldPassword) {
        setError("修改密码需要填写旧密码");
        return;
      }
      if (newPassword.length < 6) {
        setError("新密码至少 6 位");
        return;
      }
      if (newPassword !== confirmPassword) {
        setError("两次输入的新密码不一致");
        return;
      }
    }
    setSaving(true);
    try {
      const updated = await updateMe({
        ...(changingName ? { display_name: name } : {}),
        ...(changingPassword ? { old_password: oldPassword, new_password: newPassword } : {}),
      });
      updateUser(updated);
      setOldPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setNotice(changingPassword ? "显示名与密码已更新" : "显示名已更新");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "保存失败，请稍后重试");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      kicker="账号设置"
      title="个人设置"
      description={`登录账号 @${user.username}，修改后当前会话立即生效。`}
      footer={
        <>
          {onLogout ? (
            <Button
              variant="outline"
              className="mr-auto border-danger/40 text-danger hover:bg-danger-soft"
              onClick={onLogout}
            >
              退出登录
            </Button>
          ) : null}
          <Button variant="outline" onClick={onClose}>取消</Button>
          <Button onClick={submit} disabled={saving}>{saving ? "保存中…" : "保存修改"}</Button>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-3">
          <div className="text-[13px] font-semibold text-ink">基本资料</div>
          <Field label="显示名" hint="显示在侧栏与成员列表中">
            <Input value={displayName} onChange={(event) => setDisplayName(event.target.value)} maxLength={64} />
          </Field>
          <Field label="登录账号">
            <Input value={user.username} disabled />
          </Field>
          <Field label="角色">
            <Input value={user.role === "admin" ? "管理员" : "普通成员"} disabled />
          </Field>
        </div>
        <div className="space-y-3 md:border-l md:border-line md:pl-5">
          <div className="text-[13px] font-semibold text-ink">修改密码（可选）</div>
          <Field label="旧密码">
            <Input
              type="password"
              value={oldPassword}
              onChange={(event) => setOldPassword(event.target.value)}
              placeholder="请输入当前密码"
              autoComplete="current-password"
            />
          </Field>
          <Field label="新密码">
            <Input
              type="password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              placeholder="至少 6 位"
              autoComplete="new-password"
            />
          </Field>
          <Field label="确认新密码">
            <Input
              type="password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              placeholder="再次输入新密码"
              autoComplete="new-password"
            />
          </Field>
        </div>
      </div>
      {error ? <p className="mt-3 rounded-[8px] bg-danger-soft px-3 py-2 text-[12.5px] text-danger">{error}</p> : null}
      {notice ? <p className="mt-3 rounded-[8px] bg-ok-soft px-3 py-2 text-[12.5px] text-ok">{notice}</p> : null}
    </Modal>
  );
}
