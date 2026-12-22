import { GROWDESK_CONFIG } from "@/lib/config";
import { BridgeError, isoTimestamp, pathId } from "@/lib/growdesk/bridge-protocol";
import { growdeskFetch } from "@/lib/growdesk/client";
import { fetchCompleteList } from "@/lib/growdesk/paged-list";
import { evaluateMedicationSafety, MEDICATION_WINDOW_MS, type MedicationDose } from "@/lib/medication-safety";
import { prisma } from "@/lib/prisma";
import type { MedicationContext } from "./medication";
import { MEDICATION_FIELD_LIMITS as limits } from "@/types/medication";

export async function checkMedicationSafety(ctx: MedicationContext, input: Record<string, unknown>) {
  const { doseAmount, weightKg } = input;
  const medicineName = typeof input.medicineName === "string" ? input.medicineName.trim() : "";
  const doseUnit = typeof input.doseUnit === "string" ? input.doseUnit.trim() : "";
  if (!medicineName || [...medicineName].length > limits.medicineName || !doseUnit || [...doseUnit].length > limits.doseUnit ||
    typeof doseAmount !== "number" || !Number.isFinite(doseAmount) || doseAmount <= 0 ||
    (weightKg !== undefined && (typeof weightKg !== "number" || !Number.isFinite(weightKg) || weightKg <= 0))) {
    throw new BridgeError(400, "INVALID_MEDICATION", "请核对药品名称、正数用量、单位及已核实的体重。");
  }
  const id = input.id === undefined ? undefined : pathId(input.id);
  const administeredAt = isoTimestamp(input.administeredAt);
  const at = Date.parse(administeredAt);
  const from = new Date(at - MEDICATION_WINDOW_MS);
  const to = new Date(at + MEDICATION_WINDOW_MS);
  let history: MedicationDose[];
  if (GROWDESK_CONFIG.enabled) {
    if (!ctx.accessToken) throw new BridgeError(401, "UNAUTHORIZED", "请先登录");
    const query = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
    const rows = await fetchCompleteList<MedicationDose & { id: string; babyId: string }>(
      ctx.fetchApi ?? growdeskFetch, ctx.accessToken, `/api/v1/babies/${pathId(ctx.babyId)}/medication-records?${query}`,
    );
    if (rows.some(r => r.babyId !== ctx.babyId || typeof r.medicineName !== "string" || typeof r.doseUnit !== "string" || !Number.isFinite(r.doseAmount) || !Number.isFinite(Date.parse(String(r.administeredAt))))) {
      throw new BridgeError(502, "INVALID_MEDICATION_HISTORY", "无法核实完整用药历史，请刷新后再试。");
    }
    history = rows.filter(r => r.id !== id);
  } else {
    history = await prisma.medicationRecord.findMany({
      where: { babyId: ctx.babyId, deletedAt: null, administeredAt: { gte: from, lt: to }, ...(id && { id: { not: id } }) },
      select: { medicineName: true, doseUnit: true, doseAmount: true, administeredAt: true },
    });
  }
  return evaluateMedicationSafety({ medicineName, doseAmount, doseUnit, administeredAt, weightKg }, history);
}
