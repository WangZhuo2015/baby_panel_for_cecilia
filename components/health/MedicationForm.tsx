"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { CuteButton, CuteInput, CuteTextarea } from "@/components/ui";
import { getLocalDateStr, getLocalTimeStr, isValidDateStr, localTimeToUtcIso } from "@/lib/date";
import { MEDICATION_CATALOG, type MedicationSafetyResult } from "@/lib/medication-safety";
import { MEDICATION_FIELD_LIMITS, type MedicationRecord } from "@/types/medication";

export interface MedicationFormInput {
  medicineName: string;
  doseAmount: number;
  doseUnit: string;
  administeredAt: string;
  weightKg?: number;
  notes: string;
}

type MedicationFormProps = { onCancel: () => void } & (
  | { mode: "check"; onCheck: (input: MedicationFormInput) => Promise<MedicationSafetyResult> }
  | { mode: "record"; record?: MedicationRecord; onSave: (input: MedicationFormInput, acknowledge: boolean) => Promise<MedicationSafetyResult | undefined> }
);

export function MedicationForm(props: MedicationFormProps) {
  const ids = useId();
  const record = props.mode === "record" ? props.record : undefined;
  const checking = props.mode === "check";
  const heading = checking ? "用药前核对" : record ? "编辑用药记录" : "新增用药记录";
  const [medicineName, setMedicineName] = useState(record?.medicineName ?? "");
  const [initialTime] = useState(() => {
    const time = record ? new Date(record.administeredAt) : new Date();
    return `${getLocalDateStr(time)}T${getLocalTimeStr(time)}`;
  });
  const [result, setResult] = useState<MedicationSafetyResult | null>(null);
  const [confirmation, setConfirmation] = useState<{ review: MedicationSafetyResult; fingerprint: string } | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const medication = MEDICATION_CATALOG.find(item => item.name === medicineName.trim());
  const review = confirmation?.review ?? result;

  function clearReview() {
    setResult(null);
    setConfirmation(null);
    setAcknowledged(false);
    setError(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get("medicineName") ?? "").trim();
    const doseAmount = Number(fields.get("doseAmount"));
    const doseUnit = String(fields.get("doseUnit") ?? "").trim();
    const localTime = String(fields.get("administeredAt") ?? "");
    const [date, time] = localTime.split("T");
    const weight = String(fields.get("weightKg") ?? "");
    const weightKg = weight === "" ? undefined : Number(weight);

    if (!name || !doseUnit || !Number.isFinite(doseAmount) || doseAmount <= 0) {
      setError(`请填写药名、单位和大于零的${checking ? "计划用量" : "实际用量"}。`);
      return;
    }
    if (weightKg !== undefined && (!Number.isFinite(weightKg) || weightKg <= 0)) {
      setError("体重须为大于零的数字。");
      return;
    }
    if (!isValidDateStr(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      setError("请填写有效的用药日期和时间。");
      return;
    }
    const administeredAt = record && localTime === initialTime ? record.administeredAt : localTimeToUtcIso(time, date);
    if (!checking && Date.parse(administeredAt) > Date.now()) {
      setError("实际用药时间不能晚于现在。");
      return;
    }
    const input: MedicationFormInput = {
      medicineName: name,
      doseAmount,
      doseUnit,
      administeredAt,
      weightKg,
      notes: String(fields.get("notes") ?? "").trim(),
    };
    const fingerprint = JSON.stringify(input);
    const needsAcknowledgement = confirmation?.fingerprint === fingerprint;
    if (needsAcknowledgement && !acknowledged) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      if (props.mode === "check") {
        setResult(await props.onCheck(input));
      } else {
        const nextReview = await props.onSave(input, needsAcknowledgement && acknowledged);
        if (nextReview) {
          setConfirmation({ review: nextReview, fingerprint });
          setAcknowledged(false);
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败，请重试。");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3" aria-label={heading} autoComplete="off">
      <h2 className="font-semibold text-text-primary">{heading}</h2>
      {checking && <p className="text-sm text-text-secondary">输入拟用的药品与用量，核对已记录的用药。此操作不保存用药记录。</p>}
      <fieldset disabled={busy} onChange={clearReview} className="min-w-0 space-y-3">
        <div className="space-y-1.5">
          <label htmlFor={`${ids}-catalog`} className="block pl-1 text-sm font-medium text-text-secondary">常用药（按包装选规格）</label>
          <select
            id={`${ids}-catalog`}
            value={medication?.id ?? ""}
            onChange={event => {
              const selected = MEDICATION_CATALOG.find(item => item.id === event.target.value);
              setMedicineName(selected?.name ?? "");
            }}
            className="min-h-12 w-full rounded-[18px] border border-primary-soft bg-card px-4 py-3 text-base text-text-primary focus:outline-none focus:ring-2 focus:ring-primary/30"
          >
            <option value="">选择药品，或手动填写药名</option>
            {MEDICATION_CATALOG.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <p className="pl-1 text-xs leading-relaxed text-text-secondary">规格和剂型与手中包装一致时再选。拿不准时，按包装手动填写药名。</p>
        </div>
        <CuteInput label="药名" name="medicineName" value={medicineName} onChange={event => setMedicineName(event.target.value)} placeholder="填写包装上的药名" maxLength={MEDICATION_FIELD_LIMITS.medicineName} required />
        {medication && (
          <aside aria-label="药品用法与提示" className="space-y-2 rounded-2xl bg-primary-light/60 p-3 text-sm leading-relaxed text-text-secondary">
            <p><span className="font-semibold text-text-primary">有效成分</span> {medication.ingredient}</p>
            <p><span className="font-semibold text-text-primary">用法</span> {medication.usage}</p>
            <p><span className="font-semibold text-text-primary">提示</span> {medication.tips}</p>
            <a href={medication.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-4">查看药品资料来源</a>
          </aside>
        )}
        <div className="grid grid-cols-2 gap-3 [&>div]:min-w-0">
          <CuteInput label={checking ? "计划用量" : "实际用量"} type="number" name="doseAmount" min="0" step="any" inputMode="decimal" defaultValue={record?.doseAmount} required />
          <CuteInput label="单位" name="doseUnit" defaultValue={record?.doseUnit} placeholder="例如 mL" maxLength={MEDICATION_FIELD_LIMITS.doseUnit} required />
        </div>
        <CuteInput label={checking ? "拟用药时间（北京时间）" : "用药时间（北京时间）"} name="administeredAt" type="datetime-local" defaultValue={initialTime} className="min-w-0 w-full" required />
        <CuteInput
          label="本次核实的体重（kg，选填）"
          type="number"
          name="weightKg"
          min="0"
          step="any"
          inputMode="decimal"
          aria-describedby={`${ids}-weight-help`}
        />
        <p id={`${ids}-weight-help`} className="pl-1 text-xs leading-relaxed text-text-secondary">仅用于本次核对。不确定时留空。</p>
        {!checking && <div className="space-y-1.5">
          <label htmlFor={`${ids}-notes`} className="pl-1 text-sm font-medium text-text-secondary">备注（选填）</label>
          <CuteTextarea id={`${ids}-notes`} name="notes" defaultValue={record?.notes ?? ""} maxLength={MEDICATION_FIELD_LIMITS.notes} rows={2} />
        </div>}
      </fieldset>
      {review && (
        <section aria-label="用药安全核对结果" className="space-y-2">
          <div
            role={confirmation || review.warnings.length > 0 ? "alert" : "status"}
            className={`space-y-2 rounded-2xl p-3 text-sm leading-relaxed ${confirmation || review.warnings.length > 0 ? "bg-rose-50 text-rose-900 dark:bg-rose-950/30 dark:text-rose-200" : "bg-primary-light/60 text-text-secondary"}`}
          >
            <p className="font-semibold">{confirmation || review.warnings.length > 0 ? "需要核对用药风险" : "本次核对结果"}</p>
            {review.warnings.length > 0 && (
              <ul className="list-disc space-y-1 pl-5">
                {review.warnings.map(warning => <li key={warning}>{warning}</li>)}
              </ul>
            )}
            {review.limitations.length > 0 && (
              <ul className="list-disc space-y-1 pl-5">
                {review.limitations.map(limitation => <li key={limitation}>{limitation}</li>)}
              </ul>
            )}
            {review.warnings.length === 0 && review.limitations.length === 0 && <p>在本次可核对的项目中未发现风险。</p>}
            <p>{confirmation ? "若还未给药，请取消保存，先核对药品说明书或医嘱。" : "给药前请核对实际药品说明书或医嘱。"}</p>
          </div>
          {confirmation && (
            <label className="flex min-h-11 items-start gap-3 rounded-xl p-2 text-sm font-semibold text-text-primary">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={event => setAcknowledged(event.target.checked)}
                disabled={busy}
                className="mt-0.5 h-5 w-5 shrink-0 accent-primary"
              />
              我确认宝宝已按上述药品、用量和时间实际用药，仅补录事实。
            </label>
          )}
        </section>
      )}
      {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <CuteButton type="submit" disabled={busy || Boolean(confirmation && !acknowledged)}>
          {checking ? (busy ? "核对中…" : "核对用药") : (busy ? "保存中…" : confirmation ? "保存实际用药记录" : "保存记录")}
        </CuteButton>
        <CuteButton variant="ghost" onClick={props.onCancel} disabled={busy}>取消</CuteButton>
      </div>
    </form>
  );
}
