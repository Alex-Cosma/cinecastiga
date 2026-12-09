import { apiRoute } from "@/lib/public-api/http";
import { apiDeps, apiEndpoints } from "@/lib/public-api/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** GET /api/v1/institutions/{cui}: one institution (lib/public-api/endpoints.ts). */
export const GET = apiRoute("institution", apiEndpoints.institution, apiDeps);
