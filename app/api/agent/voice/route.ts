import { denyModelOverrides } from "@/lib/llm-access";
import { isPotentialWriteTool } from "@/lib/agent/chat-retry";
import { withLlmFeature, getCurrentLlmModelInfo, getCurrentLlmFeatureScope } from "@/lib/llm-context";
import { LlmPreferenceError } from "@/lib/llm-preferences";
import { createChatGPTBackend, ChatGPTPlanError, planErrorMessage } from "@/lib/chatgpt-plan";
import { actualLlmModel, recordLlmModel, withLlmProvenance } from "@/lib/llm-provenance";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthSession } from "@/lib/auth";
import { getActiveBaby, validateCsrfOrigin } from "@/lib/api-helpers";
import { verifyBffCsrf } from "@/lib/growdesk/csrf";
import { GROWDESK_CONFIG } from "@/lib/config";
import { resolveBffSession } from "@/lib/growdesk/session";
import { loadWebBaby } from "@/lib/growdesk/bridge-identity";
import { growdeskFetch } from "@/lib/growdesk/client";
import { createGrowDeskVoiceLog } from "@/lib/growdesk/voice-log-api";
import {
  buildAgentSystemPrompt,
  createBabyPanelTools,
  createLlmBackend,
  runBabyAgent,
  getTestMockStreamFn,
} from "@/lib/agent";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { tryVoiceFastPath } from "@/lib/agent/voice-fast-path";
import { verifyPersonalAccessToken } from "@/lib/tokens";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Strips JSON action code blocks, raw markdown formatting, and citations
 * to produce clean, natural spoken Chinese suitable for HomePod / Siri TTS.
 */
