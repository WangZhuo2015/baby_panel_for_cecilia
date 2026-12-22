import { createHash, randomUUID } from "node:crypto";
import type { MedicationRecord as StoredMedicationRecord, Prisma } from "@/generated/prisma/client";
import { GROWDESK_CONFIG } from "@/lib/config";
import { getLocalDateStr, getLocalDayUtcRange, isValidDateStr } from "@/lib/date";
import { BridgeError, isoTimestamp, pathId, requireData, wireVersion, type BridgeFetch } from "@/lib/growdesk/bridge-protocol";
import { growdeskFetch } from "@/lib/growdesk/client";
import { evaluateMedicationSafety, MEDICATION_WINDOW_MS } from "@/lib/medication-safety";
import { prisma } from "@/lib/prisma";
import { NotFoundError, ValidationError } from "@/lib/records/service";
import { MEDICATION_FIELD_LIMITS, type MedicationRecord } from "@/types/medication";

export interface MedicationContext {
  babyId: string;
  userId: string;
  birthDate?: string;
  source?: string | null;
  sourceAgent?: string | null;
  accessToken?: string;
  fetchApi?: BridgeFetch;
}

interface MedicationInput {
  medicineName?: unknown;
  doseAmount?: unknown;
  doseUnit?: unknown;
  administeredAt?: unknown;
  notes?: unknown;
  clientId?: unknown;
  baseVersion?: unknown;
  acknowledgeActualAdministration?: unknown;
  weightKg?: unknown;
}

interface MedicationListInput {
  date?: unknown;
  from?: unknown;
  to?: unknown;
  limit?: unknown;
}

type MedicationSafety = ReturnType<typeof evaluateMedicationSafety>;
type MedicationWriteResult = MedicationRecord & { safety?: MedicationSafety };
type UpstreamMedicationRecord = Omit<MedicationWriteResult, "recordedById"> & { recordedByUserId: string };

function medicationTime(value: unknown, field: string): string {
  try {
    return isoTimestamp(typeof value === "string" ? value.trim() : value);
  } catch (error) {
    if (error instanceof BridgeError) throw new ValidationError(`${field} 必须为包含时区的有效时间`);
    throw error;
  }
}

function requiredText(value: unknown, label: string, maximum: number): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || Array.from(text).length > maximum) {
    throw new ValidationError(`${label}必填，且不能超过 ${maximum} 个字符`);
  }
  return text;
}

function parseMedication(input: MedicationInput, ctx: MedicationContext) {
  const medicineName = requiredText(input.medicineName, "药品名称", MEDICATION_FIELD_LIMITS.medicineName);
  const doseUnit = requiredText(input.doseUnit, "剂量单位", MEDICATION_FIELD_LIMITS.doseUnit);
  const doseAmount = input.doseAmount;
  if (typeof doseAmount !== "number" || !Number.isFinite(doseAmount) || doseAmount <= 0) {
    throw new ValidationError("剂量必须为大于 0 的数字");
  }
  const administeredAt = medicationTime(input.administeredAt, "用药时间");
  const when = new Date(administeredAt);
  if (when.getTime() > Date.now()) {
    throw new ValidationError("用药时间不能晚于当前时间");
  }
  if (ctx.birthDate && getLocalDateStr(when) < ctx.birthDate) {
    throw new ValidationError("用药时间不能早于宝宝出生日期");
  }
  const notes = typeof input.notes === "string" ? input.notes.trim() : input.notes;
  if (notes != null && (typeof notes !== "string" || Array.from(notes).length > MEDICATION_FIELD_LIMITS.notes)) {
    throw new ValidationError(`备注不能超过 ${MEDICATION_FIELD_LIMITS.notes} 个字符`);
  }
  return { medicineName, doseAmount, doseUnit, administeredAt, notes: notes || null };
}

function parseClientId(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (typeof value !== "string" || value.length > MEDICATION_FIELD_LIMITS.clientId || !/^[\x21-\x7e]+$/.test(value)) {
    throw new ValidationError("保存标识格式无效");
  }
  return value;
}

function safetyOptions(input: MedicationInput) {
  const { acknowledgeActualAdministration, weightKg } = input;
  if (acknowledgeActualAdministration !== undefined && typeof acknowledgeActualAdministration !== "boolean") {
    throw new ValidationError("实际服用确认必须为布尔值");
  }
  if (weightKg !== undefined && (typeof weightKg !== "number" || !Number.isFinite(weightKg) || weightKg <= 0)) {
    throw new ValidationError("核对体重必须为大于 0 的数字（kg）");
  }
  return { acknowledgeActualAdministration, weightKg };
}

async function localMedicationWrite<T>(ctx: MedicationContext, write: (tx: Prisma.TransactionClient) => Promise<T>) {
  return prisma.$transaction(async tx => {
    // Prisma's SQLite adapter starts a deferred transaction. Claim the
    // database write lock before the ledger read, without changing any fields.
    const matched = await tx.$executeRaw`
      UPDATE "Baby" SET "nickname" = "nickname"
      WHERE "id" = ${ctx.babyId} AND EXISTS (
        SELECT 1 FROM "FamilyMember" AS member
        WHERE member."familyId" = "Baby"."familyId" AND member."userId" = ${ctx.userId}
      )
    `;
    if (matched !== 1) throw new BridgeError(403, "BABY_ACCESS_DENIED", "无权访问当前宝宝的用药记录");
    return write(tx);
  });
}

