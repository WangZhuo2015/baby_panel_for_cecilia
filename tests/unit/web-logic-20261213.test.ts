import test from "node:test";
import assert from "node:assert/strict";
import { addDays, getLocalDateStr } from "../../lib/date";
import { recordCardFields, recordCardTimestamp, feedingCardAmounts, completedVaccineCard } from "../../lib/ai-card-input";
import { toolTimestamp, toolSleepInterval, supplementFields } from "../../lib/records/tool-input";
import { sleepMinutesInDay } from "../../lib/growdesk/record-list";
import { idempotencyKey, latestRecordOnDate } from "../../lib/growdesk/record-route-helpers";
import { toGrowDeskGrowthCreatePayload, toGrowDeskGrowthUpdatePayload } from "../../lib/growdesk/growth-compat";
import { recordScopeKey, feedingNoteFields, clearNursingTimer } from "../../lib/record-scope";
import { invalidateCache } from "../../lib/fetch-cache";
import { createRecordsSlice } from "../../stores/slices/records";
import { saveCloudRecord } from "../../lib/agent/tools/cloud-write";
import { makeNutritionTools } from "../../lib/agent/tools/nutrition";
import { appendRecipe, createRecipe, listRecipes } from "../../lib/growdesk/food-plan-history";
import { makeRecordFeedingTool } from "../../lib/agent/tools/feeding";
import { makeRecordFoodPlanTool } from "../../lib/agent/tools/food";

const now = new Date("2024-02-29T16:10:12.000Z");
const babyId = "test_baby_web";
const familyId = "test_family_web";
const ctx = { userId: "test_web", baby: { id: babyId, familyId, birthDate: "2024-01-01" }, accessToken: "test_token" };
const identity = { user: { id: ctx.userId }, baby: ctx.baby, family: { id: familyId }, selectedBabyId: babyId };

test("上海午夜按时长跨闰月倒推，明确入睡日后跨年，非法时间和空输入不能落库", () => {
  assert.equal(toolTimestamp("00:10", now), "2024-02-29T16:10:00.000Z");
  assert.equal(toolTimestamp(undefined, now), now.toISOString());
  for (const value of ["", "24:00", "2024-02-30T12:00:00Z"]) assert.throws(() => toolTimestamp(value, now));
  assert.deepEqual(toolSleepInterval({ durationMinutes: 30 }, now), {
    startIso: "2024-02-29T15:40:12.000Z", endIso: now.toISOString(),
  });
  assert.deepEqual(toolSleepInterval({ date: "2023-12-31", startTime: "23:00", endTime: "08:10" }), {
    startIso: "2023-12-31T15:00:00.000Z", endIso: "2024-01-01T00:10:00.000Z",
  });
  for (const row of [{ notes: "test_only" }, { startTime: "11:00" }, { duration: -5 },
    { date: "2024-02-30", start: "10:00", end: "11:00" }]) assert.throws(() => toolSleepInterval(row, now));
});

test("每日睡眠只计当天相交时间，重叠和未结束不重复入账", () => {
  const bounds = { start: new Date("2024-02-29T16:00Z"), end: new Date("2024-03-01T16:00Z") };
  assert.equal(sleepMinutesInDay([
    { startedAt: "2024-02-29T15:00Z", endedAt: "2024-02-29T17:30Z" },
    { startedAt: "2024-02-29T17:00Z", endedAt: "2024-02-29T18:00Z" },
    { startedAt: "2024-03-01T15:45Z", endedAt: "2024-03-01T16:45Z" },
    { startedAt: "2024-03-01T10:00Z" },
  ], bounds), 135);
});

test("补剂仅在省略时默认，拒绝零、负数、非数字和非法日历", () => {
  assert.deepEqual(supplementFields({}, now), { dose: 1, date: "2024-03-01", time: "00:10" });
  for (const dose of [0, -1, null, false, "", NaN, Infinity, "2mg", 101]) assert.throws(() => supplementFields({ dose }));
  for (const input of [{ date: "2024-04-31" }, { time: "12:60" }, { unitName: " " }]) assert.throws(() => supplementFields(input));
});

test("按本地日删除遍历第二页，保留大版本号，并区分睡眠和辅食日期", async () => {
  const row = { babyId, id: "test_late", version: "9007199254740993" };
  const pages = (rows: unknown[]) => (async (url: string) => {
    const next = url.includes("cursor=test_next");
    return { ok: true, status: 200, data: rows.slice(next ? 1 : 0, next ? undefined : 1),
      page: { nextCursor: next ? null : "test_next" } };
  }) as Parameters<typeof latestRecordOnDate>[0];
  const result = await latestRecordOnDate(pages([
    { ...row, id: "test_wrong_day", occurredAt: "2024-03-01T16:00:00Z" },
    { ...row, occurredAt: now.toISOString() },
    { ...row, id: "test_early", occurredAt: "2024-02-29T16:00:00Z" },
  ]), ctx.accessToken, babyId, "feeding", "2024-03-01");
  assert.equal(result?.id, row.id);
  assert.equal(result?.version, row.version);
  for (const [kind, fields] of [["sleep", { startedAt: now.toISOString() }],
    ["food", { recordDate: "2024-03-01", createdAt: now.toISOString() }]] as const) {
    assert.equal((await latestRecordOnDate(pages([{ ...row, ...fields }]), ctx.accessToken, babyId, kind, "2024-03-01"))?.id, row.id);
  }
});

