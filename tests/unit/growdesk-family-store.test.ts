import { test } from "node:test";
import assert from "node:assert/strict";
import { createAuthSlice, type AuthSlice } from "../../stores/slices/auth";
import { createRecordsSlice, type RecordsSlice } from "../../stores/slices/records";
import { invalidateCache } from "../../stores/slices/helpers";

function fixture() {
  invalidateCache();
  const prefix = `test_${crypto.randomUUID()}`;
  const user = { id: prefix, username: prefix, displayName: prefix };
  const first = { id: prefix + "_family_a", name: prefix + "_family_a" };
  const empty = { id: prefix + "_family_b", name: prefix + "_family_b" };
  const baby = { id: prefix + "_baby", nickname: prefix + "_baby", familyId: first.id, birthDate: "2026-01-02", gender: "female" };
  const identity = { user, family: first, families: [first, empty], babies: [baby], baby };
  const state = {} as AuthSlice & RecordsSlice;
  const set = (update: Partial<typeof state>) => Object.assign(state, update);
  Object.assign(state, createAuthSlice(set, () => state), createRecordsSlice(set, () => state));
  return { state, user, first, empty, baby, identity };
}

test("an account with no families can create, rename, and invite into the selected family", async (t) => {
  const { state, user, empty } = fixture();
  const writes: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/auth/me") return Response.json({ user, families: [] });
    const body = JSON.parse(String(init.body));
    writes.push([url, init.method, body]);
    if (url === "/api/family/invite") return Response.json({ familyId: empty.id, inviteCode: "123456", expiresAt: "2026-12-31" });
    return Response.json({ family: { ...empty, name: body.name } });
  });
  await state.fetchUser();
  assert.equal(state.familyManagementSupported, true);
  assert.equal(state.families.length, 0);
  await state.createFamily("  " + empty.name + "  ");
  assert.equal(state.family?.id, empty.id);
  assert.equal(state.baby, null);
  await state.renameFamily("test_updated");
  assert.equal(state.family?.name, "test_updated");
  assert.equal(state.families[0]?.name, "test_updated");
  await state.createFamilyInvite(7);
  assert.deepEqual(writes, [
    ["/api/family", "POST", { name: empty.name }],
    ["/api/family", "PATCH", { name: "test_updated", familyId: empty.id }],
    ["/api/family/invite", "POST", { familyId: empty.id, expiresInDays: 7 }],
  ]);
});

test("switch to an empty family survives refresh and discards a late member list and old records", async (t) => {
  const { state, identity, empty, first, baby } = fixture();
  const values = new Map<string, string>();
  for (const [key, value] of Object.entries({
    window: {},
    localStorage: { getItem: (k: string) => values.get(k), setItem: (k: string, v: string) => values.set(k, v), removeItem: (k: string) => values.delete(k) },
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); });
  }
  const late = Promise.withResolvers<Response>();
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    if (url === "/api/auth/me") return Response.json(identity);
    return late.promise;
  });
  await state.fetchUser();
  assert.equal(state.selectedBabyId, baby.id);
  state.timeline = [{} as never];
  const pending = state.fetchFamilyMembers();
  await state.selectFamily(empty.id);
  late.resolve(Response.json({ family: first, members: [{ userId: identity.user.id }] }));
  await pending;
  const reloaded = fixture().state;
  await reloaded.fetchUser(true);
  assert.equal(reloaded.family?.id, empty.id);
  assert.equal(reloaded.baby, null);
  await state.fetchBaby(true);
  assert.equal(state.family?.id, empty.id);
  assert.equal(state.selectedBabyId, null);
  assert.equal(state.baby, null);
  assert.deepEqual(state.timeline, []);
  assert.deepEqual(state.familyMembers, []);
  assert.deepEqual(requests, ["/api/auth/me", "/api/family/members?familyId=" + first.id, "/api/auth/me", "/api/auth/me"]);
  await state.selectFamily(first.id);
  assert.equal(state.selectedBabyId, baby.id);
});

test("a rejected leave retains the selected family, a confirmed leave drops its babies and falls back", async (t) => {
  const { state, user, identity, first, empty } = fixture();
  let rejected = true;
  const writes: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/auth/me") return Response.json(identity);
    writes.push([url, init.method, JSON.parse(String(init.body))]);
    return rejected ? Response.json({ error: "test_denied" }, { status: 409 }) : Response.json({ success: true });
  });
  await state.fetchUser();
  await assert.rejects(state.leaveFamily(), /test_denied/);
  assert.equal(state.family?.id, first.id);
  rejected = false;
  await state.leaveFamily();
  assert.equal(state.family?.id, empty.id);
  assert.equal(state.baby, null);
  assert.deepEqual(state.babies, []);
  await state.leaveFamily();
  assert.equal(state.family, null);
  assert.equal(state.families.length, 0);
  assert.deepEqual(writes, [first, first, empty].map(family => ["/api/family/members", "DELETE", { familyId: family.id, userId: user.id }]));
});

test("role changes and removals scope writes to the selected family and refresh members", async (t) => {
  const { state, identity, first } = fixture();
  const writes: unknown[] = [];
  const userId = "test_target";
  let members = [{ userId, role: "member" }];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/auth/me") return Response.json(identity);
    if (url === "/api/family/members?familyId=" + first.id) return Response.json({ family: first, members });
    writes.push([url, init.method, JSON.parse(String(init.body))]);
    members = init.method === "DELETE" ? [] : [{ userId, role: "admin" }];
    return Response.json({ success: true });
  });
  await state.fetchUser();
  await state.updateFamilyMember(userId, "admin");
  assert.equal(state.familyMembers[0].role, "admin");
  await state.removeFamilyMember(userId);
  assert.deepEqual(state.familyMembers, []);
  assert.deepEqual(writes, [
    ["/api/family/members", "PATCH", { familyId: first.id, userId, role: "admin" }],
    ["/api/family/members", "DELETE", { familyId: first.id, userId }],
  ]);
});

test("saving the first baby in a different family retires the old family scope", async (t) => {
  const { state, identity, empty, first, baby } = fixture();
  const newBaby = { ...baby, id: baby.id + "_new", familyId: empty.id };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url === "/api/auth/me") return Response.json({ ...identity, baby: null, babies: [] });
    return Response.json(newBaby);
  });
  await state.fetchUser();
  assert.equal(state.family?.id, first.id);
  state.familyMembers = [{} as never];
  await state.saveBaby(newBaby);
  assert.equal(state.selectedBabyId, newBaby.id);
  assert.equal(state.family?.id, empty.id);
  assert.equal(state.family?.babies?.[0]?.id, newBaby.id);
  assert.deepEqual(state.familyMembers, []);
});

test("legacy single family identity does not expose management controls", async (t) => {
  const { state, user, first } = fixture();
  t.mock.method(globalThis, "fetch", async () => Response.json({ user, family: first }));
  await state.fetchUser();
  assert.equal(state.familyManagementSupported, false);
  assert.equal(state.family?.id, first.id);
});
