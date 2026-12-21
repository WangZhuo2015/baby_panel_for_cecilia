import { saveCloudRecord } from "@/lib/agent/tools/cloud-write";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "@earendil-works/pi-ai";
import { toolSleepInterval } from "@/lib/records/tool-input";
import { getLocalDateStr, getLocalTimeStr } from "@/lib/date";
import * as records from "@/lib/records/service";
import type { Baby } from "@/generated/prisma/client";
import { GROWDESK_CONFIG } from "@/lib/config";
import { toGrowDeskSleepCreatePayload } from "@/lib/growdesk/sleep-compat";
import { ok, type Params } from "./helpers";

export function makeRecordSleepTool(ctx: {
  userId: string;
  baby: Baby;
  accessToken?: string;
  familyId?: string;
}): AgentTool {
  return {
    name: "record_sleep",
    label: "记录睡眠",
    description: "记录一次睡眠。startTime/endTime 为 HH:mm（上海时区）。跨夜会自动加一天。",
    parameters: Type.Object({
      startTime: Type.Optional(Type.String({ description: "入睡 HH:mm" })),
      durationMinutes: Type.Optional(Type.Number({ description: "刚醒且只知道时长时填写分钟数" })),
      endTime: Type.Optional(Type.String({ description: "醒来 HH:mm" })),
      type: Type.Optional(Type.Union([Type.Literal("day"), Type.Literal("night")])),
      date: Type.Optional(Type.String({ description: "入睡日 YYYY-MM-DD，跨夜默认昨天" })),
      notes: Type.Optional(Type.String()),
    }),
    executionMode: "sequential",
    execute: async (_id, raw) => {
      const params = raw as Params;
      const { startIso, endIso } = toolSleepInterval(params);
      const date = getLocalDateStr(new Date(startIso));
      const start = getLocalTimeStr(new Date(startIso));
      const end = getLocalTimeStr(new Date(endIso));

      if (GROWDESK_CONFIG.enabled) {
        const payload = toGrowDeskSleepCreatePayload({
          babyId: ctx.baby.id,
          startTime: startIso,
          endTime: endIso,
          type: (params.type as string) === "night" ? "night" : "nap",
          notes: typeof params.notes === "string" ? params.notes.trim() : null,
        });

        const newId = await saveCloudRecord(ctx, "records/sleep", payload);
        return ok(`已记录睡眠 ${start}–${end}`, { id: newId, recordId: newId });
      }

      const record = await records.createSleep(
        { userId: ctx.userId, babyId: ctx.baby.id, baby: ctx.baby },
        {
          startTime: startIso,
          endTime: endIso,
          type: (params.type as string) === "night" ? "night" : "day",
          notes: typeof params.notes === "string" ? params.notes.trim() : null,
          date,
        }
      );
      return ok(`已记录睡眠 ${start}–${end}`, { id: (record as any).id, recordId: (record as any).id });
    },
  };
}
