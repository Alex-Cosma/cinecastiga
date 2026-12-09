import { apiRoute } from "@/lib/public-api/http";
import { apiDeps, apiEndpoints } from "@/lib/public-api/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** GET /api/v1/signals: the signals, by county, locality, institution and type (lib/public-api/endpoints.ts). */
export const GET = apiRoute("signals", apiEndpoints.signals, apiDeps);
