"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Pencil, Pill, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { HealthNavigation } from "@/components/health/HealthNavigation";
import { MedicationForm, type MedicationFormInput } from "@/components/health/MedicationForm";
import { AppHeader, CuteButton, CuteCard, CuteInput } from "@/components/ui";
import { getLocalDateStr, getLocalDayUtcRange, getLocalTimeStr, isValidDateStr } from "@/lib/date";
import { invalidateCache } from "@/lib/fetch-cache";
import { useRecordIdentityReady } from "@/lib/hooks/useRecordIdentityReady";
import type { MedicationSafetyResult } from "@/lib/medication-safety";
import { useBabyStore } from "@/stores/useBabyStore";
import type { MedicationRecord } from "@/types/medication";

const endpoint = "/api/records/medication";
const listLimit = 50;

type Editor =
  | { kind: "check" }
  | { kind: "create"; clientId: string }
  | { kind: "edit" | "delete"; record: MedicationRecord };

interface History {
  date: string;
  records: MedicationRecord[];
  loading: boolean;
  error: string | null;
}

async function readResponse(response: Response, fallback: string) {
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.error === "string" ? body.error : fallback);
  }
  return response;
}

function isReview(value: unknown): value is MedicationSafetyResult {
  if (!value || typeof value !== "object") return false;
  const { warnings, limitations } = value as Partial<MedicationSafetyResult>;
  return Array.isArray(warnings) && warnings.every(item => typeof item === "string")
    && Array.isArray(limitations) && limitations.every(item => typeof item === "string");
}

function initialHistory(date: string): History {
  return { date, records: [], loading: true, error: null };
}

