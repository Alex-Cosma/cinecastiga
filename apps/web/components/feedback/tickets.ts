import { MAX_TICKET_REFS, feedbackClosed, feedbackIdValid, feedbackKeyValid, type FeedbackTicket, type TicketRef } from "../../lib/feedback-shared";

/**
 * The tickets this browser knows (owner, 6 December 2026): for each message sent from it, or opened through its
 * private link, the key that lets its author read the answer. They live in the browser's own storage and go to the
 * server only in a request's body, when the answers are asked for. `done`: closed and its answer seen, so nothing is
 * left to ask about it in the background. Storage can be refused (a private window): everything here then reads empty.
 */
export interface LocalTicket extends TicketRef { done?: boolean }

const TICKETS = "cc_feedback_tickets", SEEN = "cc_feedback_seen";
/** Told to the page when the list or what was seen changes, so the button's number follows. */
export const TICKETS_CHANGED = "cc-feedback-change";
/**
 * Asks the feedback window to open for a new message; `about` names the author's earlier ticket it follows („Scrie
 * din nou despre asta”), with the key that proves it is theirs when this browser holds one.
 */
export const FEEDBACK_WRITE = "cc-feedback-write";
export interface WriteAbout { id: string; key: string | null; at: string }
export function writeFeedback(about: WriteAbout | null = null) {
  window.dispatchEvent(new CustomEvent<WriteAbout | null>(FEEDBACK_WRITE, { detail: about }));
}

/** How many tickets the account holds, as the last answer of the server said: an author known only by the account has
 *  messages too, though this browser keeps no key (the footer's link reads it). */
let accountTickets = 0;
export function noteAccountTickets(count: number) {
  if (count === accountTickets) return;
  accountTickets = count;
  try { window.dispatchEvent(new Event(TICKETS_CHANGED)); } catch { /* no window */ }
}
export const hasTickets = () => accountTickets > 0 || localTickets().length > 0;

function read<T>(name: string, fallback: T): T {
  try { const raw = localStorage.getItem(name); return raw ? JSON.parse(raw) as T : fallback; } catch { return fallback; }
}
function write(name: string, value: unknown) {
  try { localStorage.setItem(name, JSON.stringify(value)); } catch { /* storage refused: the private link still works */ }
  try { window.dispatchEvent(new Event(TICKETS_CHANGED)); } catch { /* no window */ }
}

export function localTickets(): LocalTicket[] {
  const raw = read<unknown>(TICKETS, []);
  return Array.isArray(raw) ? raw.filter((t): t is LocalTicket => !!t && typeof t === "object" && feedbackIdValid(String((t as LocalTicket).id)) && feedbackKeyValid(String((t as LocalTicket).key))).slice(0, MAX_TICKET_REFS) : [];
}

/** Newest first; the list holds as many as one request may ask about. */
export function rememberTicket(ref: TicketRef) {
  write(TICKETS, [{ id: ref.id, key: ref.key }, ...localTickets().filter((t) => t.id !== ref.id)].slice(0, MAX_TICKET_REFS));
}
export function forgetTicket(id: string) {
  write(TICKETS, localTickets().filter((t) => t.id !== id));
}

const seen = () => { const raw = read<unknown>(SEEN, {}); return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, string> : {}; };
/** The tickets with an answer or a state the author has not looked at yet. A ticket nobody touched has nothing to see. */
export const unseenIds = (tickets: FeedbackTicket[]): Set<string> => { const s = seen(); return new Set(tickets.filter((t) => t.updatedAt !== null && s[t.id] !== t.updatedAt).map((t) => t.id)); };
export const unseenTickets = (tickets: FeedbackTicket[]) => unseenIds(tickets).size;

/**
 * What the feedback button counts (owner, 6 December 2026): `live`, the author's tickets that still matter — the open
 * ones and the closed ones whose answer was not read yet, so the number stays until everything was seen; `news`, how
 * many of them carry something unread.
 */
export function ticketCounts(tickets: FeedbackTicket[]): { live: number; news: number } {
  const s = seen(), unread = (t: FeedbackTicket) => t.updatedAt !== null && s[t.id] !== t.updatedAt;
  return { live: tickets.filter((t) => !feedbackClosed(t.status) || unread(t)).length, news: tickets.filter(unread).length };
}

/** The author looked at these: their answers are no longer new, and closed ones are not asked about again. */
export function markSeen(tickets: FeedbackTicket[]) {
  const s = seen(), ids = new Set(tickets.map((t) => t.id));
  for (const t of tickets) if (t.updatedAt !== null) s[t.id] = t.updatedAt;
  // Only tickets still listed keep their mark, so the record does not grow for ever.
  const known = new Set([...ids, ...localTickets().map((t) => t.id)]);
  write(SEEN, Object.fromEntries(Object.entries(s).filter(([id]) => known.has(id))));
  const closed = new Set(tickets.filter((t) => feedbackClosed(t.status)).map((t) => t.id));
  write(TICKETS, localTickets().map((t) => ids.has(t.id) ? { id: t.id, key: t.key, ...(closed.has(t.id) ? { done: true } : {}) } : t));
}

/** A new key: 24 random bytes as base64url (32 characters). */
export function newTicketKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
}

/**
 * The author's tickets as the server has them; `null` when they could not be read. `also`: a key not kept yet (a
 * private link just opened), asked about with the others so it is kept only if it leads to a message.
 */
export async function fetchMyTickets(signal?: AbortSignal, also: TicketRef | null = null): Promise<{ items: FeedbackTicket[]; account: boolean } | null> {
  try {
    const refs = [...(also ? [also] : []), ...localTickets().filter((t) => t.id !== also?.id).map(({ id, key }) => ({ id, key }))].slice(0, MAX_TICKET_REFS);
    const response = await fetch("/api/feedback/mine", { method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", ...(signal ? { signal } : {}),
      body: JSON.stringify({ tickets: refs }) });
    if (!response.ok) return null;
    const data = await response.json() as { items?: FeedbackTicket[]; account?: boolean };
    if (!Array.isArray(data.items)) return null;
    noteAccountTickets(data.items.filter((t) => t.by === "account").length);
    return { items: data.items, account: data.account === true };
  } catch { return null; }
}

/**
 * The author's answer in a ticket's conversation (owner, 19 December 2026). `key`: this browser's key for the ticket,
 * or none for a ticket known by the account. Says what went wrong in words the page can show.
 */
export async function sendReply(id: string, key: string | null, message: string, signal?: AbortSignal): Promise<{ ok: true } | { error: string }> {
  try {
    const response = await fetch("/api/feedback/reply", { method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", ...(signal ? { signal } : {}),
      body: JSON.stringify({ id, key, message }) });
    if (response.ok) return { ok: true };
    const data = await response.json().catch(() => null) as { error?: string } | null;
    return { error: data?.error || "Răspunsul nu a putut fi trimis. Încearcă din nou." };
  } catch { return { error: "Răspunsul nu a putut fi trimis. Verifică legătura și încearcă din nou." }; }
}
