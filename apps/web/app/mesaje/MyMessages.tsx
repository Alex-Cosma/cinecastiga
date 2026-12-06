"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Ghost, G } from "@/components/ghost/Ghost";
import { DoneCheck, useFlag } from "@/components/motion/Done";
import { scrollToArrive } from "@/components/motion/outline";
import { FEEDBACK_CATEGORIES, FEEDBACK_STATUS_AUTHOR, feedbackClosed, ticketLink, ticketRef, type FeedbackTicket } from "@/lib/feedback-shared";
import { fetchMyTickets, forgetTicket, localTickets, markSeen, rememberTicket, unseenIds, writeFeedback, type LocalTicket } from "@/components/feedback/tickets";

/** dd.mm.yyyy, as the private space writes its dates (DESIGN.md). */
const day = (iso: string) => new Date(iso).toLocaleDateString("ro-RO", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Bucharest" });
/** What orders the list: when a ticket last moved (its answer or state), else when it was sent; newest first. */
const moment = (t: FeedbackTicket) => t.updatedAt ?? t.createdAt;

/** „Copiază linkul privat”: „✓ Copiat” on the button for 1.6 s; when copying is refused, the link itself, selected. */
function CopyLink({ ticket }: { ticket: LocalTicket }) {
  const [copied, raise] = useFlag();
  const [shown, setShown] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { if (shown) field.current?.select(); }, [shown]);
  const copy = async () => {
    const link = ticketLink(window.location.origin, ticket);
    try { await navigator.clipboard.writeText(link); setShown(null); raise(); } catch { setShown(link); }
  };
  return <>
    <button type="button" className="msg-link msg-copy" onClick={() => void copy()}>{copied ? <><DoneCheck />Copiat</> : "Copiază linkul privat"}</button>
    <span className="d-sr-only" role="status">{copied ? "Linkul privat este în clipboard." : ""}</span>
    {shown && <input ref={field} className="msg-linkfield" readOnly value={shown} aria-label="Linkul privat al mesajului" onFocus={(event) => event.target.select()} />}
  </>;
}

