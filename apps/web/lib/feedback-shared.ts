export const FEEDBACK_CATEGORIES = { data:"Problemă cu datele", bug:"Ceva nu funcționează", idea:"Sugestie", other:"Altceva" } as const;
export type FeedbackCategory = keyof typeof FEEDBACK_CATEGORIES;

/** A ticket's state (owner, 5 December 2026), as the administrator names it. */
export const FEEDBACK_STATUSES = { new:"Nou", working:"În lucru", resolved:"Rezolvat", declined:"Nu schimbăm" } as const;
export type FeedbackStatus = keyof typeof FEEDBACK_STATUSES;
/** The same states, as the author reads them: a message nobody touched yet was „primit”, not „nou”. */
export const FEEDBACK_STATUS_AUTHOR: Record<FeedbackStatus, string> = { new:"Primit", working:"În lucru", resolved:"Rezolvat", declined:"Nu schimbăm" };
export const feedbackClosed = (status:FeedbackStatus) => status === "resolved" || status === "declined";

/** `about`: the author's earlier ticket this message follows, with the key that proves it is theirs (none for an account's ticket). */
export type FeedbackInput = { id:string; category:FeedbackCategory; message:string; sourcePath:string | null; key:string | null; email:string | null; about:{ id:string; key:string | null } | null };
/** One answer in a ticket's conversation (owner, 19 December 2026), after its first message: who wrote it and when. */
export type FeedbackMessage = { by:"admin" | "author"; text:string; at:string };
/** An author's answers to one ticket, at most: a conversation, not a place to write without end. */
export const MAX_AUTHOR_REPLIES = 30;
/** A ticket in the administrator's list. The author's address is never sent to the page: only whether one waits. */
export type FeedbackEntry = { id:string; category:FeedbackCategory; message:string; sourcePath:string | null; createdAt:string;
  status:FeedbackStatus; thread:FeedbackMessage[]; updatedAt:string | null;
  /** The author wrote after the administrator's last answer or change of state. */
  awaiting:boolean;
  /** Can the author read an answer at all? Messages sent before the tickets kept no key. */
  reachable:boolean; account:string | null; wantsEmail:boolean;
  /** A notice is owed: the author asked for one and the answer as it stands was not told yet. */
  mailPending:boolean;
  /** The author's earlier message this one follows: when it was sent and its first words. */
  about:{ at:string; preview:string } | null };
export type FeedbackFilter = "open" | "all";
/** `total`: the messages of the view shown; `open` and `all`: the two views' counts, whichever is shown. */
export type FeedbackPage = { items:FeedbackEntry[]; total:number; open:number; all:number; page:number; pages:number; filter:FeedbackFilter };
/** A ticket as its author reads it. `by`: known by this browser's key, or by the account. */
export type FeedbackTicket = { id:string; category:FeedbackCategory; message:string; sourcePath:string | null; createdAt:string;
  status:FeedbackStatus; thread:FeedbackMessage[]; updatedAt:string | null; by:"browser" | "account";
  /** When the earlier message this one follows was sent. */
  aboutAt:string | null };
export type TicketRef = { id:string; key:string };
/** The administrator's step: a state and, optionally, one more answer for the conversation. */
export type FeedbackAnswer = { id:string; status:FeedbackStatus; reply:string | null };
/** The author's answer in the conversation of a ticket; `key` proves the ticket is theirs (none for an account's ticket). */
export type FeedbackReply = { id:string; key:string | null; message:string };
/** What happened to the notice after an answer: nobody asked for one, it left, it could not leave, the server has no mail. */
export type FeedbackMail = "none" | "sent" | "failed" | "unavailable";

