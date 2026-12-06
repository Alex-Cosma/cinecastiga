import { NextResponse } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
import { auth } from "@/lib/auth";
import { validCollectionOrigin } from "@/lib/admin/collection-origin";
import { feedbackMineInput } from "@/lib/feedback-shared";
import { feedbackBody } from "@/lib/feedback-http";
import { feedbackStore } from "@/lib/feedback";
export const runtime = "nodejs";
const headers = { "Cache-Control":"private, no-store","X-Robots-Tag":"noindex" };

/**
 * The author's own tickets, with their state and answer (owner, 6 December 2026: only the author reads an answer).
 * The browser sends the keys it holds in the request's body, never in an address; a signed-in author also gets the
 * tickets of the account. A key that matches nothing gets nothing, and no word about why.
 */
export async function POST(request:Request) {
  if (!validCollectionOrigin(request,process.env.NODE_ENV === "production" ? process.env.BETTER_AUTH_URL : undefined)) return NextResponse.json({ error:"Pagina a expirat. Reîncarcă și încearcă din nou." },{ status:403,headers });
  let body:unknown;
  try { body = await feedbackBody(request); } catch { return NextResponse.json({ error:"Cerere invalidă." },{ status:400,headers }); }
  const refs = feedbackMineInput(body);
  if ("error" in refs) return NextResponse.json(refs,{ status:400,headers });
  try {
    let userId:string | null = null;
    if (getSessionCookie(request.headers)) try { userId = (await auth.api.getSession({ headers:request.headers }))?.user.id ?? null; } catch { /* the keys still answer */ }
    return NextResponse.json({ items:await feedbackStore().mine(refs,userId),account:userId !== null },{ headers });
  } catch { return NextResponse.json({ error:"Mesajele nu pot fi citite acum. Încearcă din nou." },{ status:503,headers }); }
}
