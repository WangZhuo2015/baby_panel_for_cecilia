"use client";

import { useEffect, useState } from "react";

async function requestEffort(userId: string, signal: AbortSignal, value?: string) {
  const response = await fetch("/api/ai/preferences?scope=chat-effort", {
    signal, cache: "no-store", credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-Expected-User": userId },
    ...(value !== undefined ? { method: "PUT", body: JSON.stringify({ reasoningEffort: value || null }) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(response.status === 409 ? result.error : "无法更新推理强度，请刷新后重试。");
  return result.data.reasoningEffort ?? "";
}

export function ChatEffortSetting({ userId }: { userId: string }) {
  const [value, setValue] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const [controller, setController] = useState<AbortController>();
  useEffect(() => {
    const request = new AbortController();
    setController(request);
    requestEffort(userId, request.signal).then(setValue).catch(error => {
      if (!request.signal.aborted) setStatus(error.message);
    });
    return () => request.abort();
  }, [userId]);

  async function save(next: string) {
    if (!controller || saving) return;
    setSaving(true);
    setStatus("");
    try {
      setValue(await requestEffort(userId, controller.signal, next));
      setStatus("已保存，下次聊天生效。");
    } catch (error) {
      if (!controller.signal.aborted) setStatus(error instanceof Error ? error.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  return <section className="rounded-2xl border border-primary/15 bg-card p-4 shadow-soft sm:p-5">
    <label className="flex flex-wrap items-center justify-between gap-2 font-semibold">
      AI 聊天推理强度
      <select className="rounded-lg border bg-card p-2 text-sm" value={value ?? ""}
        disabled={value === undefined || saving} onChange={e => void save(e.target.value)}>
        <option value="">默认（极高）</option>
        <option value="low">低 · 更快</option>
        <option value="medium">中</option>
        <option value="high">高</option>
        <option value="xhigh">极高</option>
        <option value="max">最高</option>
      </select>
    </label>
    <p className="mt-2 text-sm text-text-secondary">仅影响你自己的聊天。强度越高，回复通常越慢。</p>
    <p className="text-sm text-text-secondary" role="status">{saving ? "保存中…" : status || (value === undefined ? "读取中…" : "")}</p>
  </section>;
}
