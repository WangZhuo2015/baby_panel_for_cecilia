"use client";
import { useBabyStore } from "@/stores/useBabyStore";
import { recordScopeKey } from "@/lib/record-scope";

import { useState, useEffect, useRef } from "react";
import {
  Moon,
  Sun,
  ChevronDown,
  CheckCircle2,
  Minus,
  Plus,
  Clock,
  Edit3,
} from "lucide-react";
import { NapDateDialog } from "./NapDateDialog";
import { CuteButton } from "@/components/ui/CuteButton";
import { CuteInput } from "@/components/ui/CuteInput";
import { CuteCard } from "@/components/ui/CuteCard";
import { SegmentControl } from "@/components/ui/SegmentControl";
import { QuickAiButton } from "@/components/ui/QuickAiButton";
import { VoiceConfirmEntry } from "@/components/ui/VoiceConfirmEntry";
import { sleepCardInterval } from "@/lib/ai-card-input";
import { addDays, getLocalDateStr, formatIsoToLocalTime, getLocalTimeStr } from "@/lib/date";
import {
  getPastIsoTime,
  resolvePastStartTime,
  adjustLiveStartTime,
  formatElapsedDuration,
} from "@/lib/sleep-timer";
import type { SleepType, SleepRecord } from "@/types";

const ASLEEP_METHODS = [
  { id: "self", label: "自主入睡 🌟" },
  { id: "nursing", label: "奶睡 🍼" },
  { id: "holding", label: "抱哄入睡 🤱" },
  { id: "rocking", label: "轻拍摇晃 🛋️" },
  { id: "stroller", label: "推车/出行 🛒" },
];

const WAKE_MOODS = [
  { id: "happy", label: "开心笑 😊", color: "text-amber-500 bg-amber-50 border-amber-200" },
  { id: "calm", label: "平静正常 👶", color: "text-blue-500 bg-blue-50 border-blue-200" },
  { id: "crying", label: "哭闹烦躁 😭", color: "text-red-500 bg-red-50 border-red-200" },
];

