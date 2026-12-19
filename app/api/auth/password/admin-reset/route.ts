import { GROWDESK_CONFIG } from "@/lib/config";
import { growdeskIdentityEndpoints } from "@/lib/growdesk/identity-endpoints";

export function POST(request: Request) {
  if (!GROWDESK_CONFIG.enabled) {
    return Response.json({ error: "当前服务暂不支持重置成员密码" }, { status: 501 });
  }
  return growdeskIdentityEndpoints.adminResetPassword(request);
}
