function forbidden(error: string, code: string): Response {
  return Response.json({ error, code }, { status: 403, headers: { "Cache-Control": "no-store" } });
}

export function isSystemAdmin(username: string | null | undefined): boolean {
  return username === "wangzhuo";
}

export const canManageModelSettings = isSystemAdmin;

/** Pass the account returned by resolveBffSession or requireAuth, never a request field. */
export function denyModelSettings(account: { username: string }): Response | null {
  return canManageModelSettings(account.username)
    ? null
    : forbidden("当前账号无权管理模型设置。", "MODEL_SETTINGS_FORBIDDEN");
}

const modelFields = new Set([
  "model", "modelid", "modelname", "visionmodel", "textmodel", "modeloverride",
  "backend", "backendid", "profile", "profileid", "provider", "providerid",
  "llm", "llmmodel", "llmprofile", "llmprofileid", "llmbackend", "llmprovider",
  "reasoning", "reasoningeffort", "effort", "gpteffort",
  "chatgpt", "chatgptprofileid", "apikey", "baseurl",
]);

/** Inference uses persisted server-side selections, never a per-call override.
 * Check only top-level parameters so historical messages can carry provenance.
 */
export function denyModelOverrides(input: unknown): Response | null {
  if (!input || typeof input !== "object") return null;
  const keys = input instanceof FormData || input instanceof URLSearchParams
    ? input.keys()
    : Object.keys(input);
  for (const key of keys) {
    if (modelFields.has(key.replace(/[-_]/g, "").toLowerCase())) {
      return forbidden("请通过模型设置调整模型，AI 请求不接受临时覆盖。", "MODEL_OVERRIDE_FORBIDDEN");
    }
  }
  return null;
}
