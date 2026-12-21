import { addDays, getLocalDateStr, getLocalTimeStr, isValidDateStr, localTimeToUtcIso } from "../date";
import { isoTimestamp } from "../growdesk/bridge-protocol";
import { positiveDose } from "../growdesk/nutrition-validation";

const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function toolTimestamp(raw: unknown, now = new Date()) {
  if (raw === undefined) return now.toISOString();
  const time = typeof raw === "string" ? raw.trim() : "";
  return clock.test(time) ? localTimeToUtcIso(time, getLocalDateStr(now)) : isoTimestamp(time);
}

export function toolSleepInterval(input: Record<string, unknown>, now = new Date()) {
  const start = String(input.startTime ?? input.start_time ?? input.start ?? "").trim();
  const end = String(input.endTime ?? input.end_time ?? input.end ?? "").trim();
  const duration = input.durationMinutes ?? input.duration_minutes ?? input.duration;
  const date = input.date;
  if (date !== undefined && (typeof date !== "string" || !isValidDateStr(date))) throw new Error("入睡日期无效");
  let startIso: string;
  let endIso: string;
  if (!start && !end && typeof duration === "number" && Number.isInteger(duration) && duration > 0 && duration <= 1200) {
    endIso = now.toISOString();
    startIso = new Date(now.getTime() - duration * 60000).toISOString();
    if (date && date !== getLocalDateStr(new Date(startIso))) throw new Error("补录睡眠请明确起止时间");
  } else if (clock.test(start) && clock.test(end)) {
    const overnight = end < start;
    const day = date ?? addDays(getLocalDateStr(now), overnight ? -1 : 0);
    startIso = localTimeToUtcIso(start, day);
    endIso = localTimeToUtcIso(end, overnight ? addDays(day, 1) : day);
  } else {
    if (!start || !end) throw new Error("睡眠记录缺少具体入睡与醒来时间，请先追问确认");
    startIso = isoTimestamp(start);
    endIso = isoTimestamp(end);
  }
  const minutes = (Date.parse(endIso) - Date.parse(startIso)) / 60000;
  if (!(minutes > 0 && minutes <= 1200)) throw new Error("睡眠结束须晚于开始，单次不能超过 20 小时");
  return { startIso, endIso };
}

export function supplementFields(input: Record<string, unknown>, now = new Date()) {
  const dose = input.dose === undefined ? 1 : positiveDose(input.dose);
  if (dose > 100) throw new Error("dose 不能超过 100");
  const date = input.date === undefined ? getLocalDateStr(now) : input.date;
  const time = input.time === undefined ? getLocalTimeStr(now) : input.time;
  if (typeof date !== "string" || !isValidDateStr(date) || typeof time !== "string" || !clock.test(time)) {
    throw new Error("请核对补剂日期和时间");
  }
  if (input.unitName !== undefined && (typeof input.unitName !== "string" || !input.unitName.trim())) throw new Error("请核对补剂单位");
  return { dose, date, time };
}
