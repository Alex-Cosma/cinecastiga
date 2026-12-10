import { getMapOptions } from "@/lib/map-capita";
import { MAP_KINDS, type MapKind } from "@/lib/map-capita-shared";

/**
 * /harta's filters: the kinds of institution, the years and the CPV divisions with records of a kind (`?kind=hospitals`;
 * the administrations with their institutions: `?sub=1`), with their totals.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const raw = params.get("kind") ?? "local_admin";
    const kind: MapKind = (MAP_KINDS as readonly string[]).includes(raw) ? raw as MapKind : "local_admin";
    // `adj=1`: the totals at the base year's prices (lib/price-index.ts), as the map's own `adj`; `both=1`: the totals
    // as SEAP states them with those beside (`real`), as the map's areas.
    const sub = kind === "local_admin" && params.get("sub") === "1", adjusted = params.get("adj") === "1";
    const [options, twin] = await Promise.all([getMapOptions(kind, sub, adjusted), params.get("both") === "1" && !adjusted ? getMapOptions(kind, sub, true) : null]);
    return Response.json(twin ? { ...options, real: { years: twin.years, undated: twin.undated, cpv: twin.cpv } } : options, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Map options failed", error instanceof Error ? error.name : "UnknownError");
    return Response.json({ error: "Filtrele hărții nu au putut fi încărcate. Reîncearcă." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
