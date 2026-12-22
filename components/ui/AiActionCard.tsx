"use client";

import { NapDateDialog } from "@/components/records/NapDateDialog";
import React, { useState, useRef } from "react";
import {
  CheckCircle2,
  Hospital,
  Calendar,
  AlertTriangle,
  Sparkles,
  Loader2,
  ArrowRight,
  Edit2,
} from "lucide-react";
import { useToast } from "@/components/ui/Toast";
import { useBabyStore } from "@/stores/useBabyStore";
import { isValidDateStr, getLocalDateStr, getLocalTimeStr } from "@/lib/date";
import { QueuedRecordError } from "@/lib/outbox";
import { invalidateCache } from "@/lib/fetch-cache";
import { feedingCardAmounts, recordCardFields, recordCardTimestamp, completedVaccineCard, sleepCardFields, sleepCardInterval } from "@/lib/ai-card-input";
import type { ActionCardData } from "@/lib/extract-actions";

export type { ActionCardData } from "@/lib/extract-actions";

interface AiActionCardProps {
  action: ActionCardData;
  onSaved?: () => void;
}

const CATEGORY_MAP: Record<string, { label: string; emoji: string }> = {
  blood: { label: "血常规", emoji: "🩸" },
  growth: { label: "体检记录", emoji: "📏" },
  trace_element: { label: "微量元素", emoji: "🧪" },
  allergy: { label: "过敏原", emoji: "🌾" },
  general: { label: "综合单据", emoji: "📑" },
};

