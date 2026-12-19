import { FEEDBACK_STATUS_AUTHOR, feedbackClosed, ticketLink, type FeedbackMail, type FeedbackStatus } from "./feedback-shared";

/** What the notice tells about: the administrator's latest answer, and the author's key when the ticket has one. */
export interface NoticeTicket { id:string; key:string | null; status:FeedbackStatus; reply:string | null; createdAt:string }

/** The site's address for links in mail: deployment configuration only, never a request header. */
export function noticeOrigin(env:Readonly<Record<string,string | undefined>> = process.env):string | null {
  try {
    const url = new URL(env["BETTER_AUTH_URL"] ?? "");
    return url.protocol === "https:" || ["localhost","127.0.0.1","[::1]"].includes(url.hostname) ? url.origin : null;
  } catch { return null; }
}

const day = (iso:string) => new Date(iso).toLocaleDateString("ro-RO",{ day:"numeric",month:"long",year:"numeric",timeZone:"Europe/Bucharest" });

/**
 * The one mail a ticket's author can ask for (owner, 6 December 2026): that an answer exists, the answer itself and
 * the private link. It says what happens to the address: erased when the ticket is closed.
 */
export function feedbackNotice(ticket:NoticeTicket, origin:string):{ subject:string; text:string } {
  const closed = feedbackClosed(ticket.status);
  const link = ticket.key ? ticketLink(origin,{ id:ticket.id,key:ticket.key }) : `${origin}/mesaje`;
  const lines = [
    "Salut,",
    "",
    `${ticket.reply ? "Am răspuns la mesajul" : "Am închis mesajul"} pe care l-ai trimis prin butonul „Feedback” de pe cinecastiga.ro, în ${day(ticket.createdAt)}.`,
    "",
    `Stare: ${FEEDBACK_STATUS_AUTHOR[ticket.status].toLowerCase()}`,
    ...(ticket.reply ? ["",ticket.reply] : []),
    "",
    `Conversația, unde poți și răspunde: ${link}`,
    ...(ticket.key ? ["Linkul e doar al tău: cine îl are poate citi conversația și poate răspunde în numele tău."] : []),
    "",
    closed ? "Am șters adresa ta de e-mail: a folosit doar la acest anunț." : "Îți mai scriem când închidem mesajul. Atunci ștergem și adresa ta de e-mail.",
    "",
    "cinecâștigă?",
  ];
  return { subject:`${ticket.reply ? "Răspuns la mesajul tău" : "Mesajul tău a fost închis"} — cinecâștigă?`, text:lines.join("\n") };
}

/** Sends the notice through `send` (lib/mail.ts sendPlainMail) and says what happened; never throws. */
export async function deliverFeedbackNotice(to:string, ticket:NoticeTicket, send:(to:string,subject:string,text:string) => Promise<boolean>, origin = noticeOrigin()):Promise<Exclude<FeedbackMail,"none">> {
  if (!origin) return "unavailable";
  const { subject,text } = feedbackNotice(ticket,origin);
  try { return await send(to,subject,text) ? "sent" : "unavailable"; }
  catch { return "failed"; }
}
