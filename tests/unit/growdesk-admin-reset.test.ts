import test from "node:test";
import assert from "node:assert/strict";
import { canResetMemberPassword, isProtectedPasswordOwner, resetValidationError } from "../../lib/growdesk/admin-reset";
import { createIdentityEndpoints } from "../../lib/growdesk/bridge-endpoints";
import { isBridgedMethod } from "../../lib/growdesk/bridge-policy";
import type { BridgeFetch } from "../../lib/growdesk/bridge-protocol";

const admin = { id: "test_membership_a", userId: "550e8400-e29b-41d4-a716-446655440002",
  familyId: "test_family_a", displayName: "test_admin", role: "admin", joinedAt: "" };
const target = { ...admin, id: "test_membership_b", userId: "550e8400-e29b-41d4-a716-446655440003",
  displayName: "test_member", role: "member" };
const route = "/api/auth/password/admin-reset";
const placeholder = "x".repeat(12);

test("only a current family admin can reset another member, including another admin", () => {
  const members = [admin, target];
  assert.ok(canResetMemberPassword(members, admin.familyId, admin.userId, target));
  assert.ok(canResetMemberPassword(members, admin.familyId, admin.userId, { ...target, role: "admin" }));
  assert.ok(!canResetMemberPassword(members, admin.familyId, admin.userId, admin));
  assert.ok(!canResetMemberPassword(members, admin.familyId, target.userId, admin));
  assert.ok(!canResetMemberPassword(members, admin.familyId, undefined, target));
  assert.ok(!canResetMemberPassword(members, "test_family_b", admin.userId, target));
  assert.ok(!canResetMemberPassword(members, admin.familyId, admin.userId, { ...target, familyId: undefined }));
});

test("password reset excludes the protected username exactly", () => {
  assert.ok(isProtectedPasswordOwner("wangzhuo"));
  assert.ok(!isProtectedPasswordOwner("test_wangzhuo"));
  assert.ok(!isProtectedPasswordOwner("WangZhuo"));
});

test("password validation checks both inclusive bounds and exact confirmation", () => {
  for (const n of [7, 8, 100, 101]) {
    const value = "x".repeat(n);
    assert.equal(resetValidationError(value, value) === null, n === 8 || n === 100);
  }
  assert.ok(resetValidationError(placeholder, placeholder + " "));
});

function reset(fetchApi: BridgeFetch, overrides: Record<string, string> = {}, block?: "csrf" | "session") {
  const endpoints = createIdentityEndpoints({
    fetchApi,
    verifyCsrf: () => block === "csrf" ? new Response(null, { status: 403 }) : null,
    resolveSession: async () => block === "session" ? null : {
      accessToken: "test_access", user: { id: admin.userId, username: "test_admin", displayName: "test_admin" },
    },
  });
  return endpoints.adminResetPassword(new Request("https://test.invalid" + route, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ targetUserId: target.userId, newPassword: placeholder, role: "admin", ...overrides }),
  }));
}

test("POST alone is reachable and sends only the intended fields with the session token", async () => {
  assert.ok(isBridgedMethod(route, "POST"));
  assert.ok(!isBridgedMethod(route, "GET"));
  let forwarded = false;
  const response = await reset(async <T>(path: string, options?: Parameters<BridgeFetch>[1]) => {
    const body = options?.body as Record<string, unknown>;
    forwarded = path === "/api/v1/auth/password/admin-reset" && options?.method === "POST" &&
      options.accessToken === "test_access" && Object.keys(body).length === 2 &&
      body.targetUserId === target.userId && body.newPassword === placeholder;
    return { ok: true, status: 200, data: { success: true } as T };
  });
  assert.ok(forwarded);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.ok(JSON.stringify(await response.json()) === '{"success":true}');
});

test("CSRF, session, self-reset and invalid input stop before forwarding", async () => {
  let calls = 0;
  const unexpected = async () => { calls++; throw new Error("unexpected call"); };
  assert.equal((await reset(unexpected, {}, "csrf")).status, 403);
  assert.equal((await reset(unexpected, {}, "session")).status, 401);
  assert.equal((await reset(unexpected, { targetUserId: admin.userId })).status, 400);
  assert.equal((await reset(unexpected, { newPassword: "" })).status, 400);
  assert.equal(calls, 0);
});

test("contract errors are translated without reflecting input, incomplete successes fail closed", async () => {
  for (const [status, code, expected] of [
    [400, "FST_ERR_VALIDATION", "8–100"], [400, "BAD_REQUEST", "修改密码"],
    [401, "SESSION_REVOKED", "重新登录"], [403, "FAMILY_ACCESS_DENIED", "家庭管理员"],
    [404, "RECORD_NOT_FOUND", "未找到"],
  ] as const) {
    const response = await reset(async () => ({ ok: false, status, error: { code, message: placeholder } }));
    assert.equal(response.status, status);
    const text = await response.text();
    assert.ok(text.includes(expected) && !text.includes(placeholder));
  }
  assert.equal((await reset(async () => ({ ok: true, status: 200 }))).status, 502);
});
