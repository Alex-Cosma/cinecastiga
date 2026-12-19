import { NextResponse } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
import { auth } from "@/lib/auth";
import { validCollectionOrigin } from "@/lib/admin/collection-origin";
import { feedbackReplyInput } from "@/lib/feedback-shared";
import { feedbackBody } from "@/lib/feedback-http";
import { feedbackClientKey, feedbackStore, FeedbackLimitError, FeedbackThreadFullError } from "@/lib/feedback";
export const runtime = "nodejs";
const headers = { "Cache-Control":"private, no-store","X-Robots-Tag":"noindex" };

/**
 * The author's answer in the conversation of a ticket (owner, 19 December 2026: a thread in both directions). The
 * ticket is proved theirs as for reading it: its key, sent in the body, or the signed-in account. It counts against
 * the same limits as a first message, and a ticket takes a bounded number of answers from its author. A key that
 * matches nothing gets „nu mai există”, and no word about why.
 */
export async function POST(request:Request) {
  const production = process.env.NODE_ENV === "production";
  if (!validCollectionOrigin(request,production ? process.env.BETTER_AUTH_URL : undefined)) return NextResponse.json({ error:"Pagina a expirat. Reîncarcă și încearcă din nou." },{ status:403,headers });
  let body:unknown;
  try { body = await feedbackBody(request); } catch (e) { return NextResponse.json({ error:"Răspuns invalid sau prea lung. Trimite cel mult 3.000 de caractere." },{ status:e instanceof Error && e.message === "size" ? 413 : 400,headers }); }
  const input = feedbackReplyInput(body);
  if ("error" in input) return NextResponse.json(input,{ status:400,headers });
  try {
    const secret = process.env.BETTER_AUTH_SECRET;
    if (!secret) throw new Error("Feedback secret unavailable");
    let userId:string | null = null;
    if (getSessionCookie(request.headers)) try { userId = (await auth.api.getSession({ headers:request.headers }))?.user.id ?? null; } catch { /* the key still proves the ticket */ }
    if (!await feedbackStore().reply(input,feedbackClientKey(request,secret,production),userId)) return NextResponse.json({ error:"Mesajul nu mai există." },{ status:404,headers });
    return NextResponse.json({ ok:true },{ status:201,headers });
  } catch (e) {
    if (e instanceof FeedbackLimitError) return NextResponse.json({ error:"Au fost trimise prea multe mesaje într-un interval scurt. Încearcă din nou mai târziu; răspunsul tău rămâne scris." },{ status:429,headers:{ ...headers,"Retry-After":"600" } });
    if (e instanceof FeedbackThreadFullError) return NextResponse.json({ error:"Conversația e prea lungă pentru încă un răspuns. Scrie un mesaj nou." },{ status:409,headers });
    return NextResponse.json({ error:"Răspunsul nu a putut fi trimis. Încearcă din nou." },{ status:503,headers });
  }
}