function LiveSleepDuration({ startIso }: { startIso: string }) {
  const [text, setText] = useState(() => formatElapsedDuration(startIso).text);
  useEffect(() => {
    const tick = () => setText(formatElapsedDuration(startIso).text);
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [startIso]);

  return <>{text}</>;
}

export interface SleepFormProps {
  mode?: "create" | "edit";
  initialData?: Partial<SleepRecord> | any;
  onSubmit: (data: {
    startTime: string;
    endTime: string;
    type: SleepType;
    nightWakingCount: number;
    notes?: string;
    date?: string;
  }) => Promise<void>;
  onCancel?: () => void;
  saving?: boolean;
}

export function SleepForm({
  mode = "create",
  initialData,
  onSubmit,
  onCancel,
  saving = false,
}: SleepFormProps) {
  const isEdit = mode === "edit";
  const scope = useBabyStore(recordScopeKey);
  const sleepKey = "baby_active_sleep_start:" + scope;
  const typeKey = "baby_active_sleep_type:" + scope;

  // Live Timer State (persisted in localStorage, only for create mode)
  const [isLiveSleeping, setIsLiveSleeping] = useState(false);
  const [liveStartTime, setLiveStartTime] = useState<string | null>(null);
  const [isCustomTimeOpen, setIsCustomTimeOpen] = useState(false);
  const [customStartTime, setCustomStartTime] = useState<string>(() => getLocalTimeStr());
  const [isEditingLiveStart, setIsEditingLiveStart] = useState(false);
  const [liveEditTime, setLiveEditTime] = useState<string>("");

  // Manual Form State
  // Only untouched times follow the sleep type. The start date stays selected.
  const [sleepType, setSleepType] = useState<SleepType>(() => {
    const rawType = initialData?.type ?? initialData?.sleepType;
    if (rawType === "nap" || rawType === "day") return "day";
    return "night";
  });
  const night = sleepType === "night";
  const now = new Date();
  const today = getLocalDateStr(now);
  const [date, setDate] = useState(() => {
    if (initialData?.startTime) return getLocalDateStr(new Date(initialData.startTime));
    return !isEdit && night && getLocalTimeStr(now) < "12:00" ? addDays(today, -1) : today;
  });
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const quickDates = [
    { label: "今天", value: today },
    { label: "昨天", value: addDays(today, -1) },
    { label: "前天", value: addDays(today, -2) },
  ];
  const isQuickDate = quickDates.some((option) => option.value === date);
  const [enteredStart, setStartTime] = useState<string | null>(() =>
    initialData?.startTime ? formatIsoToLocalTime(initialData.startTime) : isEdit ? "" : null
  );
  const [enteredEnd, setEndTime] = useState<string | null>(() =>
    initialData?.endTime ? formatIsoToLocalTime(initialData.endTime) : isEdit ? "" : null
  );

  const startTime = enteredStart ?? (night ? "21:30" : "");
  const endTime = enteredEnd ?? (night ? "07:00" : "");

  const [nightWaking, setNightWaking] = useState<number>(() => {
    return typeof initialData?.nightWakingCount === "number" ? initialData.nightWakingCount : 0;
  });

  const [fallingAsleepMethod, setFallingAsleepMethod] = useState<string>(() => {
    if (initialData?.notes) {
      const match = ASLEEP_METHODS.find((m) => initialData.notes.includes(m.label));
      if (match) return match.id;
    }
    return "self";
  });

  const [wakeUpMood, setWakeUpMood] = useState<string>(() => {
    if (initialData?.notes) {
      const match = WAKE_MOODS.find((m) => initialData.notes.includes(m.label));
      if (match) return match.id;
    }
    return "happy";
  });

  const [notes, setNotes] = useState<string>(() => {
    if (!initialData?.notes) return "";
    let clean = initialData.notes;
    for (const m of ASLEEP_METHODS) clean = clean.replace(m.label, "");
    for (const m of WAKE_MOODS) clean = clean.replace(m.label, "");
    return clean.replace(/^[ ·|]+|[ ·|]+$/g, "").trim();
  });

  const dispatchSleepTimerUpdate = () => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("baby:sleep-timer-updated"));
    }
  };

  // Load and continuously sync live sleep session from localStorage (and on events)
  useEffect(() => {
    if (isEdit || !scope) return;
    const syncFromStorage = () => {
      try {
        const storedStart = localStorage.getItem(sleepKey);
        const storedType = localStorage.getItem(typeKey);
        if (storedStart && !Number.isNaN(new Date(storedStart).getTime())) {
          setIsLiveSleeping(true);
          setLiveStartTime(storedStart);
          if (storedType) {
            setSleepType(storedType === "nap" || storedType === "day" ? "day" : "night");
          }
        } else {
          setIsLiveSleeping(false);
          setLiveStartTime(null);
        }
      } catch {
        // Ignore
      }
    };
    syncFromStorage();
    window.addEventListener("baby:sleep-timer-updated", syncFromStorage);
    window.addEventListener("storage", syncFromStorage);
    return () => {
      window.removeEventListener("baby:sleep-timer-updated", syncFromStorage);
      window.removeEventListener("storage", syncFromStorage);
    };
  }, [isEdit, scope, sleepKey, typeKey]);

  const handleStartLiveSleep = (customIso?: string) => {
    if (!scope) return;
    const isoStart = customIso || new Date().toISOString();
    setIsLiveSleeping(true);
    setLiveStartTime(isoStart);
    setIsCustomTimeOpen(false);
    setIsEditingLiveStart(false);
    try {
      localStorage.setItem(sleepKey, isoStart);
      localStorage.setItem(typeKey, sleepType);
      dispatchSleepTimerUpdate();
    } catch {
      // Ignore
    }
  };

  const handleStartWithCustomTime = () => {
    const resolvedIso = resolvePastStartTime(customStartTime);
    handleStartLiveSleep(resolvedIso);
  };

  const handleToggleLiveSleepType = (newType: SleepType) => {
    setSleepType(newType);
    try {
      localStorage.setItem(typeKey, newType);
      dispatchSleepTimerUpdate();
    } catch {
      // Ignore
    }
  };

  const handleAdjustLiveStartByDelta = (deltaMinutes: number) => {
    if (!liveStartTime) return;
    const newIso = adjustLiveStartTime(liveStartTime, deltaMinutes);
    setLiveStartTime(newIso);
    setLiveEditTime(formatIsoToLocalTime(newIso));
    try {
      localStorage.setItem(sleepKey, newIso);
      dispatchSleepTimerUpdate();
    } catch {
      // Ignore
    }
  };

  const handleSaveLiveEditTime = () => {
    if (!liveEditTime) return;
    const resolvedIso = resolvePastStartTime(liveEditTime);
    setLiveStartTime(resolvedIso);
    setIsEditingLiveStart(false);
    try {
      localStorage.setItem(sleepKey, resolvedIso);
      dispatchSleepTimerUpdate();
    } catch {
      // Ignore
    }
  };

  const handleWakeUpLiveSleep = () => {
    if (!liveStartTime) return;
    const now = new Date();
    const start = new Date(liveStartTime);

    setStartTime(getLocalTimeStr(start));
    setEndTime(now.getTime() - start.getTime() > 20 * 3600000 ? "" : getLocalTimeStr(now));
    setDate(getLocalDateStr(start));

    setIsLiveSleeping(false);
    setLiveStartTime(null);
    setIsEditingLiveStart(false);
    try {
      localStorage.removeItem(sleepKey);
      localStorage.removeItem(typeKey);
      dispatchSleepTimerUpdate();
    } catch {
      // Ignore
    }
  };

  const handleCancelLiveSleep = () => {
    if (!confirm("确定要放弃本次实时睡眠计时吗？")) return;
    setIsLiveSleeping(false);
    setLiveStartTime(null);
    setIsEditingLiveStart(false);
    try {
      localStorage.removeItem(sleepKey);
      localStorage.removeItem(typeKey);
      dispatchSleepTimerUpdate();
    } catch {
      // Ignore
    }
  };

  const interval = sleepCardInterval({ date, startTime, endTime });
  const durationText = interval ? `${Math.floor(interval.minutes / 60)}小时${interval.minutes % 60}分钟` : "--";

  const backdateDialog = useRef<HTMLDialogElement>(null);

  const handleFormSubmit = async (confirmed = false) => {
    if (!interval || saving || !scope) return;
    if (!confirmed && !isEdit && !night && date < getLocalDateStr()) {
      backdateDialog.current?.showModal();
      return;
    }

    let finalNotes = notes.trim();
    const methodLabel = ASLEEP_METHODS.find((m) => m.id === fallingAsleepMethod)?.label;
    const moodLabel = WAKE_MOODS.find((m) => m.id === wakeUpMood)?.label;

    const tagStrings = [methodLabel, moodLabel].filter(Boolean);
    if (tagStrings.length > 0) {
      finalNotes = finalNotes ? `${tagStrings.join(" · ")} | ${finalNotes}` : tagStrings.join(" · ");
    }

    await onSubmit({
      startTime: interval.startTime,
      endTime: interval.endTime,
      type: sleepType,
      nightWakingCount: sleepType === "night" ? nightWaking : 0,
      notes: finalNotes || (isEdit ? "" : undefined),
      date,
    });
  };

  return (
    <div className="space-y-4">
      {/* Quick AI Advisor & Voice (Create Mode Only) */}
      {!isEdit && (
        <>
          <div className="flex items-center justify-between bg-white dark:bg-card px-3.5 py-2.5 rounded-2xl border border-primary/20 shadow-2xs">
            <div className="flex items-center gap-2">
              <span className="text-base">😴</span>
              <span className="text-xs font-medium text-text-primary">接觉、落地醒或作息疑问？</span>
            </div>
            <QuickAiButton
              contextType="sleep"
              label="睡眠顾问"
              contextTitle="睡眠与作息规律顾问"
              variant="compact"
            />
          </div>
          <VoiceConfirmEntry contextType="sleep" />
        </>
      )}

      {/* 🌙 实时入睡快捷卡片 (Create Mode Only) */}
      {!isEdit && (
        <CuteCard className="p-4 bg-gradient-to-br from-indigo-900 via-purple-900 to-indigo-950 text-white shadow-xl relative overflow-hidden border-0">
          <div className="absolute -top-10 -right-10 w-36 h-36 rounded-full bg-purple-500/20 blur-2xl pointer-events-none" />
          <div className="absolute -bottom-10 -left-10 w-36 h-36 rounded-full bg-indigo-500/20 blur-2xl pointer-events-none" />

          {isLiveSleeping ? (
            <div className="relative text-center py-1 space-y-3">
              {/* Header: Status badge & Sleep type switch */}
              <div className="flex flex-wrap items-center justify-center gap-2 min-[380px]:justify-between">
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/15 text-purple-200 text-xs font-medium backdrop-blur-md animate-pulse">
                  <Moon size={13} className="text-yellow-300" />
                  宝宝睡眠中
                </div>
                <div className="flex shrink-0 items-center bg-black/30 p-0.5 rounded-xl text-[11px] border border-white/10">
                  <button
                    type="button"
                    onClick={() => handleToggleLiveSleepType("night")}
                    className={`px-2.5 py-1 rounded-lg transition-all ${
                      sleepType === "night"
                        ? "bg-purple-600 text-white font-bold shadow-xs"
                        : "text-purple-200/80 hover:text-white"
                    }`}
                  >
                    🌙 夜觉
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleLiveSleepType("day")}
                    className={`px-2.5 py-1 rounded-lg transition-all ${
                      sleepType === "day"
                        ? "bg-purple-600 text-white font-bold shadow-xs"
                        : "text-purple-200/80 hover:text-white"
                    }`}
                  >
                    💤 小睡
                  </button>
                </div>
              </div>

              {/* Timer Duration */}
              <div className="py-1">
                <div className="text-3xl font-mono font-bold text-white tracking-wider">
                  {liveStartTime ? <LiveSleepDuration startIso={liveStartTime} /> : null}
                </div>
                <div className="flex items-center justify-center gap-1.5 mt-1.5">
                  <span className="text-xs text-purple-200/90">
                    入睡时间：{liveStartTime ? formatIsoToLocalTime(liveStartTime) : ""}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (!isEditingLiveStart && liveStartTime) {
                        setLiveEditTime(formatIsoToLocalTime(liveStartTime));
                      }
                      setIsEditingLiveStart(!isEditingLiveStart);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/15 hover:bg-white/25 text-[11px] text-yellow-300 font-medium transition-colors"
                  >
                    <Edit3 size={11} />
                    {isEditingLiveStart ? "收起" : "修改"}
                  </button>
                </div>
              </div>

              {/* In-flight Start Time Editor */}
              {isEditingLiveStart && (
                <div className="p-3 bg-black/40 backdrop-blur-md rounded-2xl border border-white/15 text-left space-y-2.5">
                  <div className="flex items-center justify-between text-xs text-purple-200">
                    <span className="font-semibold flex items-center gap-1 text-white">
                      <Clock size={12} className="text-yellow-300" />
                      调整入睡开始时间
                    </span>
                    <span className="text-[10px] text-purple-300/80">
                      （时长将自动更新）
                    </span>
                  </div>

                  {/* Quick delta buttons */}
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] text-purple-300 shrink-0">微调:</span>
                    <div className="grid grid-cols-2 min-[380px]:grid-cols-4 gap-1.5 flex-1">
                      {[
                        { label: "提前30分", val: -30 },
                        { label: "提前15分", val: -15 },
                        { label: "提前5分", val: -5 },
                        { label: "延后15分", val: 15 },
                      ].map((item) => (
                        <button
                          key={item.label}
                          type="button"
                          onClick={() => handleAdjustLiveStartByDelta(item.val)}
                          className="py-1 rounded-lg bg-white/10 hover:bg-white/20 text-xs text-white font-medium text-center transition-colors btn-press border border-white/5 whitespace-nowrap"
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Exact Time Input & Confirm */}
                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/10">
                    <input
                      type="time" aria-label="调整入睡时间"
                      value={liveEditTime}
                      onChange={(e) => setLiveEditTime(e.target.value)}
                      className="col-span-2 w-full min-w-0 max-w-full min-h-12 text-left [&::-webkit-date-and-time-value]:text-left [color-scheme:dark] bg-white/10 text-white border border-white/20 rounded-xl px-2.5 py-1.5 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-yellow-300"
                    />
                    <button
                      type="button"
                      onClick={handleSaveLiveEditTime}
                      className="px-3 py-1.5 rounded-xl bg-yellow-400 text-purple-950 font-bold text-xs hover:bg-yellow-300 transition-colors btn-press"
                    >
                      确定保存
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsEditingLiveStart(false)}
                      className="px-2.5 py-1.5 rounded-xl bg-white/10 text-purple-200 text-xs hover:bg-white/20 transition-colors"
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}

              {/* Settle / Cancel Actions */}
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleWakeUpLiveSleep}
                  className="flex-1 py-3 rounded-2xl bg-yellow-400 text-purple-950 font-bold text-sm shadow-lg hover:bg-yellow-300 btn-press flex items-center justify-center gap-1.5"
                >
                  <Sun size={17} className="text-purple-950" />
                  宝宝醒了 (结算记录)
                </button>
                <button
                  type="button"
                  onClick={handleCancelLiveSleep}
                  className="px-3 py-3 rounded-2xl bg-white/10 text-white/70 text-xs hover:bg-white/20 transition-colors"
                >
                  放弃本次
                </button>
              </div>
            </div>
          ) : (
            // NOT live sleeping
            <div className="relative py-1 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-white flex items-center gap-1.5">
                    <Moon size={16} className="text-yellow-300" />
                    宝宝准备入睡了吗？
                  </h3>
                  <p className="text-xs text-purple-200/80 mt-0.5">
                    一键实时计时，或从之前入睡时刻开始
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleStartLiveSleep()}
                  className="px-3.5 py-2 rounded-2xl bg-yellow-400 text-purple-950 font-bold text-xs shadow-md hover:bg-yellow-300 btn-press whitespace-nowrap shrink-0 flex items-center gap-1"
                >
                  <Moon size={13} />
                  <span>现在开始计时</span>
                </button>
              </div>

              {/* Past Presets & Custom Time Trigger */}
              <div className="pt-2 border-t border-white/10">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] text-purple-200 font-medium flex items-center gap-1">
                    <Clock size={12} className="text-yellow-300" />
                    已提前入睡？直接倒推开始：
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (!isCustomTimeOpen) {
                        setCustomStartTime(getLocalTimeStr());
                      }
                      setIsCustomTimeOpen(!isCustomTimeOpen);
                    }}
                    className="text-[11px] text-yellow-300 hover:text-yellow-200 font-medium underline underline-offset-2 transition-colors"
                  >
                    {isCustomTimeOpen ? "收起" : "指定时刻..."}
                  </button>
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  {[
                    { label: "5分前", mins: 5 },
                    { label: "10分前", mins: 10 },
                    { label: "15分前", mins: 15 },
                    { label: "30分前", mins: 30 },
                  ].map((p) => (
                    <button
                      key={p.mins}
                      type="button"
                      onClick={() => handleStartLiveSleep(getPastIsoTime(p.mins))}
                      className="py-1.5 px-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs text-purple-100 font-medium text-center transition-all btn-press border border-white/10"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                {/* Custom Time Picker Expandable */}
                {isCustomTimeOpen && (
                  <div className="mt-2.5 p-3 bg-black/40 backdrop-blur-md rounded-2xl border border-white/15 grid grid-cols-1 sm:grid-cols-[auto_minmax(0,1fr)] items-center gap-2">
                    <span className="text-xs text-purple-200 shrink-0">入睡时间:</span>
                    <input
                      type="time" aria-label="指定入睡时间"
                      value={customStartTime}
                      onChange={(e) => setCustomStartTime(e.target.value)}
                      className="w-full min-w-0 max-w-full min-h-12 text-left [&::-webkit-date-and-time-value]:text-left [color-scheme:dark] bg-white/10 text-white border border-white/20 rounded-xl px-2.5 py-1.5 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-yellow-300"
                    />
                    <button
                      type="button"
                      onClick={handleStartWithCustomTime}
                      className="col-span-full py-2.5 rounded-xl bg-yellow-400 text-purple-950 font-bold text-xs hover:bg-yellow-300 transition-colors whitespace-nowrap btn-press"
                    >
                      从该时刻开始计时
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </CuteCard>
      )}

      {/* 睡眠类型与时长统计 */}
      <CuteCard className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold text-text-secondary uppercase tracking-wider">
            睡眠类型
          </h3>
          <span className="text-xs font-bold text-primary bg-primary-soft px-2.5 py-1 rounded-full">
            总时长：{durationText}
          </span>
        </div>

        <SegmentControl
          options={[
            { value: "night", label: "🌙 夜间长觉" },
            { value: "day", label: "💤 白天小睡" },
          ]}
          value={sleepType}
          onChange={(v) => setSleepType(v as SleepType)}
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
          <div className="min-w-0">
            <CuteInput label="入睡时间"
              type="time"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              className="max-w-full min-h-12 text-left [&::-webkit-date-and-time-value]:text-left"
            />
          </div>

          <div className="min-w-0">
            <CuteInput label="醒来时间"
              type="time"
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              className="max-w-full min-h-12 text-left [&::-webkit-date-and-time-value]:text-left"
            />
          </div>
        </div>

        <div role="group" aria-label="入睡日期" className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <span className="pl-1 text-sm font-medium text-text-secondary">入睡日期</span>
            <button
              type="button"
              aria-expanded={isDatePickerOpen}
              onClick={() => setIsDatePickerOpen(!isDatePickerOpen)}
              className="flex min-h-10 items-center gap-1 px-1 text-sm font-medium text-text-primary btn-press"
            >
              其他日期
              {!isQuickDate && <strong>{date || "请选择"}</strong>}
              <ChevronDown size={16} className={isDatePickerOpen ? "rotate-180" : ""} />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {quickDates.map(({ label, value }) => {
              const selected = date === value;
              const [, month, day] = value.split("-");
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    setDate(value);
                    setIsDatePickerOpen(false);
                  }}
                  className={`rounded-2xl border py-2 text-sm transition-colors btn-press ${
                    selected
                      ? "border-primary bg-primary-light font-bold text-text-primary ring-1 ring-primary"
                      : "border-divider text-text-secondary hover:bg-primary-light"
                  }`}
                >
                  <span className="flex items-center justify-center gap-1">
                    {selected && <CheckCircle2 size={14} />}
                    {label}
                  </span>
                  <span className="block text-xs">{Number(month)}月{Number(day)}日</span>
                </button>
              );
            })}
          </div>
          {isDatePickerOpen && (
            <CuteInput
              aria-label="入睡日期"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          )}
          {interval && interval.endDate !== date && (
            <p className="text-xs text-text-secondary">
              次日醒来 · {interval.endDate}
              {date === today && "（昨晚入睡请选择“昨天”）"}
            </p>
          )}
          {(!startTime || !endTime) && <p className="mt-2 text-xs text-text-secondary">请填写入睡和醒来时间。</p>}
          {!date && <p role="alert">请选择入睡日期。</p>}
          {date && startTime && endTime && !interval && <p role="alert">请核对入睡和醒来时间，时长须大于零且不超过 20 小时。</p>}
        </div>
      </CuteCard>

      {/* 夜醒次数 (仅夜觉) */}
      {sleepType === "night" && (
        <CuteCard className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-xs font-bold text-text-primary block">
                👶 夜醒次数
              </h3>
              <p className="text-[10px] text-text-muted">记录宝宝半夜醒来喝奶或哭闹次数</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setNightWaking(Math.max(0, nightWaking - 1))}
                className="w-8 h-8 rounded-full bg-primary-light text-primary flex items-center justify-center font-bold text-sm btn-press hover:bg-primary/20"
              >
                <Minus size={14} />
              </button>
              <span className="text-sm font-extrabold text-primary w-8 text-center">
                {nightWaking}次
              </span>
              <button
                type="button"
                onClick={() => setNightWaking(nightWaking + 1)}
                className="w-8 h-8 rounded-full bg-primary-light text-primary flex items-center justify-center font-bold text-sm btn-press hover:bg-primary/20"
              >
                <Plus size={14} />
              </button>
            </div>
          </div>

          {/* Quick Chips */}
          <div className="flex gap-2 pt-1">
            {[
              { val: 0, label: "0次 (整觉)" },
              { val: 1, label: "1次" },
              { val: 2, label: "2次" },
              { val: 3, label: "3次+" },
            ].map((c) => (
              <button
                key={c.val}
                type="button"
                onClick={() => setNightWaking(c.val)}
                className={`flex-1 py-1.5 rounded-xl text-xs font-medium transition-all whitespace-nowrap btn-press ${
                  nightWaking === c.val
                    ? "bg-primary text-white font-bold shadow-soft"
                    : "bg-gray-100 text-text-secondary hover:bg-gray-200"
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>
        </CuteCard>
      )}

      {/* 哄睡方式与醒来状态 */}
      <CuteCard className="p-4 space-y-3">
        <div>
          <span className="text-xs font-semibold text-text-secondary block mb-1.5">
            🛏️ 入睡方式
          </span>
          <div className="flex flex-wrap gap-1.5">
            {ASLEEP_METHODS.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setFallingAsleepMethod(m.id)}
                className={`px-3 py-1.5 rounded-xl text-xs transition-all whitespace-nowrap btn-press ${
                  fallingAsleepMethod === m.id
                    ? "bg-primary text-white font-bold shadow-sm"
                    : "bg-gray-100 text-text-secondary hover:bg-gray-200"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div className="pt-2 border-t border-divider/60">
          <span className="text-xs font-semibold text-text-secondary block mb-1.5">
            ☀️ 醒来情绪
          </span>
          <div className="grid grid-cols-3 gap-2">
            {WAKE_MOODS.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setWakeUpMood(m.id)}
                className={`py-2 rounded-xl text-xs border text-center transition-all whitespace-nowrap btn-press ${
                  wakeUpMood === m.id
                    ? `${m.color} font-bold shadow-sm ring-2 ring-primary/20`
                    : "bg-white text-text-secondary border-divider hover:bg-gray-50"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <CuteInput label="备注说明（可选）"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="如：哄睡顺畅 / 易惊醒 / 换了睡袋"
          />
        </div>
      </CuteCard>

      {!isEdit && !night && interval && (
        <NapDateDialog backdateDialog={backdateDialog} date={date}
          startTime={startTime} endTime={endTime} interval={interval}
          disabled={saving || !scope}
          onToday={() => setDate(getLocalDateStr())}
          onConfirm={() => handleFormSubmit(true)}
        />
      )}

      {/* Buttons */}
      <div className="pt-2 flex gap-3">
        {isEdit && onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="flex-1 py-3 rounded-full border border-primary-soft text-text-secondary text-sm font-medium btn-press hover:bg-gray-50"
          >
            取消
          </button>
        )}
        <CuteButton
          variant="primary"
          size="lg"
          fullWidth={!isEdit}
          onClick={() => handleFormSubmit()}
          disabled={saving || !interval || !scope}
          className={`flex items-center justify-center gap-2 ${isEdit ? "flex-1" : ""}`}
        >
          <CheckCircle2 size={18} />
          {saving ? "保存中..." : isEdit ? "保存修改" : "保存睡眠记录"}
        </CuteButton>
      </div>
    </div>
  );
}
