"use client";

/**
 * 模型设置：对话模型档案（可切换生成模型）与向量模型档案（检索用，不动已有向量）。
 *
 * 对话模型仅影响回答生成；向量模型与重排模型独立展示，不触碰已有向量数据。
 */

import { useCallback, useEffect, useState } from "react";

import { useCurrentUser } from "@/components/session-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, EmptyState, PageHeader } from "@/components/ui/card";
import { Alert, LoadingBlock, Spinner } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/form";
import { IconCheck, IconPlus, IconRefresh } from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import {
  createChatProfile,
  createEmbeddingProfile,
  deleteChatProfile,
  fetchSystemStatus,
  listChatProfiles,
  setDefaultChatProfile,
  switchEmbeddingProfile,
  updateChatProfile,
} from "@/lib/api";
import type { ChatProfileInfo, ChatProfilePayload, EmbeddingProfileInfo, SystemStatus } from "@/lib/types";

const PROVIDER_LABEL: Record<string, string> = {
  "openai-compatible": "OpenAI 兼容",
  openai: "OpenAI",
  ollama: "Ollama",
  mock: "Mock 离线",
};

interface ChatForm {
  name: string;
  provider: string;
  base_url: string;
  api_key: string;
  model: string;
  temperature: number;
  max_tokens: number;
  reasoning_effort: string;
  enabled: boolean;
}

const EMPTY_CHAT_FORM: ChatForm = {
  name: "",
  provider: "openai-compatible",
  base_url: "",
  api_key: "",
  model: "",
  temperature: 0.2,
  max_tokens: 2048,
  reasoning_effort: "",
  enabled: true,
};