async function checkLocalMedicationSafety(
  tx: Prisma.TransactionClient,
  ctx: MedicationContext,
  input: ReturnType<typeof parseMedication>,
  options: ReturnType<typeof safetyOptions>,
  editingId?: string,
) {
  const at = Date.parse(input.administeredAt);
  const history = await tx.medicationRecord.findMany({
    where: {
      babyId: ctx.babyId,
      deletedAt: null,
      ...(editingId ? { id: { not: editingId } } : {}),
      administeredAt: { gte: new Date(at - MEDICATION_WINDOW_MS), lte: new Date(at + MEDICATION_WINDOW_MS) },
    },
    select: { medicineName: true, doseAmount: true, doseUnit: true, administeredAt: true },
  });
  const safety = evaluateMedicationSafety({ ...input, weightKg: options.weightKg }, history);
  if (safety.warnings.length && options.acknowledgeActualAdministration !== true) {
    throw new BridgeError(409, "MEDICATION_SAFETY_CONFIRMATION_REQUIRED", "请核对提示并确认这是已经发生的用药记录", safety);
  }
  return safety;
}

function parseList({ date, from, to, limit }: MedicationListInput) {
  if (date != null) {
    if (typeof date !== "string" || !isValidDateStr(date) || from != null || to != null) {
      throw new ValidationError("date 必须为有效的 YYYY-MM-DD，且不能与 from 或 to 同时使用");
    }
    const range = getLocalDayUtcRange(date);
    from = range.start;
    to = range.end;
  }
  const start = from == null ? undefined : medicationTime(from, "from");
  const end = to == null ? undefined : medicationTime(to, "to");
  if (start && end && start >= end) throw new ValidationError("from 必须早于 to");
  const count = typeof limit === "string" && /^\d+$/.test(limit) ? Number(limit) : limit ?? 50;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 100) {
    throw new ValidationError("limit 必须为 1–100 之间的整数");
  }
  return { start, end, count };
}

function upstream(ctx: MedicationContext) {
  if (!GROWDESK_CONFIG.enabled) return null;
  if (!ctx.accessToken) throw new BridgeError(401, "GROWDESK_AUTH_REQUIRED", "请先登录");
  return { fetchApi: ctx.fetchApi ?? growdeskFetch, accessToken: ctx.accessToken, path: `/api/v1/babies/${pathId(ctx.babyId)}/medication-records` };
}

function fromLocalRecord({
  clientId: _clientId, clientHash: _clientHash, deletedAt: _deletedAt, ...record
}: StoredMedicationRecord): MedicationRecord {
  return {
    ...record,
    administeredAt: record.administeredAt.toISOString(),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    version: String(record.version),
  };
}

function fromUpstreamRecord(record: UpstreamMedicationRecord, babyId: string, id?: string): MedicationWriteResult {
  if (!record || record.babyId !== babyId || typeof record.id !== "string" || (id !== undefined && record.id !== id)) {
    throw new BridgeError(502, "UPSTREAM_SCOPE_MISMATCH", "GrowDesk 返回的用药记录不属于当前宝宝");
  }
  try {
    return {
      id: record.id,
      babyId: record.babyId,
      medicineName: record.medicineName,
      doseAmount: record.doseAmount,
      doseUnit: record.doseUnit,
      administeredAt: isoTimestamp(record.administeredAt),
      notes: record.notes ?? null,
      recordedById: record.recordedByUserId,
      source: record.source,
      sourceAgent: record.sourceAgent ?? null,
      version: wireVersion(record.version),
      createdAt: isoTimestamp(record.createdAt),
      updatedAt: isoTimestamp(record.updatedAt),
      ...(record.safety ? { safety: record.safety } : {}),
    };
  } catch (error) {
    if (error instanceof BridgeError) {
      throw new BridgeError(502, "UPSTREAM_INVALID_RESPONSE", "GrowDesk 返回的用药记录格式无效");
    }
    throw error;
  }
}

/** The caller resolves the user and the explicit baby from an authenticated session. */
export async function listMedicationRecords(ctx: MedicationContext, query: MedicationListInput = {}) {
  const { start, end, count } = parseList(query);
  const remote = upstream(ctx);
  if (remote) {
    const params = new URLSearchParams({ limit: String(count) });
    if (start) params.set("from", start);
    if (end) params.set("to", end);
    const rows = requireData(await remote.fetchApi<UpstreamMedicationRecord[]>(`${remote.path}?${params}`, {
      accessToken: remote.accessToken,
    }));
    if (!Array.isArray(rows)) throw new BridgeError(502, "UPSTREAM_INVALID_RESPONSE", "GrowDesk 返回的用药列表格式无效");
    return rows.map(row => fromUpstreamRecord(row, ctx.babyId));
  }
  const rows = await prisma.medicationRecord.findMany({
    where: {
      babyId: ctx.babyId,
      deletedAt: null,
      administeredAt: { gte: start ? new Date(start) : undefined, lt: end ? new Date(end) : undefined },
    },
    orderBy: [{ administeredAt: "desc" }, { id: "desc" }],
    take: count,
  });
  return rows.map(fromLocalRecord);
}

