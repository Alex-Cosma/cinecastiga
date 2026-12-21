import { NextResponse } from "next/server";
import { getEntityOutside, getEntityOutsideFacet, OUTSIDE_PAGE_SIZE } from "@/lib/entity-outside";
import { outsideColumns } from "@/lib/entity-outside-columns";
import type { Role } from "@/lib/marts";
import { readFilters } from "@/lib/table-filters/codec";
import { devlog } from "@/lib/devlog";
import { parseRoleParam } from "@/lib/role-param";

/**
 * GET /api/entity-outside — the entity page's „În afara totalurilor” list (what no total counts, each row with its
 * reason), client-driven like the records table: ?id&rol=furnizor|autoritate&page&sort=date|value&dir=asc|desc plus
 * the columns' parameters (lib/entity-outside-columns.ts: a-an, a-motiv, a-furnizor|a-autoritate, a-cpv, a-valoare).
 * With &optiuni=<column>[&cauta=…]: that funnel's options under the other filters, no rows.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const get = (key: string) => url.searchParams.get(key);
  const id = get("id") ?? "";
  if (!/^\d{1,16}$/.test(id)) {
    return NextResponse.json({ ok: false, error: "id invalid" }, { status: 400 });
  }
  const role: Role = parseRoleParam(get("rol")) ?? "supplier";
  const columns = outsideColumns(role === "authority");
  const filters = readFilters(columns, get);
  const facetKey = get("optiuni");
  if (facetKey !== null && !columns.some((c) => c.key === facetKey)) {
    return NextResponse.json({ ok: false, error: "coloană necunoscută" }, { status: 400 });
  }
  const pageRaw = Number(get("page"));
  const page = Number.isFinite(pageRaw) && pageRaw >= 1 && pageRaw <= 100000 ? Math.floor(pageRaw) : 1;
  const sort = get("sort") === "value" ? "value" : "date";
  const dir = get("dir") === "asc" ? "asc" : "desc";
  devlog("entity-outside", { id, role, facetKey, filters, page, sort, dir });
  try {
    if (facetKey !== null) {
      const term = get("cauta");
      const facet = await getEntityOutsideFacet(id, role, facetKey, filters, term ? { term } : {});
      return NextResponse.json({ ok: true, facet });
    }
    const { rows, total } = await getEntityOutside(id, role, { filters, sort, dir, page });
    return NextResponse.json({ ok: true, rows, total, pageSize: OUTSIDE_PAGE_SIZE });
  } catch (e) {
    // The technical cause goes to the server log, never to the reader.
    console.error("entity-outside", { id, role, facetKey, filters, page }, e);
    return NextResponse.json(
      { ok: false, error: "Lista nu a putut fi încărcată acum. Încearcă din nou peste câteva momente." },
      { status: 500 },
    );
  }
}