/** The author's tickets; see page.tsx. */
export default function MyMessages() {
  const [items, setItems] = useState<FeedbackTicket[] | null>(null), [failed, setFailed] = useState(false);
  const [local, setLocal] = useState<LocalTicket[]>([]);
  // Answers not looked at before this visit: marked on the page, though the button's number goes out at once.
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  // What a private link did: nothing to say when it worked (its ticket is outlined), a sentence when it did not.
  const [linkNote, setLinkNote] = useState<string | null>(null), [arrived, setArrived] = useState<string | null>(null);
  // Tickets taken out of this browser's list during this visit: the key is held here until the page is left, for „Anulează”.
  const [removed, setRemoved] = useState<Record<string, LocalTicket>>({});
  const request = useRef<AbortController | null>(null), list = useRef<HTMLDivElement>(null);

  const load = useCallback(async (link: string | null = null) => {
    request.current?.abort();
    const ac = new AbortController(); request.current = ac;
    setFailed(false);
    const ref = link ? ticketRef(link) : null;
    const result = await fetchMyTickets(ac.signal, ref);
    if (ac.signal.aborted) return;
    if (!result) { setFailed(true); return; }
    if (link) {
      // A key is kept only when it leads to a message; the address loses its tail either way, so a shared or
      // reloaded page does not carry it.
      if (ref && result.items.some((t) => t.id === ref.id)) { rememberTicket(ref); setArrived(ref.id); }
      else setLinkNote(ref ? "Linkul nu duce la niciun mesaj: e greșit sau mesajul a fost șters." : "Linkul nu e întreg. Copiază-l din nou, cu totul.");
      window.history.replaceState(null, "", window.location.pathname);
    }
    setFresh(unseenIds(result.items));
    // Read means seen: the button's number goes out.
    markSeen(result.items);
    setItems([...result.items].sort((a, b) => moment(b).localeCompare(moment(a)))); setLocal(localTickets());
  }, []);

  useEffect(() => {
    // The tail after # never reached the server; it is the ticket's key.
    void load(window.location.hash.length > 1 ? window.location.hash : null);
    return () => request.current?.abort();
  }, [load]);
  // Where a private link lands: its ticket, outlined once (the site's „arrived” mark).
  useEffect(() => {
    if (arrived && items) scrollToArrive(list.current?.querySelector(`[data-ticket="${arrived}"]`), { block: "center" });
  }, [arrived, items]);

  function remove(ticket: LocalTicket) {
    forgetTicket(ticket.id); setLocal(localTickets());
    setRemoved((now) => ({ ...now, [ticket.id]: ticket }));
  }
  function restore(id: string) {
    const ticket = removed[id];
    if (!ticket) return;
    rememberTicket(ticket); setLocal(localTickets());
    setRemoved((now) => { const rest = { ...now }; delete rest[id]; return rest; });
  }

  if (failed) return <div className="msg-note" role="alert"><p>Mesajele nu pot fi citite acum.</p><button type="button" className="msg-button" onClick={() => void load()}>Reîncearcă</button></div>;
  if (!items) return <Ghost name="mesaje" label="Se încarcă mesajele…" wait="client" className="msg-list">
    <G.Rows n={2} as="article" className="msg-ticket" cells={() => <><p><G.Line w="30%" /></p><p><G.Line w="88%" /><G.Line w="56%" /></p></>} />
  </Ghost>;

  const keys = new Map(local.map((t) => [t.id, t]));
  // A key this browser holds whose ticket the server no longer has: the administrator removed it.
  const gone = local.filter((t) => !items.some((item) => item.id === t.id));
  return <>
    {linkNote && <p className="msg-note" role="status">{linkNote}</p>}
    <span className="d-sr-only" role="status">{arrived ? "Mesajul din link este acum și în acest browser." : ""}</span>
    {items.length === 0 && gone.length === 0 && <div className="msg-note msg-empty"><p>Niciun mesaj aici.</p><button type="button" className="msg-button" onClick={() => writeFeedback()}>Scrie un mesaj</button></div>}
    <div className="msg-list" ref={list}>
      {items.map((t) => {
        const own = keys.get(t.id) ?? null, out = removed[t.id];
        if (out) return <div className="msg-ticket msg-gone" key={t.id} role="status">
          <p>Scos din lista acestui browser.</p>
          <button type="button" className="msg-link" autoFocus onClick={() => restore(t.id)}>Anulează</button>
        </div>;
        return <article className="msg-ticket" key={t.id} data-ticket={t.id} aria-labelledby={`msg-${t.id}`}>
          <header className="msg-head">
            <h2 id={`msg-${t.id}`}>{FEEDBACK_CATEGORIES[t.category]}</h2>
            <span className={`msg-state is-${t.status}`}><span className="d-sr-only">Stare: </span>{FEEDBACK_STATUS_AUTHOR[t.status]}</span>
            {fresh.has(t.id) && <span className="msg-new">Răspuns nou</span>}
            <time dateTime={t.createdAt}>{day(t.createdAt)}</time>
          </header>
          {t.aboutAt && <p className="msg-about">Urmare la mesajul din {day(t.aboutAt)}</p>}
          <p className="msg-text">{t.message}</p>
          {t.reply && <section className="msg-reply" aria-labelledby={`msg-r-${t.id}`}>
            <h3 id={`msg-r-${t.id}`}>Răspuns{t.updatedAt ? <> · <time dateTime={t.updatedAt}>{day(t.updatedAt)}</time></> : null}</h3>
            <p>{t.reply}</p>
          </section>}
          <div className="msg-tools">
            {(t.reply !== null || feedbackClosed(t.status)) && <button type="button" className="msg-link" onClick={() => writeFeedback({ id: t.id, key: own?.key ?? null, at: t.createdAt })}>Scrie din nou despre asta</button>}
            {t.sourcePath && <Link className="msg-link" href={t.sourcePath} title={t.sourcePath}>Pagina <span aria-hidden="true">→</span></Link>}
            {own && <CopyLink ticket={own} />}
            {own && t.by !== "account" && <button type="button" className="msg-link msg-remove" onClick={() => remove(own)}>Scoate din listă</button>}
          </div>
        </article>;
      })}
      {gone.filter((t) => !removed[t.id]).map((t) => <div className="msg-ticket msg-gone" key={t.id}>
        <p>Un mesaj din lista acestui browser nu mai există.</p>
        <button type="button" className="msg-link" onClick={() => { forgetTicket(t.id); setLocal(localTickets()); }}>Scoate din listă</button>
      </div>)}
    </div>
  </>;
}
