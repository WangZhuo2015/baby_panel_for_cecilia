import assert from "node:assert/strict";
import test from "node:test";
import { chatImageList, resolveImageContent } from "../../lib/agent/images";
import { isChatPreview } from "../../lib/chat-images";
import { completedVaccineCard, sleepCardFields, sleepCardInterval } from "../../lib/ai-card-input";
import { toGrowDeskGrowthCreatePayload, toGrowDeskGrowthUpdatePayload } from "../../lib/growdesk/growth-compat";
import { toGrowDeskMedicalCreatePayload, toGrowDeskMedicalUpdatePayload } from "../../lib/growdesk/medical-compat";
import { createAuthSlice } from "../../stores/slices/auth";
import { createGrowthSlice } from "../../stores/slices/growth";
import { invalidateCache } from "../../stores/slices/helpers";

const attachment = "/api/attachments/00000000-0000-4000-8000-000000000001";

test("chat never reads a local upload path or opens an arbitrary history URL", async () => {
  for (const ref of ["/uploads/medical/test.png", "uploads/test.png", "https://test.invalid/file.png", "javascript:void(0)"]) {
    assert.throws(() => chatImageList([ref], true), /图片无效/);
    assert.equal(await resolveImageContent(ref), undefined);
  }
  assert.equal(isChatPreview("javascript:void(0)"), false);
  assert.equal(isChatPreview("//test.invalid/test.png"), false);
  assert.equal(isChatPreview(attachment), true);
  assert.throws(() => chatImageList(attachment, false));
  assert.throws(() => chatImageList([attachment, attachment], true), /逐张/);
  assert.deepEqual(chatImageList(attachment, true), [attachment]);
  assert.equal(await resolveImageContent(attachment), undefined);
});

test("authorized chat attachment content must be an image and come from the canonical route", async () => {
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
  const image = await resolveImageContent(attachment, "test_session", undefined, async (path, options) => {
    assert.equal(path, attachment.replace("/api/", "/api/v1/") + "/content");
    assert.equal(options?.accessToken, "test_session");
    assert.equal(options?.responseType, "stream");
    return { ok: true, status: 200, response: new Response(bytes) };
  });
  assert.equal(image?.mimeType, "image/png");
  assert.equal(image?.data, bytes.toString("base64"));
  for (const status of [200, 403]) {
    assert.equal(await resolveImageContent(attachment, "test_session", undefined, async () => ({
      ok: status === 200, status, response: new Response("test non-image", { status }),
    })), undefined);
  }
});

test("sleep card uses the displayed Shanghai day across midnight and rejects missing times", () => {
  const expected = { date: "2026-11-30", startTime: "23:45", endTime: "00:15" };
  assert.deepEqual(sleepCardFields({ startTime: "23:45", endTime: "0:15" }, "2026-12-01"), expected);
  assert.deepEqual(sleepCardFields({ startTime: "2026-11-30T15:45:00Z", endTime: "2026-11-30T16:15:00Z" }), expected);
  assert.deepEqual(sleepCardInterval(expected), {
    startTime: "2026-11-30T15:45:00.000Z", endTime: "2026-11-30T16:15:00.000Z",
    endDate: "2026-12-01", minutes: 30,
  });
  assert.equal(sleepCardInterval(sleepCardFields({ startTime: "12:15" })), null);
  assert.equal(sleepCardInterval({ ...expected, date: "2026-02-30" }), null);
  assert.equal(sleepCardInterval({ ...expected, endTime: "25:00" }), null);
});

test("a vaccination requires an actual date and keeps unknown doses unknown", () => {
  const card = { name: "test_vaccine", completedDate: "2025-01-01" };
  assert.equal(completedVaccineCard({ name: card.name }), null);
  assert.equal(completedVaccineCard({ ...card, recordStatus: "planned" }), null);
  assert.equal(completedVaccineCard({ ...card, isCompleted: false }), null);
  assert.equal(completedVaccineCard(card)?.doseNumber, null);
  assert.equal(completedVaccineCard({ ...card, doseNumber: 2 })?.doseNumber, 2);
});

test("growth and medical use the Shanghai default and reject impossible dates", t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-31T16:01:00Z") });
  assert.equal(toGrowDeskGrowthCreatePayload({ weightKg: 8 }).measurementDate, "2027-01-01");
  assert.equal(toGrowDeskMedicalCreatePayload({ title: "test_report" }).reportDate, "2027-01-01");
  for (const make of [toGrowDeskGrowthCreatePayload, toGrowDeskMedicalCreatePayload, toGrowDeskGrowthUpdatePayload, toGrowDeskMedicalUpdatePayload]) {
    assert.throws(() => make({ date: "2026-02-29", baseVersion: "1" }), /日期/);
  }
});

