import assert from "node:assert/strict";
import test, { after } from "node:test";
import { prisma } from "../../lib/prisma";
import type { MedicationRecord } from "../../types/medication";
import { createTestTenant, destroyTestTenant } from "../helpers/tenant";
import { getTestServerUrl } from "../helpers/test-server-url";

const endpoint = `${getTestServerUrl()}/api/records/medication`;
after(() => prisma.$disconnect());

test("API: medication records are scoped, idempotent, versioned and queryable by administration time", async t => {
  const caregiver = await createTestTenant(prisma, "medication");
  t.after(() => destroyTestTenant(prisma, caregiver.username));
  const outsider = await createTestTenant(prisma, "medication_outsider");
  t.after(() => destroyTestTenant(prisma, outsider.username));

  const send = (
    method: string,
    params: Record<string, string> = {},
    body?: Record<string, unknown>,
    headers: HeadersInit = caregiver.headers,
  ) => fetch(`${endpoint}?${new URLSearchParams(params)}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const babyScope = { babyId: caregiver.babyId };
  const input = {
    ...babyScope,
    medicineName: " test_液体药品 ",
    doseAmount: 0.25,
    doseUnit: "mL",
    administeredAt: "2025-07-15T00:00:00+08:00",
    notes: "test_记录备注",
    clientId: "test_medication_operation",
  };

  assert.equal((await send("GET", babyScope, undefined, {})).status, 401);
  assert.equal((await send("GET")).status, 400);
  assert.equal((await send("POST", {}, { ...input, doseAmount: 0 })).status, 400);
  assert.equal((await send("POST", {}, { ...input, administeredAt: "2025-02-30T08:00:00+08:00" })).status, 400);

  const retries = await Promise.all([
    send("POST", {}, { ...input, userId: outsider.userId, recordedById: outsider.userId }),
    send("POST", {}, input),
  ]);
  for (const response of retries) assert.equal(response.status, 201, response.status === 201 ? undefined : await response.text());
  const [created, replayed] = await Promise.all(retries.map(response => response.json() as Promise<MedicationRecord>));
  assert.equal(replayed.id, created.id);
  assert.equal(created.recordedById, caregiver.userId);
  assert.equal(created.medicineName, input.medicineName.trim());
  assert.equal(created.doseAmount, input.doseAmount);
  assert.equal(created.administeredAt, "2025-07-14T16:00:00.000Z");
  assert.equal(created.version, "1");
  assert.equal((await send("POST", {}, { ...input, doseAmount: 0.5 })).status, 409);

  const outsideDay = await send("POST", {}, {
    ...input,
    clientId: "test_medication_next_day",
    administeredAt: "2025-07-16T00:00:00+08:00",
  });
  assert.equal(outsideDay.status, 201);
  const outsideDayRecord = await outsideDay.json() as MedicationRecord;

  const onDay = await send("GET", { ...babyScope, date: "2025-07-15" });
  assert.equal(onDay.status, 200);
  assert.deepEqual((await onDay.json() as MedicationRecord[]).map(row => row.id), [created.id]);
  const timelineUrl = `${getTestServerUrl()}/api/records/timeline?${new URLSearchParams({ ...babyScope, date: "2025-07-15" })}`;
  const timeline = await fetch(timelineUrl, { headers: caregiver.headers });
  assert.equal(timeline.status, 200);
  assert.deepEqual((await timeline.json() as { id: string; type: string }[]).filter(row => row.type === "medication").map(row => row.id), [created.id]);
  const inWindow = await send("GET", { ...babyScope, from: input.administeredAt, to: outsideDayRecord.administeredAt });
  assert.equal(inWindow.status, 200);
  assert.deepEqual((await inWindow.json() as MedicationRecord[]).map(row => row.id), [created.id]);
  const listed = await send("GET", babyScope);
  assert.equal(listed.status, 200);
  assert.deepEqual((await listed.json() as MedicationRecord[]).map(row => row.id), [outsideDayRecord.id, created.id]);

  assert.equal((await send("GET", babyScope, undefined, outsider.headers)).status, 403);
  assert.equal((await send("POST", {}, input, outsider.headers)).status, 403);
  const originalVersion = { id: created.id, baseVersion: created.version };
  const otherScope = { babyId: outsider.babyId };
  assert.equal((await send("PUT", {}, { ...input, ...otherScope, ...originalVersion }, outsider.headers)).status, 404);
  assert.equal((await send("DELETE", { ...otherScope, ...originalVersion }, undefined, outsider.headers)).status, 404);

  const edit = { ...input, ...originalVersion, notes: "", doseAmount: 0.75 };
  const updated = await send("PUT", {}, edit);
  assert.equal(updated.status, 200);
  const edited = await updated.json() as MedicationRecord;
  assert.equal(edited.notes, null);
  assert.equal(edited.doseAmount, 0.75);
  assert.equal(edited.version, "2");
  assert.equal((await send("PUT", {}, edit)).status, 409);
  assert.equal((await send("DELETE", { ...babyScope, ...originalVersion })).status, 409);
  assert.equal((await send("DELETE", { ...babyScope, id: created.id, baseVersion: edited.version })).status, 200);
  const delayedRetry = await send("POST", {}, input);
  assert.equal(delayedRetry.status, 409);
  assert.equal((await delayedRetry.json()).code, "MEDICATION_RECORD_DELETED");
  assert.equal((await send("PUT", {}, { ...edit, baseVersion: "3" })).status, 404);
  const afterDelete = await send("GET", babyScope);
  assert.equal(afterDelete.status, 200);
  assert.deepEqual((await afterDelete.json() as MedicationRecord[]).map(row => row.id), [outsideDayRecord.id]);
  const timelineAfterDelete = await fetch(timelineUrl, { headers: caregiver.headers });
  assert.equal(timelineAfterDelete.status, 200);
  assert.deepEqual(await timelineAfterDelete.json(), []);
});

test("API: medication safety check serializes concurrent writes and requires acknowledgement only for new risks", async t => {
  const tenant = await createTestTenant(prisma, "medication_safety");
  t.after(() => destroyTestTenant(prisma, tenant.username));
  const send = (method: string, body: Record<string, unknown>) => fetch(endpoint, {
    method, headers: tenant.headers, body: JSON.stringify(body),
  });
  const input = {
    babyId: tenant.babyId,
    medicineName: "美林 布洛芬混悬液 20 mg/mL",
    doseAmount: 1,
    doseUnit: "mL",
    administeredAt: "2025-07-16T08:00:00+08:00",
    weightKg: 12,
  };
  assert.equal((await send("POST", { ...input, weightKg: 0 })).status, 400);
  const attempts = await Promise.all([
    send("POST", { ...input, clientId: "test_medication_parallel_a" }),
    send("POST", { ...input, clientId: "test_medication_parallel_b" }),
  ]);
  assert.deepEqual(attempts.map(response => response.status).sort(), [201, 409]);
  const successful = attempts.find(response => response.status === 201)!;
  const first = await successful.json() as MedicationRecord;
  const warning = await attempts.find(response => response.status === 409)!.json();
  assert.equal(warning.code, "MEDICATION_SAFETY_CONFIRMATION_REQUIRED");
  assert.ok(warning.details.warnings.some((message: string) => message.includes("相隔不足")));
  assert.equal(await prisma.medicationRecord.count({ where: { babyId: tenant.babyId } }), 1);

  const edit = await send("PUT", { ...input, id: first.id, baseVersion: first.version, notes: "test_更正" });
  assert.equal(edit.status, 200);
  assert.deepEqual((await edit.json()).safety.warnings, []);

  const backfill = { ...input, clientId: "test_medication_backfill", administeredAt: "2025-07-16T03:00:00+08:00" };
  const backfillWarning = await send("POST", backfill);
  assert.equal(backfillWarning.status, 409);
  assert.ok((await backfillWarning.json()).details.warnings.some((message: string) => message.includes("相隔不足")));
  const confirmed = await send("POST", { ...backfill, acknowledgeActualAdministration: true });
  assert.equal(confirmed.status, 201);
  const confirmation = await confirmed.json();
  assert.ok(confirmation.safety.warnings.length > 0);
  assert.equal(confirmation.weightKg, undefined);
  assert.equal(confirmation.acknowledgeActualAdministration, undefined);
  const replay = await send("POST", { ...backfill, weightKg: undefined });
  assert.equal(replay.status, 201);
  assert.equal((await replay.json()).id, confirmation.id);
  assert.equal(await prisma.medicationRecord.count({ where: { babyId: tenant.babyId } }), 2);
});