test("AI 卡片时间与确认一致，亲喂不能将总时长擅自分到某侧", () => {
  assert.equal(recordCardTimestamp(recordCardFields({ time: "0:05" }, now)), "2024-02-29T16:05:00.000Z");
  assert.equal(recordCardTimestamp(recordCardFields({ occurredAt: now.toISOString() })), now.toISOString());
  for (const input of [{ date: "2024-02-29" }, { date: "2024-02-30", time: "09:00" }, { timestamp: "25:00" }]) {
    assert.equal(recordCardTimestamp(recordCardFields(input, now)), null);
  }
  assert.equal(feedingCardAmounts({ type: "breast", durationMinutes: 20 }), null);
  assert.deepEqual(feedingCardAmounts({ type: "breast", rightMinutes: 20 }), { leftMinutes: 0, rightMinutes: 20, amountMl: undefined });
  assert.equal(feedingCardAmounts({ type: "mixed", amountMl: 90, rightMinutes: -1 }), null);
  assert.equal(feedingCardAmounts({ type: "formula", amountMl: 120, rightMinutes: 10 })?.rightMinutes, undefined);
  assert.equal(completedVaccineCard({ name: "test_vaccine", scheduledDate: "2025-01-02", recordStatus: "planned" }), null);
  const body = { clientId: "test_same_card" };
  assert.equal(idempotencyKey(body, new Request("http://localhost")), idempotencyKey(body, new Request("http://localhost")));
});

test("测量缺省不改，清空传 null，未来日和畸形数值不能清空旧值", () => {
  const version = { baseVersion: "1" };
  const patch = toGrowDeskGrowthUpdatePayload({ ...version, weightKg: null, heightCm: 60 });
  assert.equal(patch.weightKg, null);
  assert.equal(patch.heightCm, "60.0");
  assert.ok(!("headCircumferenceCm" in patch));
  for (const weightKg of ["", false, NaN, "5kg", -2, 51]) assert.throws(() => toGrowDeskGrowthUpdatePayload({ ...version, weightKg }));
  assert.throws(() => toGrowDeskGrowthCreatePayload({ weightKg: 5, date: addDays(getLocalDateStr(), 1) }));
});

test("宝宝与家庭计时互相隔离，否定备注不能当做补充标记", t => {
  const key = recordScopeKey(identity);
  assert.ok(key);
  assert.notEqual(key, recordScopeKey({ ...identity, user: { id: "test_other" } }));
  assert.equal(recordScopeKey({ ...identity, family: { id: "test_family_other" } }), "");
  assert.equal(recordScopeKey({ ...identity, selectedBabyId: "test_baby_other" }), "");
  const removed: string[] = [];
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { removeItem: (id: string) => removed.push(id) } });
  t.after(() => { Reflect.deleteProperty(globalThis, "localStorage"); });
  clearNursingTimer(key, "formula");
  clearNursingTimer(key, "breast");
  assert.deepEqual(removed, ["baby_active_nursing_timer:" + key]);
  assert.deepEqual(feedingNoteFields("未补充维生素D"), { notes: "未补充维生素D", tookVitaminD: false });
  assert.deepEqual(feedingNoteFields("test_note (已补充维生素D)"), { notes: "test_note", tookVitaminD: true });
});

test("旧日期和同日刷新晚到都不能覆盖，新回执与轮询按 ID 合并，拒绝其他家庭默认宝宝", async t => {
  invalidateCache();
  t.after(() => invalidateCache());
  const pending: Array<(value: Response) => void> = [];
  t.mock.method(globalThis, "fetch", () => new Promise<Response>(resolve => pending.push(resolve)));
  const state: any = {};
  Object.assign(state, createRecordsSlice((p: any) => Object.assign(state, typeof p === "function" ? p(state) : p), () => state),
    identity, { fetchDailySummary: async () => {}, fetchTimeline: async () => {} });
  const stale = state.fetchFeedingRecords("2024-02-29");
  const older = state.fetchFeedingRecords("2024-03-01");
  const current = state.fetchFeedingRecords("2024-03-01", true);
  const saved = { id: "test_old", babyId, timestamp: "2024-02-29T16:02:00Z" };
  pending[2](Response.json([{ ...saved, id: "test_new", timestamp: now.toISOString() }, saved]));
  await current;
  pending[1](Response.json([]));
  pending[0](Response.json([]));
  await Promise.all([stale, older]);
  const submit = state.addFeedingRecord(saved);
  pending[3](Response.json(saved));
  await submit;
  assert.deepEqual(state.feedingRecords.map((r: any) => r.id), ["test_new", "test_old"]);
  Object.assign(state, { baby: null, selectedBabyId: null });
  await state.fetchBaby(true);
  assert.equal(pending.length, 4, "未选宝宝时不得向默认宝宝接口发请求");
  assert.equal(state.baby, null);
  state.selectedBabyId = babyId;
  const load = state.fetchBaby(true);
  assert.equal(pending.length, 5);
  pending[4](Response.json({ id: babyId, familyId: "test_family_other" }));
  await load;
  assert.equal(state.baby, null);
});

