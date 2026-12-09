import { apiRoute } from "@/lib/public-api/http";
import { apiDeps, apiEndpoints } from "@/lib/public-api/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** GET /api/v1/status: the data's version and the caller's limits (lib/public-api/endpoints.ts). */
export const GET = apiRoute("status", apiEndpoints.status, apiDeps);