export default function ModelsPage() {
  const { user } = useCurrentUser();
  const isAdmin = user.role === "admin";
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [chatProfiles, setChatProfiles] = useState<ChatProfileInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "danger" | "info"; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [chatModalOpen, setChatModalOpen] = useState(false);
  const [editingChat, setEditingChat] = useState<ChatProfileInfo | null>(null);
  const [chatForm, setChatForm] = useState<ChatForm>(EMPTY_CHAT_FORM);
  const [chatSaving, setChatSaving] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const [embedModalOpen, setEmbedModalOpen] = useState(false);
  const [embedSaving, setEmbedSaving] = useState(false);
  const [embedError, setEmbedError] = useState<string | null>(null);
  const [embedForm, setEmbedForm] = useState({
    name: "",
    provider: "openai-compatible",
    base_url: "",
    api_key: "",
    model: "",
    dim: 1024,
  });

  const embeddingProfiles = status?.embedding?.profiles ?? [];
  const hasBuilding = embeddingProfiles.some((item) => item.status === "building");
  const activeEmbed = status?.embedding?.active ?? null;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sys, profiles] = await Promise.all([
        fetchSystemStatus(),
        listChatProfiles().catch(() => [] as ChatProfileInfo[]),
      ]);
      setStatus(sys);
      setChatProfiles(profiles.length ? profiles : sys.chat_profiles?.profiles ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "模型设置读取失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!hasBuilding) return;
    const timer = setInterval(() => {
      fetchSystemStatus().then(setStatus).catch(() => undefined);
    }, 2000);
    return () => clearInterval(timer);
  }, [hasBuilding]);

  function openCreateChat() {
    setEditingChat(null);
    setChatForm(EMPTY_CHAT_FORM);
    setChatError(null);
    setChatModalOpen(true);
  }

  function openEditChat(profile: ChatProfileInfo) {
    setEditingChat(profile);
    setChatForm({
      name: profile.name,
      provider: profile.provider,
      base_url: profile.base_url,
      api_key: "",
      model: profile.model,
      temperature: profile.temperature,
      max_tokens: profile.max_tokens,
      reasoning_effort: profile.reasoning_effort || "",
      enabled: profile.enabled,
    });
    setChatError(null);
    setChatModalOpen(true);
  }

  async function saveChatProfile() {
    setChatError(null);
    if (!chatForm.model.trim() && chatForm.provider !== "mock") {
      setChatError("请填写模型名称");
      return;
    }
    if (chatForm.provider !== "mock" && chatForm.provider !== "ollama" && !chatForm.base_url.trim()) {
      setChatError("请填写服务地址 BASE_URL");
      return;
    }
    setChatSaving(true);
    try {
      const payload: ChatProfilePayload = {
        name: chatForm.name.trim(),
        provider: chatForm.provider,
        base_url: chatForm.base_url.trim(),
        model: chatForm.model.trim(),
        temperature: Number(chatForm.temperature),
        max_tokens: Number(chatForm.max_tokens),
        reasoning_effort: chatForm.reasoning_effort,
        enabled: chatForm.enabled,
      };
      if (chatForm.api_key.trim()) payload.api_key = chatForm.api_key.trim();
      const result = editingChat
        ? await updateChatProfile(editingChat.id, payload)
        : await createChatProfile(payload);
      setChatModalOpen(false);
      setMessage({ tone: "ok", text: result.message || "对话模型档案已保存" });
      await load();
    } catch (err) {
      setChatError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setChatSaving(false);
    }
  }

  async function makeDefault(profile: ChatProfileInfo) {
    setBusyId(profile.id);
    setMessage(null);
    try {
      const result = await setDefaultChatProfile(profile.id);
      setMessage({ tone: "ok", text: result.message || "已设为默认对话模型" });
      await load();
    } catch (err) {
      setMessage({ tone: "danger", text: err instanceof Error ? err.message : "切换默认失败" });
    } finally {
      setBusyId(null);
    }
  }

  async function toggleEnabled(profile: ChatProfileInfo) {
    setBusyId(profile.id);
    setMessage(null);
    try {
      await updateChatProfile(profile.id, { enabled: !profile.enabled });
      setMessage({ tone: "ok", text: profile.enabled ? "已停用该对话模型" : "已启用该对话模型" });
      await load();
    } catch (err) {
      setMessage({ tone: "danger", text: err instanceof Error ? err.message : "操作失败" });
    } finally {
      setBusyId(null);
    }
  }

  async function removeChat(profile: ChatProfileInfo) {
    if (!window.confirm(`确定删除对话模型「${profile.name}」吗？已有历史对话不受影响。`)) return;
    setBusyId(profile.id);
    setMessage(null);
    try {
      const result = await deleteChatProfile(profile.id);
      setMessage({ tone: "info", text: result.message || "对话模型档案已删除" });
      await load();
    } catch (err) {
      setMessage({ tone: "danger", text: err instanceof Error ? err.message : "删除失败" });
    } finally {
      setBusyId(null);
    }
  }

  async function switchEmbedding(profile: EmbeddingProfileInfo) {
    setBusyId(profile.id);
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
      setBusyId(null);
    }
  }

  async function createEmbedding() {
    setEmbedError(null);
    if (!embedForm.model.trim()) {
      setEmbedError("请填写向量模型名称");
      return;
    }
    if (embedForm.provider !== "mock" && !embedForm.base_url.trim()) {
      setEmbedError("请填写向量模型服务地址 BASE_URL");
      return;
    }
    setEmbedSaving(true);
    try {
      const created = await createEmbeddingProfile({
        ...embedForm,
        name: embedForm.name.trim(),
        base_url: embedForm.base_url.trim(),
        model: embedForm.model.trim(),
        dim: Number(embedForm.dim) || 1024,
      });
      setEmbedModalOpen(false);
      setMessage({ tone: "ok", text: `${created.name}：${created.message}` });
      await load();
    } catch (err) {
      setEmbedError(err instanceof Error ? err.message : "创建失败");
    } finally {
      setEmbedSaving(false);
    }
  }

  return (
    <div className="page-wrap pb-12">
      <PageHeader
        kicker="MODELS · 模型设置"
        title="模型设置"
        description="对话模型用于回答生成，可按次切换；向量模型用于检索，切换只补缺失向量，不会清空已有向量与知识库数据。"
        actions={
          <Button variant="ghost" size="sm" onClick={() => void load()}>
            <IconRefresh size={14} />
            刷新
          </Button>
        }
      />

      {message ? <Alert tone={message.tone} className="mb-3">{message.text}</Alert> : null}
      {error ? <Alert tone="danger" className="mb-3">{error}</Alert> : null}

      <Card className="mb-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <div>
            <div className="text-[12px] font-medium text-ink3">当前对话模型</div>
            <div className="mt-1 truncate text-[13.5px] font-semibold text-ink">
              {status?.chat_profiles?.active?.model || status?.ai.chat.model || "未配置"}
            </div>
            <div className="meta-mono mt-0.5">
              {PROVIDER_LABEL[status?.chat_profiles?.active?.provider ?? status?.ai.chat.provider ?? ""] || status?.ai.chat.provider || "—"}
            </div>
          </div>
          <div>
            <div className="text-[12px] font-medium text-ink3">本地向量模型</div>
            <div className="mt-1 truncate text-[13.5px] font-semibold text-ink">
              {activeEmbed?.model || status?.ai.embed.model || "—"}
            </div>
            <div className="meta-mono mt-0.5">
              {activeEmbed?.dim ?? status?.ai.embed.dim ?? 1024} 维 · {activeEmbed?.provider || status?.ai.embed.provider || "—"}
            </div>
          </div>
          <div>
            <div className="text-[12px] font-medium text-ink3">重排模型</div>
            <div className="mt-1 truncate text-[13.5px] font-semibold text-ink">
              {status?.ai.rerank.model || status?.ai.rerank.provider || "—"}
            </div>
            <div className="meta-mono mt-0.5">{status?.ai.rerank.provider || "—"}</div>
          </div>
          <div>
            <div className="text-[12px] font-medium text-ink3">向量库</div>
            <div className="mt-1 truncate text-[13.5px] font-semibold text-ink">
              {status?.vector.backend || "—"}
            </div>
            <div className="meta-mono mt-0.5">
              {status?.vector.mode || "—"} · {status?.vector.dim ?? "—"} 维
            </div>
          </div>
        </div>
      </Card>

      {loading ? <LoadingBlock label="正在读取模型设置" /> : null}

      {!loading ? (
        <div className="flex flex-col gap-4">
          <Card>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-[12px] font-medium text-ink3">CHAT PROFILES</div>
                <h2 className="mt-0.5 text-[15px] font-semibold text-ink">对话模型</h2>
                <p className="mt-1 max-w-[760px] text-[12.5px] leading-relaxed text-ink3">
                  在对话页顶部可随时切换本次使用的模型；这里的默认模型是未指定时的兜底。仅切换生成模型，不影响向量与检索。
                </p>
              </div>
              {isAdmin ? (
                <Button size="sm" onClick={openCreateChat}>
                  <IconPlus size={14} />
                  新增对话模型
                </Button>
              ) : null}
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3 xl:grid-cols-2">
              {chatProfiles.map((profile) => (
                <div key={profile.id} className="rounded-[10px] border border-line bg-surface2/40 p-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13.5px] font-semibold text-ink">{profile.name}</span>
                    <Badge tone="accent">{PROVIDER_LABEL[profile.provider] || profile.provider}</Badge>
                    {profile.is_default ? <Badge tone="ok">默认</Badge> : null}
                    {!profile.enabled ? <Badge tone="danger">已停用</Badge> : null}
                    {profile.has_api_key ? <Badge tone="neutral">已配置密钥</Badge> : null}
                  </div>
                  <div className="meta-mono mt-1.5 truncate">{profile.model}</div>
                  <div className="meta-mono mt-0.5 truncate">
                    {profile.base_url || "离线 Mock，无需服务地址"} · 温度 {profile.temperature} · 上限 {profile.max_tokens} tokens
                    {profile.reasoning_effort ? ` · 推理强度 ${profile.reasoning_effort}` : ""}
                  </div>
                  {isAdmin ? (
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      {!profile.is_default && profile.enabled ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busyId === profile.id}
                          onClick={() => void makeDefault(profile)}
                        >
                          <IconCheck size={13} />
                          设为默认
                        </Button>
                      ) : null}
                      <Button size="sm" variant="ghost" disabled={busyId === profile.id} onClick={() => openEditChat(profile)}>
                        编辑
                      </Button>
                      {!profile.is_default ? (
                        <Button size="sm" variant="ghost" disabled={busyId === profile.id} onClick={() => void toggleEnabled(profile)}>
                          {profile.enabled ? "停用" : "启用"}
                        </Button>
                      ) : null}
                      {!profile.is_default ? (
                        <Button size="sm" variant="ghost" disabled={busyId === profile.id} onClick={() => void removeChat(profile)}>
                          删除
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ))}
              {chatProfiles.length === 0 ? <EmptyState title="暂无对话模型档案" description="等待后端自动同步环境变量默认模型。" /> : null}
            </div>
          </Card>

          <Card>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-[12px] font-medium text-ink3">EMBEDDING PROFILES</div>
                <h2 className="mt-0.5 text-[15px] font-semibold text-ink">向量模型</h2>
                <p className="mt-1 max-w-[760px] text-[12.5px] leading-relaxed text-ink3">
                  当前检索使用本地向量模型。切换新模型时旧模型继续服务，后台只补缺失分块并自动切换；切回曾用模型可复用历史向量，不删除任何已有数据。
                </p>
              </div>
              {isAdmin ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setEmbedError(null);
                    setEmbedModalOpen(true);
                  }}
                >
                  <IconPlus size={14} />
                  登记向量模型
                </Button>
              ) : null}
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3 xl:grid-cols-2">
              {embeddingProfiles.map((profile) => {
                const coverage = profile.coverage ?? { total: 0, embedded: 0, missing: 0, percent: 0 };
                const building = profile.status === "building";
                return (
                  <div key={profile.id} className="rounded-[10px] border border-line bg-surface2/40 p-3.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13.5px] font-semibold text-ink">{profile.name}</span>
                      {profile.is_active ? <Badge tone="ok">当前生效</Badge> : null}
                      {building ? <Badge tone="warn">后台补齐中</Badge> : null}
                      {profile.status === "failed" ? <Badge tone="danger">构建失败</Badge> : null}
                      <Badge tone="neutral">{profile.dim} 维</Badge>
                    </div>
                    <div className="meta-mono mt-1.5 truncate">
                      {profile.provider} / {profile.model}
                    </div>
                    <div className="meta-mono mt-0.5 truncate">{profile.model_key}</div>
                    <div className="mt-2 flex items-center gap-2">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface">
                        <div className="h-full bg-accent transition-[width] duration-300" style={{ width: `${coverage.percent}%` }} />
                      </div>
                      <span className="meta-mono tnum shrink-0">
                        {coverage.embedded}/{coverage.total} · {coverage.percent}%
                      </span>
                    </div>
                    {profile.last_error ? <div className="mt-1 text-[11.5px] text-danger">{profile.last_error}</div> : null}
                    {isAdmin && !profile.is_active ? (
                      <div className="mt-2.5 flex justify-end">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busyId === profile.id}
                          onClick={() => void switchEmbedding(profile)}
                        >
                          {busyId === profile.id ? <Spinner size={13} /> : null}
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
        </div>
      ) : null}

      <Modal
        open={chatModalOpen}
        onClose={() => !chatSaving && setChatModalOpen(false)}
        kicker="CHAT PROFILE"
        title={editingChat ? "编辑对话模型" : "新增对话模型"}
        description="密钥加密存储，接口不回显明文；修改时留空表示保持原密钥不变。"
        width="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setChatModalOpen(false)} disabled={chatSaving}>取消</Button>
            <Button onClick={() => void saveChatProfile()} disabled={chatSaving}>
              {chatSaving ? <Spinner size={13} className="border-bg/40 border-t-bg" /> : null}
              保存
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="档案名称">
            <Input value={chatForm.name} onChange={(event) => setChatForm({ ...chatForm, name: event.target.value })} placeholder="如：DeepSeek V3 / 本地 Qwen" disabled={chatSaving} />
          </Field>
          <Field label="供应商">
            <Select value={chatForm.provider} onChange={(event) => setChatForm({ ...chatForm, provider: event.target.value })} disabled={chatSaving}>
              <option value="openai-compatible">OpenAI 兼容接口</option>
              <option value="openai">OpenAI</option>
              <option value="ollama">Ollama</option>
              <option value="mock">Mock（离线测试）</option>
            </Select>
          </Field>
          <Field label="服务地址 BASE_URL" className="sm:col-span-2">
            <Input
              value={chatForm.base_url}
              onChange={(event) => setChatForm({ ...chatForm, base_url: event.target.value })}
              placeholder="https://api.deepseek.com/v1"
              disabled={chatSaving || chatForm.provider === "mock"}
            />
          </Field>
          <Field label="模型名称">
            <Input value={chatForm.model} onChange={(event) => setChatForm({ ...chatForm, model: event.target.value })} placeholder="deepseek-chat" disabled={chatSaving} />
          </Field>
          <Field label="API Key" hint={editingChat ? "留空表示不修改" : "离线 Mock 可留空"}>
            <Input type="password" value={chatForm.api_key} onChange={(event) => setChatForm({ ...chatForm, api_key: event.target.value })} placeholder="sk-..." disabled={chatSaving || chatForm.provider === "mock"} autoComplete="new-password" />
          </Field>
          <Field label="温度 Temperature">
            <Input type="number" min={0} max={2} step={0.1} value={chatForm.temperature} onChange={(event) => setChatForm({ ...chatForm, temperature: Number(event.target.value) })} disabled={chatSaving} />
          </Field>
          <Field label="最大输出 Tokens">
            <Input type="number" min={1} max={32768} value={chatForm.max_tokens} onChange={(event) => setChatForm({ ...chatForm, max_tokens: Number(event.target.value) })} disabled={chatSaving} />
          </Field>
          <Field label="推理强度">
            <Select value={chatForm.reasoning_effort} onChange={(event) => setChatForm({ ...chatForm, reasoning_effort: event.target.value })} disabled={chatSaving}>
              <option value="">默认</option>
              <option value="high">high</option>
              <option value="max">max</option>
            </Select>
          </Field>
          <Field label="启用状态">
            <Select value={chatForm.enabled ? "true" : "false"} onChange={(event) => setChatForm({ ...chatForm, enabled: event.target.value === "true" })} disabled={chatSaving}>
              <option value="true">启用</option>
              <option value="false">停用</option>
            </Select>
          </Field>
        </div>
        {chatError ? <Alert tone="danger" className="mt-3">{chatError}</Alert> : null}
      </Modal>

      <Modal
        open={embedModalOpen}
        onClose={() => !embedSaving && setEmbedModalOpen(false)}
        kicker="EMBEDDING PROFILE"
        title="登记向量模型"
        description="登记后可点击切换；后台只补缺失分块，期间旧模型继续服务，不会删除已有向量。"
        width="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEmbedModalOpen(false)} disabled={embedSaving}>取消</Button>
            <Button onClick={() => void createEmbedding()} disabled={embedSaving}>
              {embedSaving ? <Spinner size={13} className="border-bg/40 border-t-bg" /> : null}
              保存
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="档案名称">
            <Input value={embedForm.name} onChange={(event) => setEmbedForm({ ...embedForm, name: event.target.value })} placeholder="如：本地 Qwen3-Embedding-0.6B" disabled={embedSaving} />
          </Field>
          <Field label="供应商">
            <Select value={embedForm.provider} onChange={(event) => setEmbedForm({ ...embedForm, provider: event.target.value })} disabled={embedSaving}>
              <option value="openai-compatible">OpenAI 兼容接口</option>
              <option value="ollama">Ollama</option>
              <option value="mock">Mock（测试用）</option>
            </Select>
          </Field>
          <Field label="服务地址 BASE_URL" className="sm:col-span-2">
            <Input value={embedForm.base_url} onChange={(event) => setEmbedForm({ ...embedForm, base_url: event.target.value })} placeholder="http://127.0.0.1:8118/v1" disabled={embedSaving || embedForm.provider === "mock"} />
          </Field>
          <Field label="API Key">
            <Input type="password" value={embedForm.api_key} onChange={(event) => setEmbedForm({ ...embedForm, api_key: event.target.value })} placeholder="本地服务可留空" disabled={embedSaving || embedForm.provider === "mock"} />
          </Field>
          <Field label="模型名称">
            <Input value={embedForm.model} onChange={(event) => setEmbedForm({ ...embedForm, model: event.target.value })} placeholder="Qwen/Qwen3-Embedding-0.6B" disabled={embedSaving} />
          </Field>
          <Field label="向量维度" hint="必须与模型实际输出维度一致。">
            <Input type="number" min={1} max={8192} value={embedForm.dim} onChange={(event) => setEmbedForm({ ...embedForm, dim: Number(event.target.value) || 1024 })} disabled={embedSaving} />
          </Field>
        </div>
        {embedError ? <Alert tone="danger" className="mt-3">{embedError}</Alert> : null}
      </Modal>
    </div>
  );
}