function testStore() {
  invalidateCache();
  const state: Record<string, any> = {};
  const set = (update: any) => Object.assign(state, typeof update === "function" ? update(state) : update);
  Object.assign(state, createAuthSlice(set, () => state), createGrowthSlice(set, () => state), {
    user: { id: "test_user" }, baby: { id: "test_baby_a" }, selectedBabyId: "test_baby_a",
    family: { id: "test_family_a", name: "test_family_a" }, authLoading: false,
  });
  return state;
}

test("late identity and family reads cannot undo logout", async t => {
  const state = testStore();
  t.after(() => invalidateCache());
  const pending = Promise.withResolvers<Response>();
  const family = Promise.withResolvers<Response>();
  const old = { user: state.user, family: state.family };
  t.mock.method(globalThis, "fetch", async (url: string) =>
    url === "/api/auth/me" ? pending.promise : url.startsWith("/api/family/") ? family.promise : Response.json({}));
  const reads = [state.fetchUser(), state.fetchFamilyMembers()];
  await state.logout();
  pending.resolve(Response.json(old));
  family.resolve(Response.json({ family: old.family, members: [old.user] }));
  await Promise.all(reads);
  assert.equal(state.user, null);
  assert.equal(state.family, null);
  assert.deepEqual(state.familyMembers, []);
});

test("tips follow the selected baby and late reports cannot populate another baby's view", async t => {
  const state = testStore();
  t.after(() => invalidateCache());
  const tips = Promise.withResolvers<Response>();
  const report = Promise.withResolvers<Response>();
  t.mock.method(globalThis, "fetch", async (url: string, opts?: RequestInit) => {
    if (url === "/api/medical/reports") {
      assert.equal(JSON.parse(String(opts?.body)).babyId, "test_baby_a");
      return report.promise;
    }
    if (url === "/api/ai/tips?babyId=test_baby_a") return tips.promise;
    assert.equal(url, "/api/ai/tips?babyId=test_baby_b");
    return Response.json(["test_b"]);
  });
  await assert.rejects(state.addMedicalReport({ babyId: "test_baby_b" }), /当前宝宝/);
  const old = [state.fetchAiTips(), state.addMedicalReport({ title: "test_report" })];
  state.baby = { id: "test_baby_b" };
  state.selectedBabyId = state.baby.id;
  await state.fetchAiTips();
  tips.resolve(Response.json(["test_a"]));
  report.resolve(Response.json({ id: "test_report", babyId: "test_baby_a" }));
  await Promise.all(old);
  assert.deepEqual(state.aiTips, ["test_b"]);
  assert.deepEqual(state.medicalReports, []);
});

test("bridged chat and voice reject an unrelated Origin before authentication", async t => {
  const previous = process.env.GROWDESK_ENABLED;
  process.env.GROWDESK_ENABLED = "true";
  t.after(() => {
    if (previous === undefined) delete process.env.GROWDESK_ENABLED;
    else process.env.GROWDESK_ENABLED = previous;
  });
  const chat = await import("../../app/api/ai/chat/route");
  const voice = await import("../../app/api/agent/voice/route");
  for (const post of [chat.POST, voice.POST]) {
    const result = await post(new Request("https://test.invalid/", {
      method: "POST", headers: { origin: "https://other.test.invalid" }, body: "{}",
    }));
    assert.equal(result.status, 403);
  }
});

test("growth and medical reject malformed scope and mismatched upstream rows", async t => {
  const previous = process.env.GROWDESK_ENABLED;
  process.env.GROWDESK_ENABLED = "true";
  t.after(() => {
    if (previous === undefined) delete process.env.GROWDESK_ENABLED;
    else process.env.GROWDESK_ENABLED = previous;
  });
  const { GROWDESK_CONFIG } = await import("../../lib/config");
  const growth = await import("../../app/api/growth/route");
  const medical = await import("../../app/api/medical/reports/route");
  const headers = { cookie: GROWDESK_CONFIG.cookieName + "=" + "0".repeat(64), origin: "https://test.invalid" };
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    if (url.pathname === "/api/v1/auth/bff/session") {
      return Response.json({ data: { user: { id: "test_user" }, accessToken: "test_session" } });
    }
    calls.push(url.pathname + url.search);
    return Response.json({ data: [{ babyId: "test_baby_other" }] });
  });
  for (const get of [growth.GET, medical.GET]) {
    const malformed = new Request("https://test.invalid/?babyId=test_baby%2Fother", { headers });
    assert.equal((await get(malformed)).status, 400);
  }
  const malformedDelete = new Request("https://test.invalid/?babyId=test_baby&id=test_record%3Fx&baseVersion=1", { headers, method: "DELETE" });
  assert.equal((await growth.DELETE(malformedDelete)).status, 400);
  assert.deepEqual(calls, []);
  for (const get of [growth.GET, medical.GET]) {
    const request = new Request("https://test.invalid/?babyId=test_baby&limit=5%26cursor%3Dtest", { headers });
    assert.equal((await get(request)).status, 502);
  }
  assert.deepEqual(calls, [
    "/api/v1/babies/test_baby/growth-measurements?limit=5",
    "/api/v1/babies/test_baby/medical/reports?limit=5",
  ]);
});
