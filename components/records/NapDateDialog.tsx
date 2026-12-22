"use client";

import { useId, type RefObject } from "react";
import { CuteButton } from "@/components/ui/CuteButton";
import { addDays, getLocalDateStr } from "@/lib/date";

export function NapDateDialog({
  backdateDialog, date, startTime, endTime, interval, disabled, onToday, onConfirm,
}: {
  backdateDialog: RefObject<HTMLDialogElement | null>;
  date: string;
  startTime: string;
  endTime: string;
  interval: { endDate: string; minutes: number };
  disabled: boolean;
  onToday: () => void;
  onConfirm: () => Promise<void>;
}) {
  const titleId = useId();
  return (
    <dialog
      ref={backdateDialog}
      aria-labelledby={titleId}
      onKeyDown={(event) => { if (event.key === "Escape") event.stopPropagation(); }}
      className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-3xl bg-card p-5 text-text-primary shadow-soft backdrop:bg-black/40"
    >
      <h3 id={titleId} className="text-lg font-bold">确认补录白天小睡？</h3>
      <p className="mt-2 text-sm text-text-secondary">
        入睡日期是{date === addDays(getLocalDateStr(), -1) ? "昨天" : "之前的日期"}（{date}），今天是 {getLocalDateStr()}。
      </p>
      <p className="my-4 rounded-2xl bg-primary-light p-3 text-center font-semibold tabular-nums">
        {startTime} – {interval.endDate !== date ? "次日 " : ""}{endTime} · {Math.floor(interval.minutes / 60)}小时{interval.minutes % 60}分钟
      </p>
      <div className="grid gap-2">
        <CuteButton onClick={() => {
          onToday();
          backdateDialog.current?.close();
        }}>改为今天，返回核对</CuteButton>
        <CuteButton variant="secondary" disabled={disabled} onClick={() => {
          backdateDialog.current?.close();
          void onConfirm();
        }}>仍按 {date} 保存</CuteButton>
        <CuteButton variant="ghost" onClick={() => backdateDialog.current?.close()}>取消</CuteButton>
      </div>
    </dialog>
  );
}