function MedicationLedger({ babyId, nickname, userId }: { babyId: string; nickname: string; userId: string }) {
  const [date, setDate] = useState("");
  const [history, setHistory] = useState(() => initialHistory(""));
  const [editor, setEditor] = useState<Editor | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const listRequest = useRef<AbortController | null>(null);
  const visibleHistory = history.date === date ? history : initialHistory(date);
  const actionOpen = editor !== null || busy;

  const loadRecords = useCallback(async () => {
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    setHistory(previous => previous.date === date
      ? { ...previous, loading: true, error: null }
      : initialHistory(date));

    const params = new URLSearchParams({ babyId, limit: String(listLimit) });
    if (date) {
      const { start, end } = getLocalDayUtcRange(date);
      params.set("from", start);
      params.set("to", end);
    }
    try {
      const response = await readResponse(
        await fetch(`${endpoint}?${params}`, {
          cache: "no-store",
          headers: { "x-growdesk-expected-user": userId },
          signal: controller.signal,
        }),
        "加载用药记录失败，请重试。",
      );
      const records: MedicationRecord[] = await response.json();
      if (!Array.isArray(records) || records.some(record => record?.babyId !== babyId)) {
        throw new Error("用药记录加载不完整，请重试。");
      }
      if (!controller.signal.aborted) setHistory({ date, records, loading: false, error: null });
    } catch (cause) {
      if (!controller.signal.aborted) {
        setHistory(previous => ({ ...previous, loading: false, error: cause instanceof Error ? cause.message : "加载用药记录失败。" }));
      }
    }
  }, [babyId, date, userId]);

  useEffect(() => {
    void loadRecords();
    return () => listRequest.current?.abort();
  }, [loadRecords]);

  function selectEditor(next: Editor | null) {
    setEditor(next);
    setActionError(null);
    setMessage(null);
  }

  async function mutate(write: () => Promise<MedicationSafetyResult | void>) {
    const { user, baby } = useBabyStore.getState();
    if (pending.current || user?.id !== userId || baby?.id !== babyId) return;
    pending.current = true;
    setBusy(true);
    setActionError(null);
    try {
      const review = await write();
      if (review) return review;
      invalidateCache(`timeline:${babyId}`);
      setEditor(null);
      const current = useBabyStore.getState();
      if (!listRequest.current?.signal.aborted && current.user?.id === userId && current.baby?.id === babyId) await loadRecords();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "操作失败，请重试。");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function checkRecord(input: MedicationFormInput, id?: string) {
    const current = useBabyStore.getState();
    if (current.user?.id !== userId || current.baby?.id !== babyId) {
      throw new Error("账号或宝宝已切换，请重新打开核对。");
    }
    const response = await readResponse(await fetch(`${endpoint}/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-growdesk-expected-user": userId },
      body: JSON.stringify({ ...input, babyId, id }),
    }), "用药核对失败，请重试。");
    const review: unknown = await response.json().catch(() => null);
    if (!isReview(review)) throw new Error("未收到完整的用药核对结果，请重试。");
    return review;
  }

  async function saveRecord(input: MedicationFormInput, acknowledge: boolean) {
    if (editor?.kind !== "create" && editor?.kind !== "edit") return;
    return mutate(async () => {
      const writeFields = editor.kind === "create"
        ? { clientId: editor.clientId }
        : { id: editor.record.id, baseVersion: editor.record.version };
      const response = await fetch(endpoint, {
        method: editor.kind === "create" ? "POST" : "PUT",
        headers: { "Content-Type": "application/json", "x-growdesk-expected-user": userId },
        body: JSON.stringify({ ...input, ...writeFields, babyId, ...(acknowledge && { acknowledgeActualAdministration: true }) }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const error = typeof body?.error === "string" ? body.error : "保存用药记录失败，请重试。";
        if (response.status === 409 && body?.code === "MEDICATION_SAFETY_CONFIRMATION_REQUIRED") {
          const latest = await checkRecord(input, editor.kind === "edit" ? editor.record.id : undefined).catch(() => null);
          const review = latest?.warnings.length ? latest : isReview(body?.details) ? body.details : null;
          if (review?.warnings.length) return review;
          throw new Error("暂时无法取得用药警告详情，请重新核对后再保存。");
        }
        throw new Error(error);
      }
      const saved: MedicationRecord = await response.json();
      const replayedWithDifferentDetails = editor.kind === "create" && (
        saved.medicineName !== input.medicineName ||
        saved.doseAmount !== input.doseAmount ||
        saved.doseUnit !== input.doseUnit ||
        Date.parse(saved.administeredAt) !== Date.parse(input.administeredAt) ||
        (saved.notes ?? "") !== input.notes
      );
      setMessage(replayedWithDifferentDetails ? "已找到此前保存的记录，请核对并编辑需要更正的内容。" : "用药记录已保存。");
    });
  }

  async function deleteRecord(record: MedicationRecord) {
    await mutate(async () => {
      const params = new URLSearchParams({ babyId, id: record.id });
      if (record.version) params.set("baseVersion", record.version);
      await readResponse(await fetch(`${endpoint}?${params}`, {
        method: "DELETE",
        headers: { "x-growdesk-expected-user": userId },
      }), "删除用药记录失败，请重试。");
      setMessage("用药记录已删除。");
    });
  }

  return (
    <>
      <AppHeader title="用药记录" onRefresh={actionOpen ? undefined : loadRecords} refreshing={visibleHistory.loading} />
      <div className="space-y-4 px-4 pt-3">
        <HealthNavigation current="/health/medication" />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 break-words text-sm font-semibold text-text-secondary">{nickname}的用药记录</p>
          <div className="flex flex-wrap gap-2">
            <CuteButton variant="secondary" onClick={() => selectEditor({ kind: "check" })} disabled={actionOpen} className="gap-1.5">
              <ShieldCheck aria-hidden="true" size={17} />用药前核对
            </CuteButton>
            <CuteButton onClick={() => selectEditor({ kind: "create", clientId: crypto.randomUUID() })} disabled={actionOpen} className="gap-1.5">
              <Plus aria-hidden="true" size={17} />记用药
            </CuteButton>
          </div>
        </div>
        {editor?.kind === "check" && (
          <CuteCard><MedicationForm mode="check" onCheck={checkRecord} onCancel={() => selectEditor(null)} /></CuteCard>
        )}
        {message && <p role="status" className="rounded-2xl bg-card p-3 text-sm text-text-primary">{message}</p>}
        {actionError && editor?.kind === "create" && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{actionError}</p>}
        {editor?.kind === "create" && (
          <CuteCard><MedicationForm mode="record" onSave={saveRecord} onCancel={() => selectEditor(null)} /></CuteCard>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0">
            <CuteInput label="按日期筛选" type="date" value={date} disabled={actionOpen} onChange={event => {
              const value = event.target.value;
              if (!value || isValidDateStr(value)) setDate(value);
            }} />
          </div>
          {date && <CuteButton variant="ghost" disabled={actionOpen} onClick={() => setDate("")}>查看最近记录</CuteButton>}
        </div>
        {visibleHistory.loading && <p role="status" className="text-sm text-text-secondary">正在加载用药记录…</p>}
        {visibleHistory.error && (
          <div role="alert" className="rounded-2xl bg-card p-3 text-sm text-text-primary">
            <p>{visibleHistory.error}</p>
            <CuteButton variant="ghost" disabled={actionOpen} onClick={() => void loadRecords()}>重新加载</CuteButton>
          </div>
        )}
        {!visibleHistory.loading && !visibleHistory.error && visibleHistory.records.length === 0 && (
          <CuteCard className="py-8 text-center">
            <Pill aria-hidden="true" size={28} className="mx-auto mb-2 text-primary" />
            <p className="text-sm text-text-secondary">{date ? "这一天没有用药记录。" : "还没有用药记录。"}</p>
          </CuteCard>
        )}
        {visibleHistory.records.length > 0 && (
          <section aria-label="用药历史" className="space-y-3">
            <p className="px-1 text-sm text-text-secondary">{date ? date : "最近记录"}{visibleHistory.records.length === listLimit ? ` · 最新 ${listLimit} 条` : ""}</p>
            <ul className="space-y-3">
              {visibleHistory.records.map(record => {
                const administered = new Date(record.administeredAt);
                const active = (editor?.kind === "edit" || editor?.kind === "delete") && editor.record.id === record.id ? editor : null;
                return (
                  <li key={record.id}>
                    <CuteCard className="space-y-3">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                        <h2 className="min-w-0 break-words font-semibold text-text-primary">{record.medicineName}</h2>
                        <p className="text-sm font-semibold text-text-primary">{record.doseAmount} {record.doseUnit}</p>
                      </div>
                      <time dateTime={record.administeredAt} className="block text-sm text-text-secondary">{getLocalDateStr(administered)} {getLocalTimeStr(administered)}</time>
                      {record.notes && <p className="whitespace-pre-wrap break-words text-sm text-text-secondary">{record.notes}</p>}
                      {!active && (
                        <div className="flex flex-wrap gap-2">
                          <CuteButton variant="ghost" onClick={() => selectEditor({ kind: "edit", record })} disabled={actionOpen || visibleHistory.loading} aria-label={`编辑 ${record.medicineName}`} className="gap-1.5">
                            <Pencil aria-hidden="true" size={14} />编辑
                          </CuteButton>
                          <CuteButton variant="ghost" onClick={() => selectEditor({ kind: "delete", record })} disabled={actionOpen || visibleHistory.loading} aria-label={`删除 ${record.medicineName}`} className="gap-1.5">
                            <Trash2 aria-hidden="true" size={14} />删除
                          </CuteButton>
                        </div>
                      )}
                      {active && actionError && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{actionError}</p>}
                      {active?.kind === "edit" && <MedicationForm mode="record" record={active.record} onSave={saveRecord} onCancel={() => selectEditor(null)} />}
                      {active?.kind === "delete" && (
                        <div className="space-y-2 rounded-2xl bg-rose-50 p-3 dark:bg-rose-950/30">
                          <p role="alert" className="text-sm text-rose-800 dark:text-rose-300">确认删除这条用药记录？</p>
                          <div className="flex flex-wrap gap-2">
                            <CuteButton disabled={busy} onClick={() => void deleteRecord(active.record)}>{busy ? "删除中…" : "确认删除"}</CuteButton>
                            <CuteButton variant="ghost" disabled={busy} onClick={() => selectEditor(null)}>保留记录</CuteButton>
                          </div>
                        </div>
                      )}
                    </CuteCard>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </>
  );
}

export default function MedicationPage() {
  const ready = useRecordIdentityReady();
  const authLoading = useBabyStore(state => state.authLoading);
  const userId = useBabyStore(state => state.user?.id);
  const baby = useBabyStore(state => state.baby);

  return (
    <div className="mx-auto min-h-screen max-w-2xl bg-bg pb-12">
      {ready && userId && baby ? (
        <MedicationLedger key={`${userId}:${baby.id}`} babyId={baby.id} nickname={baby.nickname} userId={userId} />
      ) : (
        <>
          <AppHeader title="用药记录" />
          <div className="space-y-4 px-4 pt-3">
            <HealthNavigation current="/health/medication" />
            {authLoading ? <p role="status" className="text-sm text-text-secondary">正在加载宝宝资料…</p> : (
              <CuteCard>
                <p className="text-sm text-text-secondary">{userId ? "请先选择宝宝，再查看或新增用药记录。" : "请先登录，再查看或新增用药记录。"}</p>
                <Link href={userId ? "/onboarding" : "/login"} className="inline-flex min-h-11 items-center font-semibold text-primary">{userId ? "设置宝宝资料" : "登录"}</Link>
              </CuteCard>
            )}
          </div>
        </>
      )}
    </div>
  );
}
