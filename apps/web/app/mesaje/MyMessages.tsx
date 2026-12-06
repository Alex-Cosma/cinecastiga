"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Ghost, G } from "@/components/ghost/Ghost";
import { FEEDBACK_CATEGORIES, FEEDBACK_STATUS_AUTHOR, feedbackClosed, ticketLink, ticketRef, type FeedbackTicket } from "@/lib/feedback-shared";
import { fetchMyTickets, forgetTicket, localTickets, markSeen, rememberTicket, type LocalTicket } from "@/components/feedback/tickets";

const day = (iso: string) => new Date(iso).toLocaleDateString("ro-RO", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Bucharest" });

/** The author's tickets, newest first; see page.tsx. */
export default function MyMessages() {
  const [items, setItems] = useState<FeedbackTicket[] | null>(null), [account, setAccount] = useState(false), [failed, setFailed] = useState(false);
  const [local, setLocal] = useState<LocalTicket[]>([]);
  // The private link that brought the reader here: its ticket was added to this browser, or its tail is not whole.
  const [arrived, setArrived] = useState<"added" | "broken" | null>(null);
  const [copied, setCopied] = useState<string | null>(null), [asking, setAsking] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    request.current?.abort();
    const ac = new AbortController(); request.current = ac;
    setFailed(false);
    const result = await fetchMyTickets(ac.signal);
    if (ac.signal.aborted) return;
    if (!result) { setFailed(true); return; }
    // Read means seen: the button's dot goes out.
    markSeen(result.items);
    setItems(result.items); setAccount(result.account); setLocal(localTickets());
  }, []);

  useEffect(() => {
    // The tail after # never reached the server; it is the ticket's key.
    if (window.location.hash.length > 1) {
      const ref = ticketRef(window.location.hash);
      if (ref) { rememberTicket(ref); setArrived("added"); } else setArrived("broken");
    }
    void load();
    return () => request.current?.abort();
  }, [load]);

  async function copy(ticket: LocalTicket) {
    try { await navigator.clipboard.writeText(ticketLink(window.location.origin, ticket)); setCopied(ticket.id); }
    catch { setCopied(null); }
  }
  function forget(id: string) {
    forgetTicket(id); setAsking(null); setLocal(localTickets());
    setItems((now) => now?.filter((t) => t.id !== id || t.by === "account") ?? now);
  }

  if (failed) return <div className="msg-note" role="alert"><p>Mesajele nu pot fi citite acum.</p><button type="button" className="msg-button" onClick={() => void load()}>Reîncearcă</button></div>;
  if (!items) return <Ghost name="mesaje" label="Se încarcă mesajele…" wait="client" className="msg-list">
    <G.Rows n={2} as="article" className="msg-ticket" cells={() => <><p><G.Line w="30%" /></p><p><G.Line w="88%" /><G.Line w="56%" /></p></>} />
  </Ghost>;

  const keys = new Map(local.map((t) => [t.id, t]));
  // A key this browser holds whose ticket the server no longer has: the administrator removed it.
  const gone = local.filter((t) => !items.some((item) => item.id === t.id));
  return <>
    {arrived === "broken" && <p className="msg-note" role="status">Linkul nu e întreg: îi lipsește o parte din coadă. Copiază-l din nou, cu totul.</p>}
    {items.length === 0 && gone.length === 0 && <p className="msg-empty">Niciun mesaj trimis din acest browser{account ? " sau din contul tău" : ""}. Dacă ai un link privat, deschide-l și mesajul apare aici.</p>}
    <div className="msg-list">
      {items.map((t) => {
        const own = keys.get(t.id), closed = feedbackClosed(t.status);
        return <article className="msg-ticket" key={t.id}>
          <header className="msg-head">
            <span className={`msg-state is-${t.status}`}>{FEEDBACK_STATUS_AUTHOR[t.status]}</span>
            <strong>{FEEDBACK_CATEGORIES[t.category]}</strong>
            <time dateTime={t.createdAt}>{day(t.createdAt)}</time>
          </header>
          <p className="msg-text">{t.message}</p>
          {t.sourcePath && <p className="msg-source">Pagina: <Link href={t.sourcePath}>{t.sourcePath}</Link></p>}
          {t.reply
            ? <div className="msg-reply"><h2>Răspuns{t.updatedAt ? <> · <time dateTime={t.updatedAt}>{day(t.updatedAt)}</time></> : null}</h2><p>{t.reply}</p></div>
            : <p className="msg-waiting">{closed ? "Închis fără un răspuns scris." : "Încă fără răspuns."}</p>}
          <div className="msg-tools">
            {own && <button type="button" className="msg-link" onClick={() => void copy(own)}>{copied === t.id ? "Link copiat" : "Copiază linkul privat"}</button>}
            {t.by === "account" && <span>Legat de contul tău</span>}
            {own && t.by !== "account" && (asking === t.id
              ? <span className="msg-ask" role="group" aria-label="Confirmă scoaterea">Fără link nu îl mai poți deschide. <button type="button" className="msg-link" onClick={() => forget(t.id)}>Scoate</button> <button type="button" className="msg-link" onClick={() => setAsking(null)}>Păstrează</button></span>
              : <button type="button" className="msg-link" onClick={() => setAsking(t.id)}>Scoate din acest browser</button>)}
          </div>
        </article>;
      })}
      {gone.map((t) => <article className="msg-ticket msg-gone" key={t.id}>
        <p>Un mesaj trimis din acest browser nu mai există: a fost șters.</p>
        <button type="button" className="msg-link" onClick={() => forget(t.id)}>Scoate din listă</button>
      </article>)}
    </div>
    {(items.length > 0 || gone.length > 0) && <p className="msg-foot">Lista ține de acest browser{account ? " și de contul tău" : ""}. Pe alt dispozitiv, deschide linkul privat al mesajului.</p>}
  </>;
}
