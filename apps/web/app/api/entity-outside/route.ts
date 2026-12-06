import { NextResponse } from "next/server";
import { getEntityOutside, OUTSIDE_PAGE_SIZE } from "@/lib/entity-outside";
import type { Role } from "@/lib/marts";
import { devlog } from "@/lib/devlog";
import { parseRoleParam } from "@/lib/role-param";

/**
 * GET /api/entity-outside — the entity page's „În afara totalurilor” list (frameworks and publications SEAP names in
 * two ways), 10 a page. ?id&rol=furnizor|autoritate&page
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const id = url.searchParams.get("id") ?? "";
  if (!/^\d{1,16}$/.test(id)) {
    return NextResponse.json({ ok: false, error: "id invalid" }, { status: 400 });
  }
  const role: Role = parseRoleParam(url.searchParams.get("rol")) ?? "supplier";
  const pageRaw = Number(url.searchParams.get("page"));
  const page = Number.isFinite(pageRaw) && pageRaw >= 1 && pageRaw <= 100000 ? Math.floor(pageRaw) : 1;
  devlog("entity-outside", { id, role, page });
  try {
    const { rows, total } = await getEntityOutside(id, role, page);
    return NextResponse.json({ ok: true, rows, total, pageSize: OUTSIDE_PAGE_SIZE });
  } catch (e) {
    // The technical cause goes to the server log, never to the reader.
    console.error("entity-outside", { id, role, page }, e);
    return NextResponse.json(
      { ok: false, error: "Lista nu a putut fi încărcată acum. Încearcă din nou peste câteva momente." },
      { status: 500 },
    );
  }
}