export async function createMedicationRecord(ctx: MedicationContext, input: MedicationInput): Promise<MedicationWriteResult> {
  const parsed = parseMedication(input, ctx);
  const options = safetyOptions(input);
  const clientId = parseClientId(input.clientId);
  const source = ctx.source ?? "ui_manual";
  const sourceAgent = ctx.sourceAgent ?? null;
  const remote = upstream(ctx);
  if (remote) {
    const row = requireData(await remote.fetchApi<UpstreamMedicationRecord>(remote.path, {
      method: "POST",
      accessToken: remote.accessToken,
      idempotencyKey: clientId ?? (ctx.fetchApi ? undefined : randomUUID()),
      body: { ...parsed, ...options, source, ...(sourceAgent ? { sourceAgent } : {}) },
    }));
    return fromUpstreamRecord(row, ctx.babyId);
  }
  const requestHash = clientId ? createHash("sha256").update(JSON.stringify(parsed)).digest("hex") : null;
  return localMedicationWrite(ctx, async tx => {
    if (clientId) {
      const existing = await tx.medicationRecord.findUnique({ where: { babyId_clientId: { babyId: ctx.babyId, clientId } } });
      if (existing) {
        if (existing.clientHash !== requestHash || existing.recordedById !== ctx.userId) {
          throw new BridgeError(409, "IDEMPOTENCY_KEY_REUSED", "保存标识已用于另一条记录，请重新打开录入表单");
        }
        if (existing.deletedAt) {
          throw new BridgeError(409, "MEDICATION_RECORD_DELETED", "这次保存对应的用药记录已删除");
        }
        return fromLocalRecord(existing);
      }
    }
    const safety = await checkLocalMedicationSafety(tx, ctx, parsed, options);
    const row = await tx.medicationRecord.create({
      data: {
        ...parsed,
        babyId: ctx.babyId,
        recordedById: ctx.userId,
        source,
        sourceAgent,
        clientId,
        clientHash: requestHash,
      },
    });
    return { ...fromLocalRecord(row), safety };
  });
}

function localVersion(value: string) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number > 2147483647) throw new ValidationError("记录版本超出范围");
  return number;
}

async function localWriteError(error: unknown, ctx: MedicationContext, id: string): Promise<never> {
  if ((error as { code?: string }).code !== "P2025") throw error;
  const row = await prisma.medicationRecord.findUnique({
    where: { id, babyId: ctx.babyId, deletedAt: null },
    select: { id: true },
  });
  if (!row) throw new NotFoundError("未找到这条用药记录");
  throw new BridgeError(409, "CONCURRENCY_CONFLICT", "用药记录已变更，请刷新后重试");
}

export async function updateMedicationRecord(ctx: MedicationContext, id: string, input: MedicationInput): Promise<MedicationWriteResult> {
  const parsed = parseMedication(input, ctx);
  const options = safetyOptions(input);
  const version = wireVersion(input.baseVersion);
  const remote = upstream(ctx);
  if (remote) {
    const row = requireData(await remote.fetchApi<UpstreamMedicationRecord>(`${remote.path}/${pathId(id)}`, {
      method: "PATCH",
      accessToken: remote.accessToken,
      body: { ...parsed, ...options, baseVersion: version },
    }));
    return fromUpstreamRecord(row, ctx.babyId, id);
  }
  const baseVersion = localVersion(version);
  return localMedicationWrite(ctx, async tx => {
    const where = { id, babyId: ctx.babyId, deletedAt: null };
    const current = await tx.medicationRecord.findUnique({ where, select: { version: true } });
    if (!current) throw new NotFoundError("未找到这条用药记录");
    if (current.version !== baseVersion) {
      throw new BridgeError(409, "CONCURRENCY_CONFLICT", "用药记录已变更，请刷新后重试");
    }
    const safety = await checkLocalMedicationSafety(tx, ctx, parsed, options, id);
    const row = await tx.medicationRecord.update({
      where,
      data: { ...parsed, version: { increment: 1 } },
    });
    return { ...fromLocalRecord(row), safety };
  });
}

export async function deleteMedicationRecord(ctx: MedicationContext, id: string, baseVersion: unknown) {
  const version = wireVersion(baseVersion);
  const remote = upstream(ctx);
  if (remote) {
    const params = new URLSearchParams({ baseVersion: version });
    const result = await remote.fetchApi(`${remote.path}/${pathId(id)}?${params}`, {
      method: "DELETE",
      accessToken: remote.accessToken,
    });
    if (!result.ok) requireData(result);
    return;
  }
  try {
    await prisma.medicationRecord.update({
      where: { id, babyId: ctx.babyId, deletedAt: null, version: localVersion(version) },
      data: { deletedAt: new Date(), version: { increment: 1 } },
    });
  } catch (error) {
    await localWriteError(error, ctx, id);
  }
}
