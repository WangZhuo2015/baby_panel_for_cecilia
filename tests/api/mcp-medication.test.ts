import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { getJwtSecretBytes } from "@/lib/config";
import { signMcpSessionToken } from "@/lib/mcp-session";
import { createAuthorizationCode, exchangeAuthorizationCode, registerClient } from "@/lib/oauth/service";
import { prisma } from "@/lib/prisma";
import { createTestTenant, destroyTestTenant, type TestTenant } from "../helpers/tenant";
import { getTestServerUrl } from "../helpers/test-server-url";

test("MCP medication discovery, authorization and recording", async (t) => {
  const baseUrl = getTestServerUrl();
  const resource = `${baseUrl}/mcp`;
  const redirectUri = "http://localhost:3000/callback";
  const first = await createTestTenant(prisma, "mcp_medication_first");
  t.after(() => destroyTestTenant(prisma, first.username));
  const second = await createTestTenant(prisma, "mcp_medication_second");
  t.after(() => destroyTestTenant(prisma, second.username));
  const client = await registerClient({
    client_name: "Test MCP Medication",
    redirect_uris: [redirectUri],
    grant_types: ["authorization_code"],
    response_types: ["code"],
    scope: "baby:read baby:write",
  });
  t.after(async () => {
    await prisma.oAuthClient.delete({ where: { clientId: client.client_id } });
  });

  async function issueToken(tenant: TestTenant, scope: string) {
    const codeVerifier = randomBytes(32).toString("base64url");
    const code = await createAuthorizationCode({
      clientId: client.client_id,
      userId: tenant.userId,
      babyId: tenant.babyId,
      redirectUri,
      scope,
      codeChallenge: createHash("sha256").update(codeVerifier).digest("base64url"),
      codeChallengeMethod: "S256",
      resource,
    });
    const result = await exchangeAuthorizationCode({
      clientId: client.client_id,
      code,
      redirectUri,
      codeVerifier,
      resource,
      baseUrl,
    });
    return result.access_token;
  }

  let requestId = 0;
  async function rpc(token: string, method: string, params: object) {
    const response = await fetch(resource, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++requestId, method, params }),
    });
    assert.equal(response.status, 200);
    return response.json();
  }

  function call(token: string, name: string, args: object = {}) {
    return rpc(token, "tools/call", { name, arguments: args });
  }

  function toolData(response: Awaited<ReturnType<typeof call>>) {
    assert.equal(response.error, undefined);
    assert.ok(!response.result.isError, response.result.content[0].text);
    return JSON.parse(response.result.content[0].text);
  }

  const writer = await issueToken(first, "baby:read baby:write");
  const reader = await issueToken(first, "baby:read");
  const otherWriter = await issueToken(second, "baby:read baby:write");
  const listed = await rpc(writer, "tools/list", {});
  const toolNames = listed.result.tools.map((tool: { name: string }) => tool.name);
  for (const name of ["get_medication_catalog", "check_medication_safety", "get_medication_records"]) {
    assert.ok(toolNames.includes(name), `Missing tool ${name}`);
  }
  const recordTool = listed.result.tools.find((tool: { name: string }) => tool.name === "record_medication");
  assert.deepEqual(recordTool.inputSchema.required, ["medicineName", "doseAmount", "doseUnit", "administeredAt"]);
  assert.equal(recordTool.inputSchema.properties.acknowledgeActualAdministration.type, "boolean");
  assert.equal(recordTool.inputSchema.properties.acknowledgeActualAdministration.default, undefined);

  const catalog = toolData(await call(reader, "get_medication_catalog"));
  assert.ok(Array.isArray(catalog) && catalog.length > 0);
  assert.match(JSON.stringify(catalog), /https:\/\//);

  const medication = {
    medicineName: "test_medicine",
    doseAmount: 1.25,
    doseUnit: "mL",
    administeredAt: "2025-11-20T12:30:00+08:00",
    notes: "test_note",
    clientId: "test_medication_once",
  };
  const denied = await call(reader, "record_medication", medication);
  assert.match(denied.error.message, /Missing baby:write scope/);
  const invalid = await call(writer, "record_medication", { ...medication, doseUnit: "" });
  assert.equal(invalid.result.isError, true);
  assert.deepEqual(toolData(await call(reader, "get_medication_records")), []);

  const created = toolData(await call(writer, "record_medication", {
    ...medication,
    babyId: second.babyId,
    userId: second.userId,
    familyId: second.familyId,
    source: "test_forged",
  }));
  assert.equal(created.record.babyId, first.babyId);
  assert.equal(created.record.recordedBy.id, first.userId);
  assert.equal(created.record.recordedById, first.userId);
  assert.equal(created.record.source, "mcp");
  assert.equal(created.record.administeredAt, "2025-11-20T04:30:00.000Z");
  assert.equal(created.record.doseAmount, medication.doseAmount);
  assert.equal(created.record.doseUnit, medication.doseUnit);
  assert.deepEqual(created.warnings, []);
  assert.ok(created.limitations.length > 0);
  const retry = toolData(await call(writer, "record_medication", medication));
  assert.equal(retry.record.id, created.record.id);

  const matched = toolData(await call(reader, "get_medication_records", {
    from: "2025-11-20T04:00:00Z",
    to: "2025-11-20T05:00:00Z",
    limit: 1,
  }));
  assert.deepEqual(matched.map((record: { id: string }) => record.id), [created.record.id]);
  assert.equal(matched[0].recordedBy.id, first.userId);
  assert.deepEqual(toolData(await call(reader, "get_medication_records", { date: "2025-11-20" })), matched);
  assert.deepEqual(toolData(await call(reader, "get_medication_records", { from: "2025-11-21T00:00:00Z" })), []);
  assert.deepEqual(toolData(await call(otherWriter, "get_medication_records", { babyId: first.babyId })), []);

  const warningMedication = {
    medicineName: "对乙酰氨基酚",
    doseAmount: 999,
    doseUnit: "mg",
    administeredAt: "2025-11-22T12:30:00+08:00",
    weightKg: 10,
    clientId: "test_medication_warning",
  };
  const check = toolData(await call(reader, "check_medication_safety", warningMedication));
  assert.ok(check.warnings.length > 0);
  assert.ok(Array.isArray(check.limitations));
  const unconfirmed = await call(writer, "record_medication", warningMedication);
  assert.equal(unconfirmed.result.isError, true);
  const conflict = JSON.parse(unconfirmed.result.content[0].text);
  assert.equal(conflict.code, "MEDICATION_SAFETY_CONFIRMATION_REQUIRED");
  assert.equal(conflict.confirmationRequired, true);
  assert.deepEqual(conflict.warnings, check.warnings);
  assert.deepEqual(toolData(await call(reader, "get_medication_records", { date: "2025-11-22" })), []);

  const confirmedMedication = { ...warningMedication, acknowledgeActualAdministration: true };
  const confirmed = toolData(await call(writer, "record_medication", confirmedMedication));
  assert.equal(confirmed.record.recordedById, first.userId);
  assert.deepEqual(confirmed.warnings, check.warnings);
  const confirmedRetry = toolData(await call(writer, "record_medication", confirmedMedication));
  assert.equal(confirmedRetry.record.id, confirmed.record.id);

  await t.test("local stdio requires matching signed session and OAuth scopes and preserves warning details", async (sub) => {
    async function connectLocal(accessToken: string) {
      const local = new Client({ name: "test_stdio_medication", version: "1.0.0" });
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: ["scripts/mcp-server.mjs"],
        env: {
          BABY_PANEL_URL: baseUrl,
          BABY_PANEL_TOKEN: accessToken,
          JWT_SECRET: new TextDecoder().decode(getJwtSecretBytes()),
          MCP_ALLOW_STATIC_USER: "0",
        },
      });
      sub.after(() => local.close());
      await local.connect(transport);
      return local;
    }
    const localWriter = await connectLocal(writer);
    const localReader = await connectLocal(reader);
    const session = await signMcpSessionToken({ username: first.username, userId: first.userId, babyId: first.babyId });
    const wrongBaby = await signMcpSessionToken({ username: first.username, userId: first.userId, babyId: second.babyId });
    const wrongUser = await signMcpSessionToken({ username: second.username, userId: second.userId, babyId: first.babyId });
    const localCatalog = (await localWriter.listTools()).tools;
    for (const name of ["get_medication_catalog", "check_medication_safety", "get_medication_records", "record_medication"]) {
      assert.ok(localCatalog.find(tool => tool.name === name)?.inputSchema.required?.includes("session"), name);
    }

    async function localCall(local: Client, name: string, args: Record<string, unknown> = {}) {
      const result = await local.callTool({ name, arguments: args });
      assert.ok(Array.isArray(result.content));
      const content = result.content[0];
      assert.ok(content?.type === "text" && typeof content.text === "string");
      return { isError: result.isError, text: content.text };
    }

    for (const invalidSession of [undefined, "test_invalid_session", wrongBaby, wrongUser]) {
      const result = await localCall(localWriter, "get_medication_records", { session: invalidSession });
      assert.equal(result.isError, true);
      assert.match(result.text, /session/);
    }
    const localCatalogCall = await localCall(localReader, "get_medication_catalog", { session });
    assert.ok(!localCatalogCall.isError);
    assert.deepEqual(JSON.parse(localCatalogCall.text), catalog);

    const localMedication = {
      ...warningMedication, administeredAt: "2025-11-24T12:30:00+08:00", clientId: "test_local_medication_warning",
    };
    const deniedLocal = await localCall(localReader, "record_medication", { ...localMedication, session });
    assert.equal(deniedLocal.isError, true);
    assert.match(deniedLocal.text, /baby:write/);
    const checked = await localCall(localWriter, "check_medication_safety", { ...localMedication, session });
    assert.ok(!checked.isError);
    const warned = await localCall(localWriter, "record_medication", { ...localMedication, session });
    assert.equal(warned.isError, true);
    const warningData = JSON.parse(warned.text);
    assert.equal(warningData.code, "MEDICATION_SAFETY_CONFIRMATION_REQUIRED");
    assert.equal(warningData.confirmationRequired, true);
    assert.deepEqual(warningData.warnings, JSON.parse(checked.text).warnings);
    assert.deepEqual(warningData.limitations, JSON.parse(checked.text).limitations);
    const absent = await localCall(localReader, "get_medication_records", { session, date: "2025-11-24" });
    assert.ok(!absent.isError);
    assert.deepEqual(JSON.parse(absent.text), []);

    const saved = await localCall(localWriter, "record_medication", {
      ...localMedication, babyId: second.babyId, userId: second.userId, session,
      acknowledgeActualAdministration: true,
    });
    assert.ok(!saved.isError);
    const { record } = JSON.parse(saved.text);
    assert.equal(record.babyId, first.babyId);
    assert.equal(record.recordedById, first.userId);
    const found = await localCall(localReader, "get_medication_records", { session, date: "2025-11-24" });
    assert.ok(!found.isError);
    assert.deepEqual(JSON.parse(found.text).map((item: { id: string }) => item.id), [record.id]);
  });
});
