import { getLocalDateStr } from "@/lib/date";
import { fetchCompleteList } from "./paged-list";
import { isoTimestamp, wireVersion } from "./bridge-protocol";
import crypto from "node:crypto";
import { BridgeError, pathId, requireData, type BridgeFetch, type BridgeResult } from "./bridge-protocol";
import type { LegacyRecordKind } from "./record-list";

export async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new BridgeError(400, "INVALID_JSON_BODY", "请求体必须为有效的 JSON 对象");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new BridgeError(400, "INVALID_JSON_BODY", "请求体必须为 JSON 对象");
  }
  return body as Record<string, unknown>;
}

export function idempotencyKey(body: Record<string, unknown>, request: Request): string {
  const supplied = body.clientId ?? request.headers.get("idempotency-key");
  if (supplied === undefined || supplied === null || supplied === "") return crypto.randomUUID();
  if (typeof supplied !== "string" || supplied.length > 200) {
    throw new BridgeError(400, "INVALID_IDEMPOTENCY_KEY", "幂等键格式错误");
  }
  return supplied;
}

export function recordPath(kind: LegacyRecordKind, babyId: string, id?: string): string {
  const base = kind === "timeline"
    ? `/api/v1/babies/${pathId(babyId)}/timeline`
    : `/api/v1/babies/${pathId(babyId)}/records/${kind}`;
  return id === undefined ? base : `${base}/${pathId(id)}`;
}

export async function fetchRecordDetail<T extends { id?: unknown; babyId?: unknown }>(
  fetchApi: BridgeFetch,
  token: string,
  babyId: string,
  id: string,
  kind: Exclude<LegacyRecordKind, "timeline">,
): Promise<T> {
  const response = await fetchApi<T>(recordPath(kind, babyId, id), { accessToken: token });
  const data = requireData(response);
  if (!data || typeof data !== "object" || Array.isArray(data) || data.id !== id || data.babyId !== babyId) {
    throw new BridgeError(502, "UPSTREAM_SCOPE_MISMATCH", "GrowDesk 返回的记录不属于当前宝宝");
  }
  return data;
}

export function requireWriteData<T>(response: BridgeResult<T>, message: string): T {
  if (!response.ok || response.data === undefined) {
    throw new BridgeError(response.ok ? 502 : response.status, response.error?.code || "UPSTREAM_WRITE_FAILED", response.error?.message || message, response.error?.details);
  }
  if (response.data === null) throw new BridgeError(502, "UPSTREAM_INVALID_RESPONSE", message);
  return response.data;
}

// The native Go snapshot API uses id, while older adapters return deletedId.
export function requireDeleteReceipt(response: BridgeResult<unknown>, type: string, targetId: string) {
  const data = requireWriteData(response, `Failed to delete ${type} record`) as Record<string, unknown>;
  const legacy = data.deletedId === targetId;
  const native = data.id === targetId && data.success === true && data.deleted === true
    && data.entityType === type && typeof data.snapshotId === "string" && data.snapshotId.trim() !== "";
  if ((!legacy && !native) || (data.deletedId !== undefined && !legacy)
      || (data.id !== undefined && data.id !== targetId)
      || (data.entityType !== undefined && data.entityType !== type)
      || (data.success !== undefined && data.success !== true)
      || (data.deleted !== undefined && data.deleted !== true)) {
    throw new BridgeError(502, "UPSTREAM_INVALID_RESPONSE", "删除回执不匹配，请刷新核对");
  }
}

// A delete by date means the latest record on that day. Calendar fields on
// food and health records are already local dates, unlike event instants.
export async function latestRecordOnDate(fetchApi: BridgeFetch, token: string, babyId: string, kind: string, date: string) {
  const resources = new Map([
    ["growth", "growth-measurements"], ["medical_report", "medical-reports"], ["vaccine", "vaccines/records"],
    ...["feeding", "sleep", "diaper", "food", "supplement"].map(name => [name, `records/${name}`] as const),
  ]);
  const resource = resources.get(kind);
  if (!resource) throw new Error("不支持按日期删除这种记录");
  const rows = await fetchCompleteList<Record<string, unknown>>(fetchApi, token, `/api/v1/babies/${pathId(babyId)}/${resource}`);
  let latest: { id: string; version: string; time: number } | undefined;
  for (const row of rows) {
    if (row.babyId !== babyId) throw new Error("记录归属不一致，请刷新核对");
    const instant = kind === "sleep" ? row.startedAt ?? row.startTime : row.occurredAt;
    const day = kind === "food" ? row.recordDate ?? row.date
      : kind === "growth" ? row.measurementDate ?? row.date
      : kind === "medical_report" ? row.reportDate ?? row.date
      : kind === "vaccine" ? row.completedDate ?? row.administeredDate ?? row.scheduledDate ?? row.date
      : getLocalDateStr(new Date(isoTimestamp(instant)));
    if (day !== date) continue;
    const time = Date.parse(isoTimestamp(instant ?? row.createdAt));
    if (!latest || latest.time < time) latest = { id: pathId(row.id), version: wireVersion(row.version), time };
  }
  return latest;
}
