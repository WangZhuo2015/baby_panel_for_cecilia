import { growdeskFetch } from "@/lib/growdesk/client";
import { requireWriteData } from "@/lib/growdesk/record-route-helpers";

export async function saveCloudRecord(
  ctx: { accessToken?: string; baby: { id: string } },
  resource: string,
  body: unknown,
) {
  if (!ctx.accessToken) throw new Error("云端会话不可用，记录未保存");
  const saved = requireWriteData(await growdeskFetch<{ id: string; babyId?: string }>(
    `/api/v1/babies/${ctx.baby.id}/${resource}`,
    { method: "POST", accessToken: ctx.accessToken, body, idempotencyKey: crypto.randomUUID() },
  ), "记录未确认写入，请核对后再试");
  if (typeof saved.id !== "string" || !saved.id.trim() || (saved.babyId !== undefined && saved.babyId !== ctx.baby.id)) {
    throw new Error("未收到当前宝宝的记录回执，请刷新核对");
  }
  return saved.id;
}