export const feedbackIdValid = (id:string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
/** 24 random bytes as base64url: the author's key, made in the browser. */
export const feedbackKeyValid = (key:string) => /^[A-Za-z0-9_-]{32}$/.test(key);
export const MAX_TICKET_REFS = 50;

/** The private link's tail, `<id>.<key>`: it stands after `#`, so it is never sent to a server or written in a log. */
export function ticketRef(raw:unknown):TicketRef | null {
  if (typeof raw !== "string") return null;
  const [id,key,...rest] = raw.replace(/^#/,"").split(".");
  return id && key && rest.length === 0 && feedbackIdValid(id) && feedbackKeyValid(key) ? { id:id.toLowerCase(),key } : null;
}
export const ticketLink = (origin:string, ref:TicketRef) => `${origin}/mesaje#${ref.id}.${ref.key}`;

/** An address for one notice. Nothing is checked beyond its shape: a wrong address only means no notice. */
export function feedbackEmail(raw:unknown):string | null | { error:string } {
  if (raw === undefined || raw === null || raw === "") return null;
  const error = { error:"Adresa de e-mail nu pare întreagă. Corecteaz-o sau las-o goală." };
  if (typeof raw !== "string") return error;
  const email = raw.trim();
  if (email === "") return null;
  return email.length <= 254 && /^[^\s@<>,;:"()[\]\\]{1,64}@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\.]{2,}$/.test(email) ? email : error;
}

/** Public paths only. Never attach investigation IDs, invitation tokens, or query strings. */
export function feedbackSourcePath(raw:unknown):string | null {
  if (typeof raw !== "string" || raw.length > 400 || !raw.startsWith("/") || raw.startsWith("//") || /[\\\s\u0000-\u001f]/.test(raw)) return null;
  const path = raw.split(/[?#]/)[0]!;
  return /^\/(?:$|(?:intreaba|cauta|domenii|harta|metodologie|supra-prag|semnale|despre|date-personale)\/?$|(?:achizitii|contracte|anunturi|semnale)\/\d+\/?$|entitati\/\d+(?:\/(?:radiografie(?:\/surse)?|comparatii|legaturi))?\/?$)/.test(path) ? path : null;
}

export const DECLINE_NEEDS_REASON = "Scrie motivul: autorul îl citește.";
const FORM_ERROR = { error:"Verifică formularul și încearcă din nou." };
const object = (raw:unknown, keys:string[]):Record<string,unknown> | null =>
  raw && typeof raw === "object" && !Array.isArray(raw) && Object.keys(raw).every(key => keys.includes(key)) ? raw as Record<string,unknown> : null;

export function feedbackInput(raw:unknown):FeedbackInput | { error:string } {
  const value = object(raw,["id","category","message","sourcePath","website","key","email","about","aboutKey"]);
  if (!value || value.website) return FORM_ERROR;
  if (typeof value.id !== "string" || !feedbackIdValid(value.id)) return { error:"Redeschide formularul și încearcă din nou." };
  if (typeof value.category !== "string" || !Object.hasOwn(FEEDBACK_CATEGORIES,value.category)) return { error:"Alege tipul problemei." };
  if (typeof value.message !== "string" || value.message.trim().length < 20 || value.message.trim().length > 3000 || value.message.includes("\0")) return { error:"Descrie problema în 20–3.000 de caractere." };
  // A page loaded before the tickets sends no key: its message is kept, as before, without a way back to the author.
  if (value.key !== undefined && value.key !== null && (typeof value.key !== "string" || !feedbackKeyValid(value.key))) return { error:"Redeschide formularul și încearcă din nou." };
  const email = feedbackEmail(value.email);
  if (email !== null && typeof email === "object") return email;
  // A tie to an earlier message is kept only in its whole form; a broken one is dropped, never an error for the sender.
  const aboutKey = typeof value.aboutKey === "string" && feedbackKeyValid(value.aboutKey) ? value.aboutKey : null;
  const about = typeof value.about === "string" && feedbackIdValid(value.about) && value.about.toLowerCase() !== value.id.toLowerCase() ? { id:value.about.toLowerCase(),key:aboutKey } : null;
  return { id:value.id.toLowerCase(), category:value.category as FeedbackCategory, message:value.message.trim(), sourcePath:feedbackSourcePath(value.sourcePath), key:typeof value.key === "string" ? value.key : null, email, about };
}

/** The keys a browser holds, asked for together (`POST /api/feedback/mine`). */
export function feedbackMineInput(raw:unknown):TicketRef[] | { error:string } {
  const value = object(raw,["tickets"]);
  if (!value || !Array.isArray(value.tickets) || value.tickets.length > MAX_TICKET_REFS) return FORM_ERROR;
  const refs:TicketRef[] = [];
  for (const item of value.tickets) {
    const ref = object(item,["id","key"]);
    if (!ref || typeof ref.id !== "string" || typeof ref.key !== "string" || !feedbackIdValid(ref.id) || !feedbackKeyValid(ref.key)) return FORM_ERROR;
    refs.push({ id:ref.id.toLowerCase(),key:ref.key });
  }
  return refs;
}

/** The administrator's step: a state and, optionally, a text that joins the conversation. A refusal needs a reason
 *  (owner, 6 December 2026): the store asks for one when the conversation has no answer yet. */
export function feedbackAnswerInput(raw:unknown):FeedbackAnswer | { error:string } {
  const value = object(raw,["id","status","reply"]);
  if (!value || typeof value.id !== "string" || !feedbackIdValid(value.id)) return { error:"Mesaj invalid." };
  if (typeof value.status !== "string" || !Object.hasOwn(FEEDBACK_STATUSES,value.status)) return { error:"Alege starea mesajului." };
  if (value.reply !== undefined && value.reply !== null && typeof value.reply !== "string") return { error:"Răspuns invalid." };
  const reply = typeof value.reply === "string" ? value.reply.trim() : "";
  if (reply.length > 3000 || reply.includes("\0")) return { error:"Răspunsul are cel mult 3.000 de caractere." };
  return { id:value.id.toLowerCase(), status:value.status as FeedbackStatus, reply:reply || null };
}

/** The author's answer in a ticket's conversation (`POST /api/feedback/reply`). */
export function feedbackReplyInput(raw:unknown):FeedbackReply | { error:string } {
  const value = object(raw,["id","key","message","website"]);
  if (!value || value.website) return FORM_ERROR;
  if (typeof value.id !== "string" || !feedbackIdValid(value.id)) return FORM_ERROR;
  if (value.key !== undefined && value.key !== null && (typeof value.key !== "string" || !feedbackKeyValid(value.key))) return FORM_ERROR;
  if (typeof value.message !== "string" || value.message.trim().length < 2 || value.message.trim().length > 3000 || value.message.includes("\0")) return { error:"Scrie răspunsul în cel mult 3.000 de caractere." };
  return { id:value.id.toLowerCase(), key:typeof value.key === "string" ? value.key : null, message:value.message.trim() };
}
