import { denyModelOverrides } from "@/lib/llm-access";
import { llmRoute } from "@/lib/llm-route";
import { NextResponse } from "next/server";
import { requireAuth, requireBaby } from "@/lib/api-helpers";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { AiDailySummaryUnavailableError, generateAiDailySummary, getDailySummary } from "@/lib/ai-daily-summary";
import { isValidDateStr, getLocalDateStr } from "@/lib/date";
import { GROWDESK_CONFIG } from "@/lib/config";
import { resolveBffSession } from "@/lib/growdesk/session";
import { loadWebBaby } from "@/lib/growdesk/bridge-identity";
import { growdeskFetch } from "@/lib/growdesk/client";
import { BridgeError, bridgeErrorResponse } from "@/lib/growdesk/bridge-protocol";
import { verifyBffCsrf } from "@/lib/growdesk/csrf";
import { fetchScheduledDailySummary, type ScheduledDailySummary } from "@/lib/growdesk/scheduled-daily-summary";

export const maxDuration = 120;

async function readScheduledSummary(
  accessToken: string,
  babyId: string,
  date: string,
): Promise<ScheduledDailySummary | null> {
  try {
    return await fetchScheduledDailySummary(growdeskFetch, accessToken, babyId, date);
  } catch (error) {
    // A secondary summary outage must not hide deterministic stats, but a
    // rejected session or baby permission remains an authorization failure.
    if (error instanceof BridgeError && (error.status === 401 || error.status === 403)) throw error;
    return null;
  }
}

async function handleGET(request: Request) {
  try {
    if (GROWDESK_CONFIG.enabled) {
      const bffSession = await resolveBffSession(request);
      if (!bffSession) return NextResponse.json({ error: "Unauthorized: 会话无效或已过期" }, { status: 401 });
      const { searchParams } = new URL(request.url);
      const requestedBabyId = searchParams.get("babyId");
      const dateParam = searchParams.get("date");

      const date = dateParam && isValidDateStr(dateParam) ? dateParam : getLocalDateStr();
      if (dateParam && !isValidDateStr(dateParam)) {
        return NextResponse.json({ error: "日期格式无效，必须为 YYYY-MM-DD" }, { status: 400 });
      }

      const baby = await loadWebBaby(growdeskFetch, bffSession.accessToken, requestedBabyId);
      if (!baby) {
        return NextResponse.json({ error: "未找到宝宝档案" }, { status: 404 });
      }

      const summary = await getDailySummary(
        {
          userId: bffSession.user.id,
          babyId: baby.id,
          baby,
          accessToken: bffSession.accessToken,
          familyId: baby.familyId,
        },
        date
      );
      const scheduledSummary = await readScheduledSummary(bffSession.accessToken, baby.id, date);
      return NextResponse.json({ summary, scheduledSummary }, { headers: { "cache-control": "no-store" } });
    }

    const auth = await requireAuth(request);
    if (auth.errorResponse) return auth.errorResponse;
    const { user } = auth;

    const rateLimit = checkRateLimit(`ai_daily_summary:${user.id || getClientIp(request)}`, 30, 60_000);
    if (!rateLimit.success) {
      return NextResponse.json(
        { error: "请求过于频繁，请稍后再试" },
        { status: 429, headers: { "Retry-After": String(rateLimit.resetSeconds) } }
      );
    }

    const { searchParams } = new URL(request.url);
    const requestedBabyId = searchParams.get("babyId");
    const dateParam = searchParams.get("date");

    const date = dateParam && isValidDateStr(dateParam) ? dateParam : getLocalDateStr();
    if (dateParam && !isValidDateStr(dateParam)) {
      return NextResponse.json({ error: "日期格式无效，必须为 YYYY-MM-DD" }, { status: 400 });
    }

    const babyResult = await requireBaby(user.id, requestedBabyId);
    if (babyResult.errorResponse) return babyResult.errorResponse;

    const summary = await getDailySummary(
      { userId: user.id, babyId: babyResult.baby.id, baby: babyResult.baby },
      date
    );

    return NextResponse.json({ summary, scheduledSummary: null }, { headers: { "cache-control": "no-store" } });
  } catch (error: unknown) {
    if (error instanceof BridgeError) return bridgeErrorResponse(error);
    console.error("GET /api/ai/daily-summary error:", error);
    const message = error instanceof Error ? error.message : "获取每日统计失败";
    return NextResponse.json(
      { error: message },
      { status: 500 }
    );
  }
}

