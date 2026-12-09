import { apiRoute } from "@/lib/public-api/http";
import { apiDeps, apiEndpoints } from "@/lib/public-api/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** GET /api/v1/signal-types: the signal types and the methodology's version (lib/public-api/endpoints.ts). */
export const GET = apiRoute("signal-types", apiEndpoints.signalTypes, apiDeps);
