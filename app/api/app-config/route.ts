import { NextResponse } from "next/server";
import { GROWDESK_CONFIG } from "@/lib/config";

/**
 * PWA kill-switch：SW_DISABLED=1 时前端注销全部 Service Worker 并清空缓存。
 * 坏版本无法收敛时的最后自救通道。
 */
export async function GET() {
  return NextResponse.json({
    chatImageLimit: GROWDESK_CONFIG.enabled ? 1 : 6,
    swDisabled: process.env.SW_DISABLED === "1",
  });
}
