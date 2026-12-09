import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { validCollectionOrigin } from "@/lib/admin/collection-origin";
import { apiKeyStore } from "@/lib/public-api/keys";
import { forgetApiCallers } from "@/lib/public-api/http";
import { apiKeyInput } from "@/lib/public-api/shared";

export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const adminOf = async (request: Request) => { const session = await auth.api.getSession({ headers: request.headers }); return session && (session.user as { role?: string }).role === "admin" ? session.user : null; };
const refused = () => NextResponse.json({ error: "Acces rezervat administratorilor." }, { status: 403, headers });
const sameOrigin = (request: Request) => validCollectionOrigin(request, process.env.NODE_ENV === "production" ? process.env.BETTER_AUTH_URL : undefined);

/** The keys with their traffic in short; `?trafic=<id>`: one key's traffic by day and endpoint. */
export async function GET(request: Request) {
  if (!await adminOf(request)) return refused();
  const id = new URL(request.url).searchParams.get("trafic");
  if (id !== null && !UUID.test(id)) return NextResponse.json({ error: "Cheie invalidă." }, { status: 400, headers });
  try { return NextResponse.json(id ? { usage: await apiKeyStore().usage(id) } : { keys: await apiKeyStore().list() }, { headers }); }
  catch { return NextResponse.json({ error: "Cheile nu pot fi citite acum. Încearcă din nou." }, { status: 503, headers }); }
}

/** A new key. The answer carries the key itself, once: it is stored nowhere. */
export async function POST(request: Request) {
  const admin = await adminOf(request);
  if (!admin) return refused();
  if (!sameOrigin(request)) return NextResponse.json({ error: "Origine neacceptată." }, { status: 403, headers });
  const input = apiKeyInput(await request.json().catch(() => null));
  if ("error" in input) return NextResponse.json(input, { status: 400, headers });
  try {
    const store = apiKeyStore(), made = await store.create(input, admin.id);
    return NextResponse.json({ key: made.key, id: made.id, keys: await store.list() }, { headers });
  } catch { return NextResponse.json({ error: "Cheia nu a putut fi creată. Reîncearcă." }, { status: 503, headers }); }
}

/** A change of name, contact, limits or expiry, or `revoke: true`, which is final. Either takes effect at the key's next request. */
export async function PATCH(request: Request) {
  if (!await adminOf(request)) return refused();
  if (!sameOrigin(request)) return NextResponse.json({ error: "Origine neacceptată." }, { status: 403, headers });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const id = typeof body?.id === "string" && UUID.test(body.id) ? body.id : null;
  if (!id) return NextResponse.json({ error: "Cheie invalidă." }, { status: 400, headers });
  try {
    const store = apiKeyStore();
    if (body!.revoke === true) { if (!await store.revoke(id)) return NextResponse.json({ error: "Cheia nu mai există." }, { status: 404, headers }); }
    else {
      const input = apiKeyInput(body);
      if ("error" in input) return NextResponse.json(input, { status: 400, headers });
      if (!await store.update(id, input)) return NextResponse.json({ error: "Cheia nu mai există." }, { status: 404, headers });
    }
    forgetApiCallers();
    return NextResponse.json({ keys: await store.list() }, { headers });
  } catch { return NextResponse.json({ error: "Schimbarea nu a putut fi confirmată. Reîncearcă." }, { status: 503, headers }); }
}