test("云端写入无令牌、无回执、错宝宝、冲突或断网均不成功", async t => {
  await assert.rejects(saveCloudRecord({ baby: ctx.baby }, "records/feeding", {}));
  const responses = [Response.json({ data: {} }), Response.json({ data: { id: "test_wrong", babyId: "test_baby_other" } }),
    Response.json({ error: { message: "test_conflict" } }, { status: 409 })];
  t.mock.method(globalThis, "fetch", async () => {
    const res = responses.shift();
    if (!res) throw new TypeError("test_network");
    return res;
  });
  for (let i = 0; i < 4; i++) await assert.rejects(saveCloudRecord(ctx, "records/feeding", {}));
});

test("AI 补剂按上海时刻和剂量写入，食谱保留计划版本，营养分析读取下一页", async t => {
  const previous = process.env.GROWDESK_ENABLED;
  process.env.GROWDESK_ENABLED = "true";
  t.after(() => {
    if (previous === undefined) delete process.env.GROWDESK_ENABLED;
    else process.env.GROWDESK_ENABLED = previous;
  });
  const writes: any[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL | string, init: RequestInit) => {
    const { pathname, searchParams } = new URL(url);
    if (init.method !== "GET") {
      writes.push(JSON.parse(String(init.body)));
      return Response.json({ data: { id: "test_receipt", babyId } });
    }
    if (pathname.endsWith("/food-plan")) return Response.json({ data: { id: "test_plan", version: "8", babyId,
      planData: { test_flag: true }, createdAt: now.toISOString(), updatedAt: now.toISOString() } });
    const feed = pathname.endsWith("/records/feeding");
    const next = searchParams.has("cursor");
    const data = feed ? [{ id: next ? "test_next" : "test_first", version: "1", babyId, familyId, feedingType: "formula",
      amountMl: "90", occurredAt: next ? now.toISOString() : "2024-02-29T15:00:00Z" }] : [];
    return Response.json({ data, page: { nextCursor: feed && !next ? "test_next" : null } });
  });
  const tools = makeNutritionTools(ctx as any);
  const execute = (name: string, data: object) => tools.find(tool => tool.name === name)!.execute("test_call", data);
  const receipt = await execute("record_supplement", { name: "test_dose", date: "2024-03-01", time: "00:10", dose: 0.5, unitName: "滴" });
  assert.equal((receipt.details as any).id, "test_receipt");
  assert.equal(writes[0].amount, "0.5 滴");
  assert.equal(writes[0].supplementName, "test_dose");
  assert.equal(writes[0].occurredAt, "2024-02-29T16:10:00.000Z");
  await makeRecordFoodPlanTool(ctx as any).execute("test_plan", { name: "test_food", steps: ["test_step"], ingredients: ["test_item"] });
  assert.equal(writes[1].baseVersion, "8");
  assert.equal(writes[1].planData.test_flag, true);
  assert.equal(writes[1].planData.webRecipes[0].name, "test_food");
  const analysis = await execute("get_nutrition_analysis", { date: "2024-03-01" });
  assert.equal(JSON.parse((analysis.content[0] as any).text).formulaMl, 90);
});

test("旧 MCP 计划与 Web、AI 的新食谱同日可见，重复追加不复制旧计划", () => {
  const old = { ...createRecipe({ name: "test_mcp", date: "2024-03-01" }, babyId), createdAt: now.toISOString() };
  const plan = { id: "test_plan", version: "1", babyId, createdAt: now.toISOString(), planData: { plans: [old] } };
  const recent = createRecipe({ name: "test_web", date: old.date }, babyId);
  const planData = appendRecipe(plan, recent);
  const result = listRecipes({ ...plan, planData }, new URLSearchParams({ date: old.date }));
  assert.deepEqual(result.map(r => r.id), [recent.id, old.id]);
  assert.deepEqual(planData.plans, [old]);
});

test("AI 不能把总时长当作左侧分钟再加上右侧", async () => {
  const tool = makeRecordFeedingTool(ctx as any);
  for (const rightMinutes of [undefined, 8]) {
    await assert.rejects(tool.execute("test_call", { type: "breast", durationMinutes: 12, rightMinutes }), /核对各侧/);
  }
});
