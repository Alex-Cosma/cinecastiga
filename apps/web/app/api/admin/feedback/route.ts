import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { validCollectionOrigin } from "@/lib/admin/collection-origin";
import { DECLINE_NEEDS_REASON, feedbackAnswerInput, feedbackIdValid, type FeedbackMail } from "@/lib/feedback-shared";
import { feedbackBody } from "@/lib/feedback-http";
import { feedbackStore, FeedbackReasonError } from "@/lib/feedback";
import { deliverFeedbackNotice } from "@/lib/feedback-notice";
import { sendPlainMail } from "@/lib/mail";
export const runtime = "nodejs";
const headers = { "Cache-Control":"private, no-store" };
async function isAdmin(request:Request) { const session = await auth.api.getSession({ headers:request.headers }); return session && (session.user as { role?:string }).role === "admin"; }
export async function GET(request:Request) {
  if (!await isAdmin(request)) return NextResponse.json({ error:"Acces rezervat administratorilor." },{ status:403,headers });
  const page = new URL(request.url).searchParams.get("page") ?? "1";
  if (!/^[1-9]\d{0,5}$/.test(page)) return NextResponse.json({ error:"Pagină invalidă." },{ status:400,headers });
  // „deschise”: the tickets still waiting (new or being worked on); anything else lists them all.
  const filter = new URL(request.url).searchParams.get("stare") === "deschise" ? "open" : "all";
  try { return NextResponse.json(await feedbackStore().list(Number(page),filter),{ headers }); }
  catch { return NextResponse.json({ error:"Mesajele nu pot fi citite acum. Încearcă din nou." },{ status:503,headers }); }
}
export async function DELETE(request:Request) {
  if (!await isAdmin(request)) return NextResponse.json({ error:"Acces rezervat administratorilor." },{ status:403,headers });
  if (!validCollectionOrigin(request,process.env.NODE_ENV === "production" ? process.env.BETTER_AUTH_URL : undefined)) return NextResponse.json({ error:"Origine neacceptată." },{ status:403,headers });
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!feedbackIdValid(id)) return NextResponse.json({ error:"Mesaj invalid." },{ status:400,headers });
  try { await feedbackStore().remove(id); return NextResponse.json({ ok:true },{ headers }); }
  catch { return NextResponse.json({ error:"Ștergerea nu a putut fi confirmată. Reîncearcă." },{ status:503,headers }); }
}
/**
 * The administrator's step on one ticket (owner, 6 December 2026): a state and, optionally, one more answer in its
 * conversation (19 December 2026). When the author left an address and
 * there is something new to tell, one notice leaves; `mail` says what happened to it, so a notice that did not leave
 * is seen and can be sent by saving again. The address is erased once a closed ticket's notice has left.
 */
export async function PATCH(request:Request) {
  if (!await isAdmin(request)) return NextResponse.json({ error:"Acces rezervat administratorilor." },{ status:403,headers });
  if (!validCollectionOrigin(request,process.env.NODE_ENV === "production" ? process.env.BETTER_AUTH_URL : undefined)) return NextResponse.json({ error:"Origine neacceptată." },{ status:403,headers });
  let body:unknown;
  try { body = await feedbackBody(request); } catch { return NextResponse.json({ error:"Răspuns invalid sau prea lung." },{ status:400,headers }); }
  const input = feedbackAnswerInput(body);
  if ("error" in input) return NextResponse.json(input,{ status:400,headers });
  try {
    const store = feedbackStore(), saved = await store.answer(input);
    if (!saved) return NextResponse.json({ error:"Mesajul nu mai există." },{ status:404,headers });
    let mail:FeedbackMail = "none", entry = saved.entry;
    if (saved.due) {
      mail = await deliverFeedbackNotice(saved.due.email,saved.due,sendPlainMail);
      // The notice left; a mark that fails must not turn the saved answer into an error.
      if (mail === "sent") { try { await store.notified(saved.due); } catch { /* the next save tells it again */ } entry = { ...entry,mailPending:false,wantsEmail:entry.status === "new" || entry.status === "working" }; }
    }
    return NextResponse.json({ ok:true,mail,entry },{ headers });
  } catch (e) {
    if (e instanceof FeedbackReasonError) return NextResponse.json({ error:DECLINE_NEEDS_REASON },{ status:400,headers });
    return NextResponse.json({ error:"Răspunsul nu a putut fi salvat. Reîncearcă." },{ status:503,headers });
  }
}