export function cleanReplyForSpeech(raw: string): string {
  return raw
    .replace(/```(?:json:action|action)[\s\S]*?```/g, "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^[#\-\*\s]+/gm, "")
    // Remove emojis so Siri TTS doesn't awkwardly read out "奶瓶", "闪光" etc.
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "")
    .replace(/[|><]/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

async function logVoiceInteraction(data: {
  userId: string;
  babyId: string;
  prompt: string;
  reply: string;
  isAsync: boolean;
  isFastPath: boolean;
  acknowledged: boolean;
  accessToken?: string;
  baby?: any;
}): Promise<string | null> {
  const usedModel = actualLlmModel();
  const storedReply = usedModel ? `${data.reply}\n\n模型：${usedModel.provider} · ${usedModel.model}` : data.reply;
  if (GROWDESK_CONFIG.enabled) {
    if (!data.accessToken) return null;
    try {
      const log = await createGrowDeskVoiceLog(growdeskFetch, data.accessToken, {
        babyId: data.babyId,
        prompt: data.prompt,
        reply: storedReply,
        isAsync: data.isAsync,
        isFastPath: data.isFastPath,
        acknowledged: data.acknowledged,
      });
      return log.id;
    } catch (error) {
      console.warn("[Voice API] Failed to persist GrowDesk interaction", error instanceof Error ? error.name : "Error");
      return null;
    }
  }
  try {
    const log = await prisma.agentVoiceLog.create({
      data: {
        userId: data.userId,
        babyId: data.babyId,
        prompt: data.prompt,
        reply: storedReply,
        isAsync: data.isAsync,
        isFastPath: data.isFastPath,
        acknowledged: data.acknowledged,
      },
    });
    return log.id;
  } catch (e) {
    console.warn("[Voice API] Failed to log interaction", e instanceof Error ? e.name : "Error");
    return null;
  }
}

/**
 * Resolves the authenticated user and baby for the Voice MVP.
 * Prioritizes standard PWA session (Cookie / Bearer JWT).
 * In development / explicit config, falls back to VOICE_MVP_SECRET Bearer header.
 */
async function resolveVoiceMvpPrincipal(request: Request): Promise<{
  user: any;
  baby: any;
  accessToken?: string;
  familyId?: string;
} | null> {
  // 0. Try GrowDesk BFF session if enabled
  if (GROWDESK_CONFIG.enabled) {
    const bffSession = await resolveBffSession(request);
    if (bffSession) {
      const baby = await loadWebBaby(growdeskFetch, bffSession.accessToken);
      if (baby) {
        return {
          user: bffSession.user,
          baby,
          accessToken: bffSession.accessToken,
          familyId: baby.familyId,
        };
      }
    }
    return null;
  }

  // 1. Try standard PWA Auth Session (Cookie or standard Bearer JWT)
  const user = await getAuthSession(request);
  if (user) {
    const babyResult = await getActiveBaby(user.id);
    if (babyResult.baby) {
      return { user, baby: babyResult.baby };
    }
  }

  // 2. Try database-backed Personal Access Token (PAT)
  const authHeader = request.headers.get("authorization");
  if (authHeader) {
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : authHeader.trim();

    if (token.startsWith("bp_pat_")) {
      const verified = await verifyPersonalAccessToken(token);
      if (verified) {
        const babyResult = await getActiveBaby(verified.user.id);
        if (babyResult.baby) {
          return { user: verified.user, baby: babyResult.baby };
        }
      }
    }

    // 3. Backward-compatible legacy VOICE_MVP_SECRET fallback
    const mvpSecret = process.env.VOICE_MVP_SECRET;
    if (mvpSecret && token === mvpSecret) {
      const envUserId = process.env.VOICE_MVP_USER_ID;
      const envBabyId = process.env.VOICE_MVP_BABY_ID;

      // Strict requirement: Never fallback to findFirst across arbitrary users/families
      if (!envUserId || !envBabyId) {
        console.error(
          "[Voice API Auth] VOICE_MVP_SECRET provided, but VOICE_MVP_USER_ID or VOICE_MVP_BABY_ID is not configured in .env!"
        );
        return null;
      }

      const mvpUser = await prisma.user.findUnique({
        where: { id: envUserId },
        select: {
          id: true,
          username: true,
          displayName: true,
          memberships: { select: { familyId: true } },
        },
      });

      const mvpBaby = await prisma.baby.findUnique({
        where: { id: envBabyId },
      });

      if (mvpUser && mvpBaby) {
        // Multi-tenant check: ensure baby belongs to user's family
        const userFamilyIds = new Set(mvpUser.memberships.map((m) => m.familyId));
        if (userFamilyIds.has(mvpBaby.familyId)) {
          return { user: mvpUser, baby: mvpBaby };
        }
        console.error(
          `[Voice API Auth] Multi-tenant boundary violation: Baby ${envBabyId} does not belong to User ${envUserId}`
        );
      }
    }
  }

  return null;
}

export async function POST(request: Request) {
  try {
    const denied = GROWDESK_CONFIG.enabled
      ? verifyBffCsrf(request, { enforceInTest: true })
      : validateCsrfOrigin(request);
    if (denied) return denied;
    const principal = await resolveVoiceMvpPrincipal(request);
    if (!principal) {
      return NextResponse.json(
        {
          success: false,
          error: "Unauthorized: 请先登录或提供有效的语音访问凭证",
          reply: "请先在应用中配置有效的语音访问凭证。",
        },
        { status: 401 }
      );
    }

    const { user, baby } = principal;

    // Rate limiting
    const ip = getClientIp(request);
    const rateLimit = checkRateLimit(`voice:${user.id || ip}`, 30, 60_000);
    if (!rateLimit.success) {
      return NextResponse.json(
        {
          success: false,
          error: `请求过于频繁，请 ${rateLimit.resetSeconds} 秒后再试`,
          reply: `请求过于频繁，请稍后 ${rateLimit.resetSeconds} 秒后再试。`,
        },
        { status: 429 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const override = denyModelOverrides(new URL(request.url).searchParams) ?? denyModelOverrides(body);
    if (override) return override;
    let rawText = "";
    if (typeof body === "string") {
      rawText = body.trim();
    } else if (body && typeof body === "object") {
      rawText = (
        typeof body.text === "string"
          ? body.text
          : typeof body.message === "string"
            ? body.message
            : typeof body.prompt === "string"
              ? body.prompt
              : typeof body.query === "string"
                ? body.query
                : typeof body.content === "string"
                  ? body.content
                  : ""
      ).trim();
    }

    if (!rawText) {
      return NextResponse.json(
        {
          success: false,
          error: "text is required",
          reply: "未能听清您的指令，请再说一次。",
        },
        { status: 400 }
      );
    }

    if (rawText.length > 4000) {
      return NextResponse.json(
        {
          success: false,
          error: "消息过长，上限为 4000 字符",
          reply: "消息内容过长，请简短说明。",
        },
        { status: 400 }
      );
    }

    const startTime = Date.now();

    // ── Fast-Path Query Engine for Ultra-Low Latency Voice (<100ms) ──
    const fastReply = await tryVoiceFastPath({
      text: rawText,
      baby,
      userId: user.id,
      accessToken: principal.accessToken,
    });

    if (fastReply) {
      const reply = cleanReplyForSpeech(fastReply);
      const duration = Date.now() - startTime;
      console.log(
        `[Voice API Fast-Path] Completed in ${duration}ms`
      );

      void logVoiceInteraction({
        userId: user.id,
        babyId: baby.id,
        prompt: rawText,
        reply,
        isAsync: false,
        isFastPath: true,
        acknowledged: true,
        accessToken: principal.accessToken,
        baby,
      });

      return NextResponse.json({
        success: true,
        async: false,
        fastPath: true,
        reply,
        llm: null,
      });
    }

    return await withLlmFeature(user.id, "voice", principal.accessToken, () => withLlmProvenance(async () => {
    // Timeout configuration:
    // - Default: 13500ms (13.5s, allowing a safety buffer before iOS Shortcuts 15s client timeout)
    // - Can be configured globally via process.env.VOICE_TIMEOUT_MS (e.g. 15000)
    // - Can be overridden per-request via body.timeoutMs
    const envTimeout = parseInt(process.env.VOICE_TIMEOUT_MS || "13500", 10);
    const reqTimeout = typeof body.timeoutMs === "number" && body.timeoutMs >= 0 ? body.timeoutMs : undefined;
    const timeoutMs = reqTimeout !== undefined ? reqTimeout : (Number.isNaN(envTimeout) ? 13500 : envTimeout);

    const timeoutReply =
      (typeof body.timeoutReply === "string" && body.timeoutReply.trim()) ||
      process.env.VOICE_TIMEOUT_REPLY ||
      "已收到，正在为您处理中，完成后将通过通知发送给您。";

    const shouldPushOnTimeout =
      body.asyncPush !== undefined
        ? Boolean(body.asyncPush)
        : process.env.VOICE_ASYNC_PUSH !== "false";

    const selection = getCurrentLlmFeatureScope()?.selection;
    const mockStream = getTestMockStreamFn();
    const subscriptionBackend = !mockStream && selection?.source === "chatgpt"
      ? await createChatGPTBackend(user.id, selection.profileId, selection.modelId)
      : undefined;
    const configured = subscriptionBackend || mockStream ? undefined : createLlmBackend(selection?.source === "api" ? "opencode" : undefined);
    if (!subscriptionBackend && !mockStream && !configured?.getApiKey()) {
      return NextResponse.json(
        {
          success: false,
          error: "未配置 AI 服务 API Key，无法使用语音助手",
          reply: "抱歉，当前未配置 AI 助手服务，请检查系统设置。",
        },
        { status: 503 }
      );
    }

    // 1. Build context & system prompt
    const systemPrompt = buildAgentSystemPrompt({
      contextType: "voice",
      baby,
    });

    // 2. Build server-verified tools
    const tools = createBabyPanelTools({
      userId: user.id,
      baby,
      accessToken: principal.accessToken,
      familyId: principal.familyId || baby.familyId,
    });

    const backendSession = subscriptionBackend ?? (configured && {
      model: configured.model,
      streamFn: configured.models.streamSimple.bind(configured.models),
      getApiKey: async () => configured.getApiKey() || "",
    });
    // Helper for query fallback
    const isLikelyQuery = /(?:查|看|几|多少|多久|多长|什么时候|情况|记录|作息|汇总|总结|概况|吗|呢)/.test(rawText);

    let writeFailed = false;
    const resultReply = (text: string) => writeFailed
      ? "有记录未确认写入，请先查看记录再重试。"
      : cleanReplyForSpeech(text) || (isLikelyQuery ? "未能查到相关记录，请稍后重试。" : "未收到有效回复，请核对记录。");

    // 3. Execute agent loop (Sync mode vs Configurable Timeout-Race mode)
    if (timeoutMs <= 0) {
      let assistantFull = "";
      await runBabyAgent({
        backendSession,
        llmInfo: getCurrentLlmModelInfo(),
        onModelUsed: recordLlmModel,
        systemPrompt,
        history: [],
        prompt: rawText,
        tools,
        abortSignal: request.signal,
        onEvent: (event) => {
          if (event.type === "text") {
            assistantFull += event.text;
          } else if (event.status === "end" && event.isError && isPotentialWriteTool(event.name)) {
            writeFailed = true;
          }
        },
      });

      const reply = resultReply(assistantFull);
      const duration = Date.now() - startTime;
      console.log(`[Voice API] Completed sync in ${duration}ms`);

      return NextResponse.json({
        success: !writeFailed && Boolean(cleanReplyForSpeech(assistantFull)),
        async: false,
        reply,
        llm: actualLlmModel(),
      });
    }

    // Configurable Timeout Race mode
    let timer: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<{ isTimeout: true }>((resolve) => {
      timer = setTimeout(() => resolve({ isTimeout: true }), timeoutMs);
    });

    const agentPromise = (async () => {
      let assistantFull = "";
      await runBabyAgent({
        backendSession,
        llmInfo: getCurrentLlmModelInfo(),
        onModelUsed: recordLlmModel,
        systemPrompt,
        history: [],
        prompt: rawText,
        tools,
        onEvent: (event) => {
          if (event.type === "text") {
            assistantFull += event.text;
          } else if (event.status === "end" && event.isError && isPotentialWriteTool(event.name)) {
            writeFailed = true;
          }
        },
      });
      if (timer) clearTimeout(timer);
      return { isTimeout: false as const, assistantFull };
    })();

    const raceResult = await Promise.race([agentPromise, timeoutPromise]);

    if (raceResult.isTimeout) {
      console.log(
        `[Voice API] Request exceeded ${timeoutMs}ms threshold, switching to async background execution`
      );

      // Guard background execution to finish and send push notification
      void agentPromise
        .then(async ({ assistantFull }) => {
          const finalReply = resultReply(assistantFull);
          const totalDuration = Date.now() - startTime;
          console.log(
            `[Voice API Async] Background agent completed in ${totalDuration}ms`
          );

          // 1. Create AgentVoiceLog with acknowledged: false (unseen by user)
          const createdLogId = await logVoiceInteraction({
            userId: user.id,
            babyId: baby.id,
            prompt: rawText,
            reply: finalReply,
            isAsync: true,
            isFastPath: false,
            acknowledged: false,
            accessToken: principal.accessToken,
            baby,
          });

          // 2. Dispatch push notification with direct deep link to the result
          if (shouldPushOnTimeout && baby.familyId) {
            try {
              const { notifyFamilyMembers } = await import("@/lib/push-helper");
              const targetUrl = createdLogId
                ? `/?agentVoiceLogId=${createdLogId}`
                : "/daily-summary";

              await notifyFamilyMembers({
                familyId: baby.familyId,
                title: `🍼 ${baby.nickname}的育儿助手`,
                body: finalReply,
                url: targetUrl,
              });
            } catch (pushErr) {
              console.warn("[Voice API Async] Push notification failed", pushErr instanceof Error ? pushErr.name : "Error");
            }
          }
        })
        .catch((err) => {
          console.error("[Voice API Async] Background agent execution error", err instanceof Error ? err.name : "Error");
        });

      return NextResponse.json({
        success: true,
        async: true,
        reply: timeoutReply,
      });
    }

    const reply = resultReply(raceResult.assistantFull);
    const duration = Date.now() - startTime;
    console.log(
      `[Voice API] Completed within ${timeoutMs}ms (${duration}ms)`
    );

    void logVoiceInteraction({
      userId: user.id,
      babyId: baby.id,
      prompt: rawText,
      reply,
      isAsync: false,
      isFastPath: false,
      acknowledged: true,
      accessToken: principal.accessToken,
      baby,
    });

    return NextResponse.json({
      success: !writeFailed && Boolean(cleanReplyForSpeech(raceResult.assistantFull)),
      async: false,
      reply,
      llm: actualLlmModel(),
    });
    }));
  } catch (error: any) {
    if (error instanceof LlmPreferenceError && error.code === "llm_profile_unavailable") {
      return NextResponse.json({
        success: false,
        error: "所选 AI 服务配置不可用",
        code: error.code,
        reply: "抱歉，当前 AI 助手服务不可用，请检查系统设置。",
      }, { status: 503 });
    }
    if (error instanceof ChatGPTPlanError) {
      return NextResponse.json({ success: false, error: planErrorMessage(error), code: error.code }, { status: 503 });
    }
    console.error("POST /api/agent/voice error", error instanceof Error ? error.name : "Error");
    return NextResponse.json(
      {
        success: false,
        error: "服务器内部错误，请稍后重试",
        reply: "抱歉，语音助手暂时遇到问题，请稍后重试。",
      },
      { status: 500 }
    );
  }
}
