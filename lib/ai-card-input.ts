import { addDays, getLocalDateStr, getLocalTimeStr, isValidDateStr, localTimeToUtcIso } from "./date";
import { isoTimestamp } from "./growdesk/bridge-protocol";
import { parseVaccineRecordInput } from "./vaccine-records";

function sleepClock(raw: unknown) {
  if (typeof raw !== "string") return null;
  const value = raw.trim().replace("：", ":");
  if (/^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(value)) return { time: value.padStart(5, "0"), date: "" };
  try {
    const instant = new Date(isoTimestamp(value));
    return { time: getLocalTimeStr(instant), date: getLocalDateStr(instant) };
  } catch { return null; }
}

export function recordCardFields(data: Record<string, unknown>, now = new Date()) {
  const raw = data.timestamp ?? data.time ?? data.occurredAt;
  const value = raw === undefined && data.date === undefined ? now.toISOString() : raw;
  const parsed = sleepClock(value);
  const date = data.date === undefined ? parsed?.date || getLocalDateStr(now) : String(data.date);
  const conflict = parsed?.date && parsed.date !== date;
  return { date, timestamp: conflict ? "" : parsed?.time ?? "", originalInstant: parsed?.date ? value : undefined };
}

export function recordCardTimestamp(data: { date: string; timestamp: string; originalInstant?: unknown }) {
  if (!isValidDateStr(data.date)) return null;
  const parsed = sleepClock(data.timestamp);
  if (!parsed || parsed.date) return null;
  const original = sleepClock(data.originalInstant);
  if (original?.date === data.date && original.time === parsed.time) return isoTimestamp(data.originalInstant);
  return localTimeToUtcIso(parsed.time, data.date);
}

export function feedingCardAmounts(data: Record<string, unknown>) {
  const nursing = data.type === "breast" || data.type === "mixed";
  const bottle = data.type === "formula" || data.type === "bottle_breast" || data.type === "mixed";
  if (!nursing && !bottle) return null;
  const amountMl = Number(data.amountMl ?? 0);
  const leftMinutes = Number(data.leftMinutes ?? 0);
  const rightMinutes = Number(data.rightMinutes ?? 0);
  if (bottle && !(amountMl > 0 && amountMl <= 3000)) return null;
  if (nursing && (![leftMinutes, rightMinutes].every(n => Number.isInteger(n) && n >= 0 && n <= 180)
      || leftMinutes + rightMinutes <= 0)) return null;
  return {
    amountMl: bottle ? amountMl : undefined,
    leftMinutes: nursing ? leftMinutes : undefined,
    rightMinutes: nursing ? rightMinutes : undefined,
  };
}

// The card edits Shanghai calendar dates and minute-resolution wall times.
export function sleepCardFields(data: Record<string, unknown>, today = getLocalDateStr()) {
  const start = sleepClock(data.startTime ?? data.startedAt);
  const end = sleepClock(data.endTime ?? data.endedAt);
  const overnight = start && end && end.time < start.time;
  const date = start?.date || (typeof data.date === "string" ? data.date :
    addDays(end?.date || today, overnight ? -1 : 0));
  const expectedEnd = overnight ? addDays(date, 1) : date;
  return {
    date, startTime: start?.time ?? "",
    endTime: end?.date && end.date !== expectedEnd ? "" : end?.time ?? "",
  };
}

export function sleepCardInterval(data: { date: string; startTime: string; endTime: string }) {
  const { date, startTime, endTime } = data;
  const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (!isValidDateStr(date) || !validTime.test(startTime) || !validTime.test(endTime)) return null;
  const endDate = endTime < startTime ? addDays(date, 1) : date;
  const start = localTimeToUtcIso(startTime, date);
  const end = localTimeToUtcIso(endTime, endDate);
  const minutes = (Date.parse(end) - Date.parse(start)) / 60_000;
  return minutes > 0 && minutes <= 20 * 60 ? { startTime: start, endTime: end, minutes, endDate } : null;
}

export function completedVaccineCard(data: Record<string, unknown>) {
  try {
    const input = parseVaccineRecordInput(data);
    if (input.recordStatus !== "completed") return null;
    return {
      name: input.name, vaccineId: data.vaccineId === undefined ? undefined : input.vaccineId,
      dose: input.dose, doseNumber: input.doseNumber, completedDate: input.completedDate,
      isCompleted: true,
    };
  } catch { return null; }
}