function normalizeDate(val?: string): string {
  if (val === undefined) return getLocalDateStr();
  const str = String(val).trim().replace(/\//g, "-").replace(/年|月/g, "-").replace(/日/g, "");
  const match = str.match(/^\d{4}-\d{1,2}-\d{1,2}$/);
  if (match) {
    const [y, m, d] = match[0].split("-").map(Number);
    // 历法真实性校验：拒绝 2026-02-30 类进位日期
    const probe = new Date(y, m - 1, d);
    if (m >= 1 && m <= 12 && probe.getFullYear() === y && probe.getMonth() === m - 1 && probe.getDate() === d) {
      return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
  }
  return "";
}

// ===== 选项式确认组件（Claude Code 风格点选）=====
function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-all cursor-pointer ${
        active
          ? "bg-primary text-white border-primary shadow-xs"
          : "bg-white/70 dark:bg-card border-divider text-text-secondary hover:border-primary/50"
      }`}
    >
      {children}
    </button>
  );
}

/** 相对时间快捷项（分钟前） */
const TIME_PRESETS: [string, number][] = [
  ["刚刚", 0], ["10分钟前", 10], ["30分钟前", 30], ["1小时前", 60],
];

function TimePresetChips({ onPick }: { onPick: (instant: Date) => void }) {
  return (
    <div className="flex flex-wrap gap-1">
      {TIME_PRESETS.map(([label, mins]) => (
        <Chip
          key={label}
          active={false}
          onClick={() => {
            const d = new Date(Date.now() - mins * 60000);
            onPick(d);
          }}
        >
          {label}
        </Chip>
      ))}
    </div>
  );
}


export const AiActionCard: React.FC<AiActionCardProps> = ({ action: initialAction, onSaved }) => {
  const { showToast } = useToast();
  const addFeedingRecord = useBabyStore((s) => s.addFeedingRecord);
  const addSleepRecord = useBabyStore((s) => s.addSleepRecord);
  const addDiaperRecord = useBabyStore((s) => s.addDiaperRecord);
  const addGrowthMeasurement = useBabyStore((s) => s.addGrowthMeasurement);
  const addMedicalReport = useBabyStore((s) => s.addMedicalReport);
  const addFoodLogRecord = useBabyStore((s) => s.addFoodLogRecord);
  const baby = useBabyStore((s) => s.baby);

  const userId = useBabyStore((s) => s.user?.id);
  const [owner] = useState(() => ({ babyId: baby?.id, userId }));
  const [cardData, updateCardData] = useState<any>(() => {
    const d = { ...(initialAction.data || {}) };
    if (d.date !== undefined) d.date = normalizeDate(d.date);
    if (initialAction.type === "feeding" || initialAction.type === "diaper") {
      Object.assign(d, recordCardFields(d));
      delete d.time;
    }
    for (const key of ["userId", "babyId", "familyId", "recordedById", "clientId", "occurredAt"]) delete d[key];
    if (initialAction.type === "sleep") {
      Object.assign(d, sleepCardFields(d));
      d.type = d.type ?? (d.sleepType === "night" ? "night" : "day");
      delete d.startedAt;
      delete d.endedAt;
      delete d.sleepType;
    }
    return d;
  });
  const [isEditing, setIsEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const backdateDialog = useRef<HTMLDialogElement>(null);
  const [saved, setSaved] = useState(false);

  const [queued, setQueued] = useState(false);
  const [clientId] = useState(() => crypto.randomUUID());
  const setCardData = (data: typeof cardData) => { if (!saved && !saving) updateCardData(data); };
  const timestamp = recordCardTimestamp(cardData);
  const amounts = feedingCardAmounts(cardData);
  const timeFields = (
    <fieldset disabled={saved || saving} className="flex flex-wrap items-center gap-2">
      <input type="date" aria-label="记录日期" value={cardData.date || ""}
        onChange={e => setCardData({ ...cardData, date: e.target.value })} />
      <input type="time" aria-label="记录时刻" value={cardData.timestamp || ""}
        onChange={e => setCardData({ ...cardData, timestamp: e.target.value })} />
      {!timestamp && <span>请核对日期和时间</span>}
    </fieldset>
  );
  const interval = initialAction.type === "sleep" ? sleepCardInterval(cardData) : null;
  const vaccine = initialAction.type === "vaccine" ? completedVaccineCard(cardData) : null;
  const handleConfirmSave = async () => {
    const current = useBabyStore.getState();
    if (!owner.userId || !owner.babyId || current.user?.id !== owner.userId ||
        current.baby?.id !== owner.babyId || (current.selectedBabyId && current.selectedBabyId !== owner.babyId)) {
      showToast("宝宝或账号已切换，请重新生成记录");
      return;
    }
    if (saved || saving || queued) return;
    if (cardData.date !== undefined && !isValidDateStr(cardData.date)) {
      showToast("记录日期无效，请核对后再保存");
      return;
    }
    setSaving(true);

    try {
      if (initialAction.type === "medical_report") {
        await addMedicalReport(cardData);
        showToast("化验单已成功存入宝宝健康档案 ✨");
      } else if (initialAction.type === "feeding") {
        if (!timestamp || !amounts) throw new Error("请核对时间、奶量和亲喂侧别");
        const { durationMinutes, originalInstant, ...feeding } = cardData;
        await addFeedingRecord({ ...feeding, ...amounts, timestamp });
        showToast("喂养记录已存入 ✨");
      } else if (initialAction.type === "sleep") {
        if (!interval) throw new Error("请核对入睡日期和时间");
        await addSleepRecord({
          ...cardData,
          type: cardData.type || "day",
          startTime: interval.startTime,
          endTime: interval.endTime,
        });
        showToast("睡眠记录已存入 ✨");
      } else if (initialAction.type === "diaper") {
        if (!timestamp) throw new Error("请核对时间");
        const { originalInstant, ...diaper } = cardData;
        await addDiaperRecord({ ...diaper, timestamp });
        showToast("排便记录已存入 ✨");
      } else if (initialAction.type === "growth") {
        await addGrowthMeasurement(cardData);
        showToast("生长发育记录已存入 ✨");
      } else if (initialAction.type === "food") {
        await addFoodLogRecord({
          date: cardData.date || getLocalDateStr(),
          time: cardData.time || getLocalTimeStr(),
          foods: Array.isArray(cardData.foods) ? cardData.foods : [],
          portion: cardData.portion || "most",
          acceptance: Number(cardData.acceptance) || 3,
          babyState: cardData.babyState || "happy",
          hasAbnormal: Boolean(cardData.hasAbnormal),
          abnormalNotes: cardData.abnormalNotes,
        });
        showToast("辅食记录已存入 ✨");
      } else if (initialAction.type === "food_plan") {
        const res = await fetch("/api/food/plans", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            babyId: baby?.id,
            date: cardData.date || getLocalDateStr(),
            name: cardData.name || "辅食食谱",
            ingredients: Array.isArray(cardData.ingredients) ? cardData.ingredients : [],
            steps: Array.isArray(cardData.steps) ? cardData.steps : [],
            nutrition: cardData.nutrition || "营养均衡",
            tags: Array.isArray(cardData.tags) ? cardData.tags : ["自制辅食"],
          }),
        });
        if (!res.ok) throw new Error("保存食谱计划失败");
        const recipe = await res.json();
        if (!recipe?.id || recipe.babyId !== owner.babyId) throw new Error("食谱回执异常，请刷新核对");
        invalidateCache("foodPlans");
        window.dispatchEvent(new Event("baby:food-plans-updated"));
        showToast("辅食食谱已加入日程计划 🥗✨");
      } else if (initialAction.type === "vaccine") {
        if (!vaccine) throw new Error("请先在疫苗页核实接种记录");
        const res = await fetch("/api/vaccines", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            babyId: baby?.id,
            ...vaccine,
            clientId,
          }),
        });
        if (!res.ok) throw new Error("保存疫苗记录失败");
        const { record } = await res.json();
        if (!record?.id || record.babyId !== owner.babyId || record.recordStatus !== "completed") {
          throw new Error("接种回执异常，请刷新核对");
        }
        window.dispatchEvent(new Event("baby:vaccines-updated"));
        showToast("疫苗接种记录已保存 💉✨");
      }

      setSaved(true);
      setIsEditing(false);
      useBabyStore.getState().refreshAll().catch(() => {});
      if (onSaved) onSaved();
    } catch (err: any) {
      if (err instanceof QueuedRecordError) setQueued(true);
      showToast(err?.message || "保存失败，请稍后重试");
    } finally {
      setSaving(false);
    }
  };


  if (queued) return <p role="status">已加入离线队列，联网后自动同步</p>;

  // Render Medical Report Action Card
  if (initialAction.type === "medical_report") {
    const { title, category, date, hospital, items, growthData } = cardData;
    const catInfo = CATEGORY_MAP[category] || CATEGORY_MAP.general;
    const abnormalItems = Array.isArray(items)
      ? items.filter((i: any) => i.status && i.status !== "normal")
      : [];

    return (
      <div className="my-3 p-3.5 bg-gradient-to-br from-amber-50/80 via-white to-pink-50/50 rounded-2xl border border-amber-200/70 shadow-sm text-text-primary text-xs space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 font-bold text-amber-900 text-xs sm:text-sm">
            <span className="text-base">{catInfo.emoji}</span>
            {isEditing ? (
              <input
                type="text"
                value={title || ""}
                onChange={(e) => setCardData({ ...cardData, title: e.target.value })}
                className="px-2 py-1 bg-white border border-amber-300 rounded-lg text-xs font-bold"
              />
            ) : (
              <span className="truncate max-w-[200px]">{title || "医学化验单据"}</span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {!saved && !saving && (
              <button
                onClick={() => setIsEditing(!isEditing)}
                className="text-[10px] text-amber-700 hover:text-amber-900 flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-100/60 hover:bg-amber-100 cursor-pointer"
              >
                <Edit2 size={10} />
                <span>{isEditing ? "完成微调" : "微调"}</span>
              </button>
            )}
            <span className="px-2 py-0.5 rounded-full bg-amber-100/80 text-amber-800 text-[10px] font-semibold">
              {catInfo.label}
            </span>
          </div>
        </div>

        {/* Basic metadata */}
        <div className="grid grid-cols-2 gap-2 text-[11px] text-text-secondary bg-white/80 p-2 rounded-xl border border-amber-100/70">
          <div className="flex items-center gap-1 truncate">
            <Hospital size={12} className="text-amber-600 shrink-0" />
            {isEditing ? (
              <input
                type="text"
                value={hospital || ""}
                placeholder="医院名称"
                onChange={(e) => setCardData({ ...cardData, hospital: e.target.value })}
                className="px-1.5 py-0.5 bg-slate-50 border border-slate-200 rounded text-[11px] w-full"
              />
            ) : (
              <span className="truncate">{hospital || "医院未注明"}</span>
            )}
          </div>
          <div className="flex items-center gap-1">
            <Calendar size={12} className="text-amber-600 shrink-0" />
            {isEditing ? (
              <input
                type="date"
                value={date || ""}
                onChange={(e) => setCardData({ ...cardData, date: e.target.value })}
                className="px-1.5 py-0.5 bg-slate-50 border border-slate-200 rounded text-[11px] w-full"
              />
            ) : (
              <span>{date || "日期未注明"}</span>
            )}
          </div>
        </div>

        {/* Growth data if included */}
        {growthData && (growthData.weightKg || growthData.heightCm || growthData.headCircumferenceCm) && (
          <div className="flex items-center gap-2 p-2 bg-emerald-50/70 rounded-xl border border-emerald-100 text-[11px] text-emerald-800 font-medium">
            <span>📏 体格测量：</span>
            {growthData.weightKg && <span>体重 {growthData.weightKg}kg</span>}
            {growthData.heightCm && <span>身长 {growthData.heightCm}cm</span>}
            {growthData.headCircumferenceCm && <span>头围 {growthData.headCircumferenceCm}cm</span>}
          </div>
        )}

        {/* Extracted items summary */}
        {Array.isArray(items) && items.length > 0 && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] text-text-muted px-1">
              <span>已结构化提取 {items.length} 个检验指标</span>
              {abnormalItems.length > 0 ? (
                <span className="text-red-500 font-semibold flex items-center gap-0.5">
                  <AlertTriangle size={11} />
                  {abnormalItems.length} 项指标偏离标准
                </span>
              ) : (
                <span className="text-emerald-600 font-medium flex items-center gap-0.5">
                  <CheckCircle2 size={11} />
                  指标均在参考范围内
                </span>
              )}
            </div>

            {/* Quick preview of abnormal or key items */}
            <div className="max-h-40 overflow-y-auto space-y-1 p-2 bg-white rounded-xl border border-primary/10 text-[11px]">
              {items.slice(0, 8).map((it: any, idx: number) => {
                const isAbnormal = it.status && it.status !== "normal";
                return (
                  <div key={idx} className="flex items-center justify-between py-0.5 border-b border-slate-50 last:border-0">
                    <span className="truncate max-w-[150px]">{it.name}</span>
                    <div className="flex items-center gap-1.5">
                      <span className={`font-mono font-semibold ${isAbnormal ? "text-red-600 font-bold" : "text-text-primary"}`}>
                        {it.value} {it.unit || ""}
                      </span>
                      {it.referenceRange && (
                        <span className="text-[9px] text-text-muted">({it.referenceRange})</span>
                      )}
                    </div>
                  </div>
                );
              })}
              {items.length > 8 && (
                <p className="text-[10px] text-center text-text-muted pt-1">
                  ... 及其余 {items.length - 8} 项指标
                </p>
              )}
            </div>
          </div>
        )}

        {/* Action Commit Button */}
        <button
          onClick={handleConfirmSave}
          disabled={saved || saving}
          className={`w-full py-2.5 px-4 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition-all shadow-xs cursor-pointer ${
            saved
              ? "bg-emerald-500 text-white cursor-default"
              : "bg-gradient-to-r from-amber-500 to-pink-500 text-white hover:opacity-95 active:scale-98"
          }`}
        >
          {saving ? (
            <>
              <Loader2 size={14} className="animate-spin" />
              <span>正在存入宝宝健康档案...</span>
            </>
          ) : saved ? (
            <>
              <CheckCircle2 size={14} />
              <span>已成功存入健康档案 ✨</span>
            </>
          ) : (
            <>
              <Sparkles size={14} />
              <span>一键确认存入宝宝健康档案</span>
            </>
          )}
        </button>
      </div>
    );
  }

  // Render Feeding Action Card
  if (initialAction.type === "feeding") {
    const { type, amountMl, durationMinutes, notes } = cardData;
    const typeOptions: [string, string][] = [
      ["breast", "🤱 母乳"], ["formula", "🍼 配方"], ["bottle_breast", "🍼 瓶喂母乳"], ["mixed", "🔀 混合"],
    ];
    const typeLabel =
      type === "breast" ? "母乳亲喂" : type === "formula" ? "配方奶粉" : type === "bottle_breast" ? "瓶喂母乳" : type === "solid" ? "辅食" : "混合喂养";
    const ready = Boolean(timestamp && amounts);
    const nursing = type === "breast" || type === "mixed";

    return (
      <div className="my-2.5 p-3 bg-gradient-to-br from-sky-50/90 to-blue-50/40 rounded-2xl border border-sky-200/70 shadow-xs text-xs space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-bold text-sky-900 flex items-center gap-1.5">
            <span>🍼</span> 喂养记录确认
          </span>
          <div className="flex items-center gap-1.5">
            {!saved && !saving && (
              <button
                onClick={() => setIsEditing(!isEditing)}
                className="text-[10px] text-sky-700 hover:text-sky-900 flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-sky-100/60 hover:bg-sky-100 cursor-pointer"
              >
                <Edit2 size={10} />
                <span>{isEditing ? "完成" : "微调"}</span>
              </button>
            )}
            <span className="text-[10px] text-sky-700 bg-sky-100 px-2 py-0.5 rounded-full font-semibold">
              {typeLabel}
            </span>
          </div>
        </div>

        <fieldset disabled={saved || saving} className="space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {typeOptions.map(([v, l]) => (
              <Chip key={v} active={type === v} onClick={() => setCardData({ ...cardData, type: v })}>{l}</Chip>
            ))}
          </div>
          {type !== "breast" && <div className="flex flex-wrap gap-1.5 items-center">
            <span>奶量</span>
            {[60, 120, 150, 210].map(v => (
              <Chip key={v} active={Number(amountMl) === v} onClick={() => setCardData({ ...cardData, amountMl: v })}>{v}ml</Chip>
            ))}
            {isEditing ? <input aria-label="奶量 (ml)" type="number" className="w-20" value={amountMl || ""}
              onChange={e => setCardData({ ...cardData, amountMl: Number(e.target.value) })} /> : <strong>{amountMl || "待填"} ml</strong>}
          </div>}
          {nursing && <div className="flex flex-wrap items-center gap-2">
            {Number(durationMinutes) > 0 && !cardData.leftMinutes && !cardData.rightMinutes &&
              <span>共 {Number(durationMinutes)} 分钟，请核对左右侧</span>}
            {["leftMinutes", "rightMinutes"].map(key => <label key={key}>
              {key === "leftMinutes" ? "左" : "右"}
              <input className="w-14 rounded border ml-1" type="number" min="0" max="180" value={cardData[key] ?? ""}
                onChange={e => setCardData({ ...cardData, [key]: e.target.value })} /> 分钟
            </label>)}
          </div>}
          <TimePresetChips onPick={d => setCardData({ ...cardData, date: getLocalDateStr(d), timestamp: getLocalTimeStr(d), originalInstant: d.toISOString() })} />
          {timeFields}
        </fieldset>
        {notes && <p className="text-[10px] text-text-muted px-1">备注：{notes}</p>}

        <button
          onClick={handleConfirmSave}
          disabled={saved || saving || !ready}
          title={!ready ? "请先选择喂养方式和奶量" : undefined}
          className={`w-full py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1 transition-all ${
            saved
              ? "bg-emerald-500 text-white cursor-default"
              : !ready
                ? "bg-slate-300 dark:bg-slate-700 text-slate-500 dark:text-slate-400 cursor-not-allowed"
                : "bg-sky-500 text-white hover:bg-sky-600 shadow-xs cursor-pointer"
          }`}
        >
          {saved ? <CheckCircle2 size={13} /> : <Sparkles size={13} />}
          <span>{saved ? "已存入喂养记录 ✨" : !ready ? "选择上方选项后确认" : "确认保存喂养记录"}</span>
        </button>
      </div>
    );
  }

  // Render Sleep Action Card
  if (initialAction.type === "sleep") {
    const startT = cardData.startTime;
    const endT = cardData.endTime;
    const durMin = interval?.minutes ?? 0;
    const ready = Boolean(interval);
    const { type, notes } = cardData;
    return (
      <div className="my-2.5 p-3 bg-gradient-to-br from-indigo-50/90 to-purple-50/40 rounded-2xl border border-indigo-200/70 shadow-xs text-xs space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-bold text-indigo-900 flex items-center gap-1.5">
            <span>😴</span> 睡眠记录确认
          </span>
          <div className="flex items-center gap-1.5">
            {!saved && !saving && (
              <button
                onClick={() => setIsEditing(!isEditing)}
                className="text-[10px] text-indigo-700 hover:text-indigo-900 flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-indigo-100/60 hover:bg-indigo-100 cursor-pointer"
              >
                <Edit2 size={10} />
                <span>{isEditing ? "完成" : "微调"}</span>
              </button>
            )}
            <span className="text-[10px] text-indigo-700 bg-indigo-100 px-2 py-0.5 rounded-full font-semibold">
              {type === "night" ? "夜间睡眠" : "白天小睡"}
            </span>
          </div>
        </div>

        <fieldset disabled={saved || saving} className="contents">
        <div className="flex flex-wrap gap-1.5 items-center">
          <span className="text-[10px] text-text-muted">时长：</span>
          <span className="px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold">
            {Math.floor(durMin / 60)}小时{durMin % 60}分
          </span>
          <div className="flex gap-1.5 ml-auto">
            {[["day", "☀️ 白天小睡"], ["night", "🌙 夜间睡眠"]].map(([v, l]) => (
              <Chip key={v} active={(type || "day") === v} onClick={() => setCardData({ ...cardData, type: v })}>{l}</Chip>
            ))}
          </div>
        </div>

        <label className="flex items-center gap-2 text-text-secondary">
          入睡日期
          <input type="date" value={cardData.date} disabled={saved || saving}
            onChange={e => setCardData({ ...cardData, date: e.target.value })} />
          {interval && interval.endDate !== cardData.date && <span>次日醒来</span>}
        </label>
        {/* 常驻时间修正（AI 没给/给错都能直接改） */}
        <div className="grid grid-cols-2 gap-2">
          <label className="flex items-center gap-1.5 bg-white/85 rounded-xl px-2 py-1.5 text-[11px] text-text-secondary">
            <span className="shrink-0">入睡</span>
            <input
              type="time"
              value={startT}
              onChange={(e) => setCardData({ ...cardData, startTime: e.target.value })}
              className="flex-1 min-w-0 bg-transparent font-bold text-text-primary focus:outline-none"
            />
          </label>
          <label className="flex items-center gap-1.5 bg-white/85 rounded-xl px-2 py-1.5 text-[11px] text-text-secondary">
            <span className="shrink-0">醒来</span>
            <input
              type="time"
              value={endT}
              onChange={(e) => setCardData({ ...cardData, endTime: e.target.value })}
              className="flex-1 min-w-0 bg-transparent font-bold text-text-primary focus:outline-none"
            />
          </label>
        </div>

        <div className="bg-white/85 p-2 rounded-xl text-text-secondary text-[11px] flex items-center justify-between">
          {isEditing ? (
            <div className="flex items-center gap-1 w-full justify-around">
              <input
                type="time"
                value={startT}
                onChange={(e) => setCardData({ ...cardData, startTime: e.target.value })}
                className="px-1.5 py-0.5 bg-slate-50 border border-indigo-300 rounded font-bold"
              />
              <ArrowRight size={12} className="text-indigo-400" />
              <input
                type="time"
                value={endT}
                onChange={(e) => setCardData({ ...cardData, endTime: e.target.value })}
                className="px-1.5 py-0.5 bg-slate-50 border border-indigo-300 rounded font-bold"
              />
            </div>
          ) : (
            <>
              <span>入睡：{startT}</span>
              <ArrowRight size={12} className="text-indigo-400" />
              <span>醒来：{endT}</span>
            </>
          )}
        </div>
        {notes && <p className="text-[10px] text-text-muted px-1">备注：{notes}</p>}

        </fieldset>
        {interval && type !== "night" && (
          <NapDateDialog backdateDialog={backdateDialog} date={cardData.date}
            startTime={startT} endTime={endT} interval={interval}
            disabled={saved || saving || queued}
            onToday={() => setCardData({ ...cardData, date: getLocalDateStr() })}
            onConfirm={handleConfirmSave}
          />
        )}
        <button
          onClick={() => {
            if (type !== "night" && cardData.date < getLocalDateStr()) {
              backdateDialog.current?.showModal();
              return;
            }
            void handleConfirmSave();
          }}
          disabled={saved || saving || !ready}
          title={!ready ? "请检查入睡/醒来时间" : undefined}
          className={`w-full py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1 transition-all ${
            saved
              ? "bg-emerald-500 text-white cursor-default"
              : !ready
                ? "bg-slate-300 dark:bg-slate-700 text-slate-500 dark:text-slate-400 cursor-not-allowed"
                : "bg-indigo-500 text-white hover:bg-indigo-600 shadow-xs cursor-pointer"
          }`}
        >
          {saved ? <CheckCircle2 size={13} /> : <Sparkles size={13} />}
          <span>{saved ? "已存入睡眠记录 ✨" : !ready ? "检查时间后再确认" : "确认保存睡眠记录"}</span>
        </button>
      </div>
    );
  }

  // Render Diaper Action Card
  if (initialAction.type === "diaper") {
    const { type, poopColor, poopConsistency, notes } = cardData;
    const typeLabel = type === "pee" ? "💧 尿尿" : type === "poop" ? "💩 便便" : "💧💩 尿+便";
    return (
      <div className="my-2.5 p-3 bg-gradient-to-br from-amber-50/90 to-yellow-50/40 rounded-2xl border border-amber-200/70 shadow-xs text-xs space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-bold text-amber-900 flex items-center gap-1.5">
            <span>🍑</span> 排便记录确认
          </span>
          <span className="text-[10px] text-amber-800 bg-amber-100 px-2 py-0.5 rounded-full font-semibold">
            {typeLabel}
          </span>
        </div>
        <div className="bg-white/85 p-2 rounded-xl text-text-secondary text-[11px] flex items-center justify-between">
          {poopColor && <span>颜色：{poopColor}</span>}
          {poopConsistency && <span>形态：{poopConsistency}</span>}
          {timeFields}
        </div>
        {notes && <p className="text-[10px] text-text-muted px-1">备注：{notes}</p>}

        <button
          onClick={handleConfirmSave}
          disabled={saved || saving || !timestamp}
          className={`w-full py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1 transition-all cursor-pointer ${
            saved
              ? "bg-emerald-500 text-white cursor-default"
              : "bg-amber-500 text-white hover:bg-amber-600 shadow-xs"
          }`}
        >
          {saved ? <CheckCircle2 size={13} /> : <Sparkles size={13} />}
          <span>{saved ? "已存入排便记录 ✨" : "确认保存排便记录"}</span>
        </button>
      </div>
    );
  }

  // Render Growth Action Card
  if (initialAction.type === "growth") {
    const { weightKg, heightCm, headCircumferenceCm, date, notes } = cardData;
    return (
      <div className="my-2.5 p-3 bg-gradient-to-br from-emerald-50/90 to-teal-50/40 rounded-2xl border border-emerald-200/70 shadow-xs text-xs space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-bold text-emerald-900 flex items-center gap-1.5">
            <span>📈</span> 生长测量记录确认
          </span>
          <div className="flex items-center gap-1.5">
            {!saved && !saving && (
              <button
                onClick={() => setIsEditing(!isEditing)}
                className="text-[10px] text-emerald-700 hover:text-emerald-900 flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-100/60 hover:bg-emerald-100 cursor-pointer"
              >
                <Edit2 size={10} />
                <span>{isEditing ? "完成" : "微调"}</span>
              </button>
            )}
            {date && <span className="text-[10px] text-emerald-800 font-semibold">{date}</span>}
          </div>
        </div>

        <div className="bg-white/85 p-2 rounded-xl text-emerald-800 text-[11px] grid grid-cols-3 gap-1 text-center font-medium">
          {isEditing ? (
            <>
              <div>
                <p className="text-[10px] text-text-muted">体重(kg)</p>
                <input
                  type="number"
                  step="0.01"
                  value={weightKg || ""}
                  onChange={(e) => setCardData({ ...cardData, weightKg: Number(e.target.value) })}
                  className="w-full text-center px-1 py-0.5 bg-slate-50 border border-emerald-300 rounded font-bold"
                />
              </div>
              <div>
                <p className="text-[10px] text-text-muted">身长(cm)</p>
                <input
                  type="number"
                  step="0.1"
                  value={heightCm || ""}
                  onChange={(e) => setCardData({ ...cardData, heightCm: Number(e.target.value) })}
                  className="w-full text-center px-1 py-0.5 bg-slate-50 border border-emerald-300 rounded font-bold"
                />
              </div>
              <div>
                <p className="text-[10px] text-text-muted">头围(cm)</p>
                <input
                  type="number"
                  step="0.1"
                  value={headCircumferenceCm || ""}
                  onChange={(e) => setCardData({ ...cardData, headCircumferenceCm: Number(e.target.value) })}
                  className="w-full text-center px-1 py-0.5 bg-slate-50 border border-emerald-300 rounded font-bold"
                />
              </div>
            </>
          ) : (
            <>
              {weightKg && <div><p className="text-[10px] text-text-muted">体重</p><p className="font-bold">{weightKg} kg</p></div>}
              {heightCm && <div><p className="text-[10px] text-text-muted">身长</p><p className="font-bold">{heightCm} cm</p></div>}
              {headCircumferenceCm && <div><p className="text-[10px] text-text-muted">头围</p><p className="font-bold">{headCircumferenceCm} cm</p></div>}
            </>
          )}
        </div>
        {notes && <p className="text-[10px] text-text-muted px-1">备注：{notes}</p>}

        <button
          onClick={handleConfirmSave}
          disabled={saved || saving}
          className={`w-full py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1 transition-all cursor-pointer ${
            saved
              ? "bg-emerald-500 text-white cursor-default"
              : "bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs"
          }`}
        >
          {saved ? <CheckCircle2 size={13} /> : <Sparkles size={13} />}
          <span>{saved ? "已存入生长曲线 ✨" : "确认存入生长曲线"}</span>
        </button>
      </div>
    );
  }

  if (initialAction.type === "food") {
    const foods = Array.isArray(cardData.foods) ? cardData.foods : [];
    const ready = foods.length > 0;
    return (
      <div className="my-2.5 p-3 bg-gradient-to-br from-orange-50/90 to-amber-50/40 rounded-2xl border border-orange-200/70 shadow-xs text-xs space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-bold text-orange-900 flex items-center gap-1.5">
            <span>🍽️</span> 辅食记录确认
          </span>
          {(cardData.time || cardData.date) && (
            <span className="text-[10px] text-orange-800 font-semibold">
              {[cardData.date, cardData.time].filter(Boolean).join(" ")}
            </span>
          )}
        </div>
        <p className="text-[11px] text-text-primary leading-relaxed">
          {foods.length ? foods.join("、") : "未识别到食材"}
        </p>
        <div className="flex flex-wrap gap-1.5 text-[10px] text-text-muted">
          {cardData.portion && <span>份量：{cardData.portion}</span>}
          {cardData.babyState && <span>状态：{cardData.babyState}</span>}
        </div>
        <button
          onClick={handleConfirmSave}
          disabled={saved || saving || !ready}
          className={`w-full py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1 transition-all ${
            saved
              ? "bg-emerald-500 text-white cursor-default"
              : !ready
                ? "bg-slate-300 text-slate-500 cursor-not-allowed"
                : "bg-orange-500 text-white hover:bg-orange-600 shadow-xs cursor-pointer"
          }`}
        >
          {saved ? <CheckCircle2 size={13} /> : <Sparkles size={13} />}
          <span>{saved ? "已存入辅食记录 ✨" : !ready ? "缺少食材名称" : "确认保存辅食记录"}</span>
        </button>
      </div>
    );
  }

  if (initialAction.type === "food_plan") {
    const ingredients = Array.isArray(cardData.ingredients) ? cardData.ingredients : [];
    return (
      <div className="my-2.5 p-3 bg-gradient-to-br from-emerald-50/90 to-teal-50/40 rounded-2xl border border-emerald-200/70 shadow-xs text-xs space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-bold text-emerald-900 flex items-center gap-1.5">
            <span>🥗</span> 辅食食谱计划确认
          </span>
          <span className="text-[10px] text-emerald-800 font-semibold">{cardData.date || getLocalDateStr()}</span>
        </div>
        <p className="font-bold text-[12px] text-emerald-950">{cardData.name || "营养餐点"}</p>
        {ingredients.length > 0 && (
          <div className="text-[11px] text-text-secondary">
            <span className="font-medium text-emerald-800">食材：</span>{ingredients.join("、")}
          </div>
        )}
        {cardData.nutrition && (
          <div className="text-[10px] text-emerald-700 bg-emerald-100/60 px-2 py-1 rounded-lg">
            💡 {cardData.nutrition}
          </div>
        )}
        <button
          onClick={handleConfirmSave}
          disabled={saved || saving}
          className={`w-full py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1 transition-all ${
            saved
              ? "bg-emerald-500 text-white cursor-default"
              : "bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs cursor-pointer"
          }`}
        >
          {saved ? <CheckCircle2 size={13} /> : <Sparkles size={13} />}
          <span>{saved ? "已加入辅食日程 ✨" : "确认保存辅食计划"}</span>
        </button>
      </div>
    );
  }

  if (initialAction.type === "vaccine") {
    return (
      <div className="my-2.5 p-3 bg-gradient-to-br from-sky-50/90 to-blue-50/40 rounded-2xl border border-sky-200/70 shadow-xs text-xs space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-bold text-sky-900 flex items-center gap-1.5">
            <span>💉</span> 疫苗接种确认
          </span>
          <span className="text-[10px] text-sky-800 font-semibold">{vaccine?.completedDate || "接种日期待核对"}</span>
        </div>
        <p className="font-bold text-[12px] text-sky-950">{vaccine?.name || String(cardData.name || "")} {vaccine?.dose || "剂次待核对"}</p>
        {!vaccine && <p>未确认实际接种日期或接种状态，请在疫苗页核对后录入。</p>}
        <button
          onClick={handleConfirmSave}
          disabled={saved || saving || !vaccine}
          className={`w-full py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1 transition-all ${
            saved
              ? "bg-emerald-500 text-white cursor-default"
              : "bg-sky-600 text-white hover:bg-sky-700 shadow-xs cursor-pointer"
          }`}
        >
          {saved ? <CheckCircle2 size={13} /> : <Sparkles size={13} />}
          <span>{saved ? "已记录接种完成 💉✨" : "确认保存接种记录"}</span>
        </button>
      </div>
    );
  }

  return null;
};
