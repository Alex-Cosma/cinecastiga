import { apiRoute } from "@/lib/public-api/http";
import { apiDeps, apiEndpoints } from "@/lib/public-api/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** GET /api/v1/localities: the UATs, by county (lib/public-api/endpoints.ts). */
export const GET = apiRoute("localities", apiEndpoints.localities, apiDeps);
