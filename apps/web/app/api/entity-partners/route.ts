import { NextResponse } from "next/server";
import { getEntityPartnersPaged, type Role } from "@/lib/marts";
import { devlog } from "@/lib/devlog";
import { parseRoleParam } from "@/lib/role-param";

/**
 * GET /api/entity-partners — the entity page's counterparty list, paginated
 * client-side (10/page) across both channels (DAs + contract awards).
 * ?id&rol=furnizor|autoritate&page&sume=ajustat (ranked by the value at the base year's prices, lib/price-index.ts)
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const id = url.searchParams.get("id") ?? "";
  if (!/^\d+$/.test(id)) {
    return NextResponse.json({ ok: false, error: "id invalid" }, { status: 400 });
  }
  const role: Role = parseRoleParam(url.searchParams.get("rol")) ?? "supplier";
  const pageRaw = Number(url.searchParams.get("page"));
  const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1;
  devlog("entity-partners", { id, role, page });
  try {
    const { rows, total } = await getEntityPartnersPaged(id, role, page, 10, url.searchParams.get("sume") === "ajustat");
    return NextResponse.json({ ok: true, rows, total, pageSize: 10 });
  } catch (e) {
    // The technical cause goes to the server log, never to the reader.
    console.error("entity-partners", { id, role, page }, e);
    return NextResponse.json(
      { ok: false, error: "Partenerii nu au putut fi încărcați acum. Încearcă din nou peste câteva momente." },
      { status: 500 },
    );
  }
}
