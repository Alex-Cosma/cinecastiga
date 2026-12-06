import { NextResponse } from "next/server";
import { getEntityExportData } from "@/lib/export/entity-data";
import { buildEntityPdf } from "@/lib/export/entity-pdf";
import { exportFilename, readExportOptions } from "@/lib/export/options";
import { titleName } from "@/lib/tidy-name";
import type { Role } from "@/lib/marts";
import { devlog } from "@/lib/devlog";
import { parseRoleParam } from "@/lib/role-param";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/entity-export — an institution's or a firm's page as a PDF (owner, 6 December 2026).
 * ?id&rol=furnizor|autoritate&cu=rezumat,parteneri,inregistrari,afara,semnale&randuri=10|25|50|toate&din&pana&ordine=valoare|data
 * Open to anyone. A document is read and drawn in the web process, so only a few are made at once: a request past
 * that is told to try again, it does not queue.
 */
const MAX_AT_ONCE = 3;
let making = 0;

export async function GET(req: Request) {
  const url = new URL(req.url);
  const id = url.searchParams.get("id") ?? "";
  if (!/^\d{1,16}$/.test(id)) return NextResponse.json({ ok: false, error: "id invalid" }, { status: 400 });
  const role: Role = parseRoleParam(url.searchParams.get("rol")) ?? "supplier";
  const options = readExportOptions((key) => url.searchParams.get(key));
  if (making >= MAX_AT_ONCE) {
    return NextResponse.json({ ok: false, error: "Se generează deja câteva documente. Încearcă din nou peste câteva secunde." }, { status: 429, headers: { "Retry-After": "5" } });
  }
  making++;
  try {
    devlog("entity-export", { id, role, options });
    const data = await getEntityExportData(id, role, options);
    if (!data) return NextResponse.json({ ok: false, error: "Entitatea nu a fost găsită." }, { status: 404 });
    const pdf = buildEntityPdf(data, options);
    const filename = exportFilename(titleName(data.name), options.from, options.to);
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(pdf.length),
        "Content-Disposition": `attachment; filename="${filename}"`,
        // The figures change every day and the document carries its own date: never served from a cache.
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex",
      },
    });
  } catch (e) {
    // The technical cause goes to the server log, never to the reader.
    console.error("entity-export", { id, role }, e);
    return NextResponse.json({ ok: false, error: "Documentul nu a putut fi generat acum. Încearcă din nou peste câteva momente." }, { status: 500 });
  } finally {
    making--;
  }
}