async function handlePOST(request: Request) {
  try {
    if (GROWDESK_CONFIG.enabled) {
      const csrf = verifyBffCsrf(request, { enforceInTest: true });
      if (csrf) return csrf;
      const bffSession = await resolveBffSession(request);
      if (!bffSession) return NextResponse.json({ error: "Unauthorized: 会话无效或已过期" }, { status: 401 });
      const body = await request.json().catch(() => ({}));
      const override = denyModelOverrides(body);
      if (override) return override;
      const { babyId: requestedBabyId, date: dateParam, force } = body;

      const date = dateParam && isValidDateStr(dateParam) ? dateParam : getLocalDateStr();
      if (dateParam && !isValidDateStr(dateParam)) {
        return NextResponse.json({ error: "日期格式无效，必须为 YYYY-MM-DD" }, { status: 400 });
      }

      const baby = await loadWebBaby(growdeskFetch, bffSession.accessToken, requestedBabyId);
      if (!baby) {
        return NextResponse.json({ error: "未找到宝宝档案" }, { status: 404 });
      }

      const summary = await generateAiDailySummary(
        {
          userId: bffSession.user.id,
          babyId: baby.id,
          baby,
          accessToken: bffSession.accessToken,
          familyId: baby.familyId,
        },
        date,
        { forceRefresh: force !== false, requireAi: true }
      );
      return NextResponse.json({ summary }, { headers: { "cache-control": "no-store" } });
    }

    const auth = await requireAuth(request);
    if (auth.errorResponse) return auth.errorResponse;
    const { user } = auth;

    const rateLimit = checkRateLimit(`ai_daily_summary_post:${user.id || getClientIp(request)}`, 20, 60_000);
    if (!rateLimit.success) {
      return NextResponse.json(
        { error: "重新生成过于频繁，请稍后再试" },
        { status: 429, headers: { "Retry-After": String(rateLimit.resetSeconds) } }
      );
    }

    const body = await request.json().catch(() => ({}));
    const override = denyModelOverrides(body);
    if (override) return override;
    const { babyId, date: dateParam, force } = body;

    const date = dateParam && isValidDateStr(dateParam) ? dateParam : getLocalDateStr();
    if (dateParam && !isValidDateStr(dateParam)) {
      return NextResponse.json({ error: "日期格式无效，必须为 YYYY-MM-DD" }, { status: 400 });
    }

    const babyResult = await requireBaby(user.id, babyId);
    if (babyResult.errorResponse) return babyResult.errorResponse;

    const summary = await generateAiDailySummary(
      { userId: user.id, babyId: babyResult.baby.id, baby: babyResult.baby },
      date,
      { forceRefresh: force !== false, requireAi: true }
    );

    return NextResponse.json({ summary }, { headers: { "cache-control": "no-store" } });
  } catch (error: unknown) {
    if (error instanceof BridgeError) return bridgeErrorResponse(error);
    if (error instanceof AiDailySummaryUnavailableError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: { "cache-control": "no-store" } });
    }
    console.error("POST /api/ai/daily-summary error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "生成每日 AI 总结失败" },
      { status: 500, headers: { "cache-control": "no-store" } }
    );
  }
}

export const GET = llmRoute("daily_summary", handleGET);

export const POST = llmRoute("daily_summary", handlePOST);
