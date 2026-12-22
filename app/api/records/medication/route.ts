import { checkMedicationSafety } from "@/lib/records/check-medication";
import { requireAuth, requireBaby } from "@/lib/api-helpers";
import { GROWDESK_CONFIG } from "@/lib/config";
import { BridgeError, bridgeErrorResponse, pathId } from "@/lib/growdesk/bridge-protocol";
import { verifyBffCsrf } from "@/lib/growdesk/csrf";
import { assertExpectedActor } from "@/lib/growdesk/nutrition-scope";
import { readJsonObject } from "@/lib/growdesk/record-route-helpers";
import { resolveBffSession } from "@/lib/growdesk/session";
import {
  createMedicationRecord,
  deleteMedicationRecord,
  listMedicationRecords,
  updateMedicationRecord,
  type MedicationContext,
} from "@/lib/records/medication";
import { NotFoundError, ValidationError } from "@/lib/records/service";

const privateHeaders = { "cache-control": "no-store" };

async function handleMedicationRequest(request: Request, method: "GET" | "POST" | "PUT" | "DELETE" | "CHECK") {
  try {
    const useGrowDesk = GROWDESK_CONFIG.enabled;
    if (useGrowDesk) {
      const csrfError = verifyBffCsrf(request);
      if (csrfError) return csrfError;
    }
    const session = useGrowDesk ? await resolveBffSession(request) : null;
    const auth = useGrowDesk ? null : await requireAuth(request);
    if (auth?.errorResponse) return auth.errorResponse;
    const user = session?.user ?? auth?.user;
    if (!user) return Response.json({ error: "请先登录" }, { status: 401, headers: privateHeaders });
    assertExpectedActor(request, user.id);

    const query = new URL(request.url).searchParams;
    const body = method === "POST" || method === "PUT" || method === "CHECK" ? await readJsonObject(request) : {};
    const babyId = pathId(method === "GET" || method === "DELETE" ? query.get("babyId") : body.babyId);
    const ctx: MedicationContext = { babyId, userId: user.id, accessToken: session?.accessToken };
    if (auth?.user) {
      const scope = await requireBaby(auth.user, babyId);
      if (scope.errorResponse) return scope.errorResponse;
      ctx.birthDate = scope.baby.birthDate;
    }

    if (method === "CHECK") return Response.json(await checkMedicationSafety(ctx, body), { headers: privateHeaders });
    if (method === "GET") {
      const records = await listMedicationRecords(ctx, {
        date: query.get("date"),
        from: query.get("from"),
        to: query.get("to"),
        limit: query.get("limit"),
      });
      return Response.json(records, { headers: privateHeaders });
    }
    if (method === "POST") {
      const record = await createMedicationRecord(ctx, {
        ...body, clientId: body.clientId ?? request.headers.get("idempotency-key"),
      });
      return Response.json(record, { status: 201, headers: privateHeaders });
    }
    if (method === "PUT") {
      const record = await updateMedicationRecord(ctx, pathId(body.id), body);
      return Response.json(record, { headers: privateHeaders });
    }
    const id = pathId(query.get("id"));
    await deleteMedicationRecord(ctx, id, query.get("baseVersion"));
    return Response.json({ success: true, id }, { headers: privateHeaders });
  } catch (error) {
    if (error instanceof BridgeError) return bridgeErrorResponse(error);
    if (error instanceof ValidationError || error instanceof NotFoundError) {
      return Response.json({ error: error.message }, { status: error.status, headers: privateHeaders });
    }
    console.error(`${method} /api/records/medication failed`, error instanceof Error ? error.name : typeof error);
    return Response.json({ error: "用药记录请求失败，请重试" }, { status: 500, headers: privateHeaders });
  }
}


export async function GET(request: Request) {
  return handleMedicationRequest(request, "GET");
}

export async function POST(request: Request) {
  const check = new URL(request.url).pathname.replace(/\/$/, "").endsWith("/check");
  return handleMedicationRequest(request, check ? "CHECK" : "POST");
}

export async function PUT(request: Request) {
  return handleMedicationRequest(request, "PUT");
}

export async function DELETE(request: Request) {
  return handleMedicationRequest(request, "DELETE");
}
