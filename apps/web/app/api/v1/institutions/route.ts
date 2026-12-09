import { apiRoute } from "@/lib/public-api/http";
import { apiDeps, apiEndpoints } from "@/lib/public-api/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** GET /api/v1/institutions: the institutions that buy, by county and locality (lib/public-api/endpoints.ts). */
export const GET = apiRoute("institutions", apiEndpoints.institutions, apiDeps);
