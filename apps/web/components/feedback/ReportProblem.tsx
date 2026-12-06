"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { FEEDBACK_CATEGORIES, feedbackEmail, feedbackSourcePath, ticketLink, type FeedbackCategory, type FeedbackTicket } from "@/lib/feedback-shared";
import { DoneCheck, useFlag } from "../motion/Done";
import { FEEDBACK_WRITE, TICKETS_CHANGED, fetchMyTickets, localTickets, newTicketKey, rememberTicket, ticketCounts, type WriteAbout } from "./tickets";
import "./feedback.css";

/**
 * The site's one way to write to its administrators. A message is a ticket (owner, 6 December 2026): its author reads
 * the state and the answer in „Mesajele mele”, through a key this browser keeps (tickets.ts); the same key is the
 * private link shown after sending. An e-mail address is optional and serves one notice. `sessionHint`: a session
 * cookie was sent, so the ticket also stands in the account.
 */
export default function ReportProblem({ sessionHint = false }: { sessionHint?: boolean }) {
  const pathname = usePathname();
  const dialog = useRef<HTMLDialogElement>(null), trigger = useRef<HTMLButtonElement>(null), request = useRef<AbortController | null>(null), pending = useRef(false);
  const heading = useId(), description = useId();
  const [category,setCategory] = useState<FeedbackCategory>("data"), [message,setMessage] = useState(""), [website,setWebsite] = useState("");
  const [sourcePath,setSourcePath] = useState<string | null>(null), [id,setId] = useState(""), [busy,setBusy] = useState(false), [sent,setSent] = useState(false), [error,setError] = useState("");
  const [key,setKey] = useState(""), [email,setEmail] = useState(""), [link,setLink] = useState("");
  // What waits for the author: `known`, this browser (or the account) has tickets; `live`, those that still matter
  // (open, or closed with an answer not read); `news`, those with something unread. The button carries `live`.
  const [known,setKnown] = useState(false), [live,setLive] = useState(0), [news,setNews] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    // `again`: the list changed while an answer was on its way, so that answer is already old.
    let items:FeedbackTicket[] = [], asking = false, again = false;
    const show = () => { const counts = ticketCounts(items); setLive(counts.live); setNews(counts.news); setKnown(localTickets().length > 0 || items.length > 0); };
    const ask = () => {
      if (asking) { again = true; return; }
      asking = true;
      void fetchMyTickets(ac.signal).then(result => {
        asking = false;
        if (result && !ac.signal.aborted) { items = result.items; show(); }
        if (again && !ac.signal.aborted) { again = false; ask(); }
      });
    };
    // The list changed (a message was sent, a link was opened) or answers were read: count again, and ask the server
    // about a ticket this page has not heard of.
    const changed = () => { show(); if (localTickets().some(t => !t.done && !items.some(item => item.id === t.id))) ask(); };
    show();
    window.addEventListener(TICKETS_CHANGED,changed);
    // Nothing is asked for a visitor without tickets, nor for tickets closed and read.
    if (sessionHint || localTickets().some(t => !t.done)) ask();
    return () => { ac.abort(); window.removeEventListener(TICKETS_CHANGED,changed); };
  }, [sessionHint]);
  // Page a kept draft was started on, when it differs from the page now attached.
  const [draftPath,setDraftPath] = useState<string | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  // The side tab (721–1359 px) steps aside while a word, a figure or a link of the page is under it (UX audit
  // Z5-31, 16 November 2026: it covered „9%”, „1 tranzacție →”, „SEAP ↗”), and is back as soon as it is clear; the
  // keyboard still reaches it. Phones have it after the footer, wide screens docked in the margin.
  const [clear, setClear] = useState(true);
  useEffect(() => {
    const fab = trigger.current;
    if (!fab) return;
    const floating = window.matchMedia("(min-width: 721px) and (max-width: 1359px)");
    const content = (el: Element) => !!el.closest("a[href],button,input,select,textarea,summary,[role=button],[tabindex]:not([tabindex='-1'])")
      || [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim() !== "");
    let frame = 0;
    const check = () => {
      frame = 0;
      if (!floating.matches || getComputedStyle(fab).position !== "fixed") { setClear(true); return; }
      const r = fab.getBoundingClientRect();
      const points: [number, number][] = [[r.left + r.width / 2, r.top + r.height / 2], [r.left + 3, r.top + 3], [r.right - 3, r.top + 3], [r.left + 3, r.bottom - 3], [r.right - 3, r.bottom - 3]];
      setClear(!points.some(([x, y]) => {
        const under = document.elementsFromPoint(x, y).find((el) => !el.closest(".feedback-dock"));
        return !!under && content(under);
      }));
    };
    const soon = () => { if (!frame) frame = requestAnimationFrame(check); };
    soon();
    window.addEventListener("scroll", soon, { passive: true });
    window.addEventListener("resize", soon);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("scroll", soon); window.removeEventListener("resize", soon); };
  }, []);
  // The author's earlier ticket this message follows („Scrie din nou despre asta” on „Mesajele mele”).
  const [about,setAbout] = useState<WriteAbout | null>(null);
  const day = (iso:string) => new Date(iso).toLocaleDateString("ro-RO",{ day:"2-digit",month:"2-digit",year:"numeric",timeZone:"Europe/Bucharest" });
  const close = () => { if (pending.current) return; dialog.current?.close(); trigger.current?.focus(); };
  function open(follow:WriteAbout | null = null) {
    // A message about an earlier one starts clean: a kept draft belongs to something else.
    const fresh = !id || sent || follow !== null || about !== null, current = feedbackSourcePath(pathname);
    if (fresh) { setId(crypto.randomUUID()); setKey(newTicketKey()); setMessage(""); setEmail(""); setCategory("data"); setWebsite(""); setLink(""); setAbout(follow); }
    // One layout instance survives client-side navigation: always attach the page open now, keep any draft,
    // and say so when the draft was started on another page.
    setDraftPath(!fresh && message.trim() && sourcePath && sourcePath !== current ? sourcePath : null);
    setSourcePath(current);
    setSent(false); setError(""); dialog.current?.showModal();
    requestAnimationFrame(() => dialog.current?.querySelector("textarea")?.focus());
  }
  async function submit(event:React.SyntheticEvent) {
    event.preventDefault(); if (pending.current) return;
    if (message.trim().length<20) { setError("Descrie problema în cel puțin 20 de caractere, ca să o putem verifica."); return; }
    const address = feedbackEmail(email);
    if (address !== null && typeof address === "object") { setError(address.error); return; }
    pending.current = true; setBusy(true); setError("");
    const controller = new AbortController(); request.current = controller;
    const timeout = setTimeout(() => controller.abort(),15000);
    try {
      const response = await fetch("/api/feedback",{ method:"POST",headers:{ "Content-Type":"application/json" },body:JSON.stringify({ id,category,message,sourcePath,website,key,...(address ? { email:address } : {}),...(about ? { about:about.id,...(about.key ? { aboutKey:about.key } : {}) } : {}) }),signal:controller.signal });
      const data = await response.json();
      if (response.status === 409) { setId(crypto.randomUUID()); setKey(newTicketKey()); throw new Error("Mesajul inițial a fost deja trimis. Apasă „Trimite” pentru a trimite modificările ca mesaj nou."); }
      if (!response.ok || !data.ok) throw new Error(data.error || "Mesajul nu a fost trimis. Încearcă din nou.");
      rememberTicket({ id,key });
      setLink(ticketLink(window.location.origin,{ id,key })); setSent(true);
      requestAnimationFrame(() => dialog.current?.querySelector<HTMLButtonElement>("[data-close]")?.focus());
    } catch (e) { setError(controller.signal.aborted ? "Trimiterea durează prea mult. Încearcă din nou; mesajul este păstrat și nu va fi duplicat." : e instanceof Error ? e.message : "Mesajul nu a fost trimis. Încearcă din nou."); }
    finally { clearTimeout(timeout); pending.current=false; setBusy(false); }
  }
  // „✓ Copiat” on the pressed button for 1.6 s (DESIGN, Motion and feedback); when copying is refused the link is
  // selected in its field, ready for the reader's own copy.
  const [copied,raiseCopied] = useFlag();
  async function copy() {
    try { await navigator.clipboard.writeText(link); raiseCopied(); }
    catch { dialog.current?.querySelector<HTMLInputElement>(".feedback-link input")?.select(); }
  }
  // „Scrie din nou despre asta” and „Scrie un mesaj” on „Mesajele mele” open this window.
  const openRef = useRef(open); openRef.current = open;
  useEffect(() => {
    const write = (event:Event) => openRef.current((event as CustomEvent<WriteAbout | null>).detail ?? null);
    window.addEventListener(FEEDBACK_WRITE,write);
    return () => window.removeEventListener(FEEDBACK_WRITE,write);
  }, []);
  const newsWords = news === 1 ? "1 răspuns nou" : `${news} răspunsuri noi`;
  const liveWords = `${live === 1 ? "1 mesaj al tău" : `${live} mesaje ale tale`}${news > 0 ? ` · ${newsWords}` : ""}`;
  // The field is invalid only while the length error is shown; network errors are not about the field.
  const invalid = Boolean(error) && message.trim().length < 20;
  // Admin is internal; the public entry point is not shown there.
  if (pathname === "/admin" || pathname?.startsWith("/admin/")) return null;
  return <>
    <aside aria-label="Feedback" className="feedback-dock">
      <button ref={trigger} type="button" className={`feedback-fab${clear ? "" : " is-yielding"}`} aria-haspopup="dialog" aria-label={`Feedback: ${live > 0 ? `${liveWords}; ` : ""}semnalează o problemă sau trimite o sugestie`} onClick={() => open()}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8.5A1.5 1.5 0 0 1 19 17h-7.2L7.5 20.2V17H5a1.5 1.5 0 0 1-1.5-1.5V7A1.5 1.5 0 0 1 5 5.5Z"/><path d="M12 8.5v3.2M12 14.4v.1"/></svg>
        <span>Feedback{live > 0 && <b className={`feedback-count${news > 0 ? " is-new" : ""}`}> ({live})</b>}</span>
      </button>
    </aside>
    <dialog ref={dialog} className="feedback-dialog" aria-labelledby={heading} aria-describedby={description} onCancel={event => { event.preventDefault(); close(); }}>
      <div className="feedback-dialog-head"><h2 id={heading}>{sent ? "Mesaj primit" : "Ce ai observat?"}</h2><button type="button" className="feedback-close" aria-label="Închide formularul" disabled={busy} onClick={close}><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="m6 6 12 12M18 6 6 18"/></svg></button></div>
      {sent ? <><p id={description} role="status">Mulțumim. Răspunsul îl vezi în <Link href="/mesaje" onClick={close}>Mesajele mele</Link>{email.trim() ? " și te anunțăm pe e-mail" : ""}.</p>
        <div className="feedback-link"><label htmlFor={`${description}-link`}>Linkul privat, pentru alt dispozitiv</label>
          <div className="feedback-link-row"><input id={`${description}-link`} readOnly value={link} onFocus={event => event.target.select()} /><button type="button" onClick={() => void copy()}>{copied ? <><DoneCheck />Copiat</> : "Copiază"}</button></div>
          <span className="d-sr-only" role="status">{copied ? "Linkul este în clipboard." : ""}</span>
          <p className="feedback-link-note">Cine are linkul poate citi mesajul.</p></div>
        <div className="feedback-form-actions"><button data-close type="button" className="feedback-primary" onClick={close}>Înapoi la explorare</button></div></> : <form noValidate onSubmit={event => void submit(event)} aria-busy={busy}>
        {/* The number on the button leads here: the author's own tickets first, then a new message. */}
        {live > 0 && <Link className={`feedback-mine-row${news > 0 ? " is-new" : ""}`} href="/mesaje" onClick={close}><span>{liveWords}</span><span>Mesajele mele <span aria-hidden="true">→</span></span></Link>}
        {about && <p className="feedback-about">Urmare la mesajul tău din {day(about.at)}. <button type="button" className="feedback-about-drop" disabled={busy} onClick={() => setAbout(null)}>Fără legătură</button></p>}
        <p id={description}>{sessionHint ? "Mesajul îl văd doar administratorii, iar răspunsul doar tu. Se leagă de contul tău." : "Fără cont sau nume. Mesajul îl văd doar administratorii, iar răspunsul doar tu."}</p>
        <label>Despre ce este vorba?<select value={category} disabled={busy} onChange={event => setCategory(event.target.value as FeedbackCategory)}>{Object.entries(FEEDBACK_CATEGORIES).map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label htmlFor={`${description}-message`}>Descrie problema</label><textarea id={`${description}-message`} required minLength={20} maxLength={3000} rows={5} value={message} disabled={busy} onChange={event => setMessage(event.target.value)} placeholder="De exemplu: instituția, contractul sau cifra și ce nu se potrivește." aria-describedby={invalid ? `${description}-hint ${description}-error` : `${description}-hint`} aria-invalid={invalid} />
        <div className="feedback-field-note" id={`${description}-hint`}><span>Cel puțin 20 de caractere. Nu include date personale în mesaj.</span><span>{message.length.toLocaleString("ro-RO")} / 3.000</span></div>
        {sourcePath && <p className="feedback-source">Pagina atașată: <code>{sourcePath}</code></p>}
        {draftPath && <p className="feedback-source feedback-source-changed">Ai început mesajul pe <code>{draftPath}</code>; se atașează pagina de acum.</p>}
        <label>E-mail (opțional)<input type="email" inputMode="email" autoComplete="email" maxLength={254} value={email} disabled={busy} onChange={event => setEmail(event.target.value)} aria-describedby={`${description}-mail`} /></label>
        <div className="feedback-field-note" id={`${description}-mail`}><span>Te anunțăm când răspundem, apoi îl ștergem.</span></div>
        <label className="feedback-trap" aria-hidden="true">Website<input name="website" tabIndex={-1} autoComplete="off" value={website} onChange={event => setWebsite(event.target.value)} /></label>
        {error && <p className="feedback-error" id={`${description}-error`} role="alert">{error}</p>}
        <div className="feedback-form-actions">{known && live === 0 && <Link className="feedback-mine" href="/mesaje" onClick={close}>Mesajele mele</Link>}<button type="button" disabled={busy} onClick={close}>Renunță</button><button type="submit" className={`feedback-primary${message.trim().length < 20 ? " is-short" : ""}`} disabled={busy}>{busy ? "Se trimite…" : "Trimite"}</button></div>
      </form>}
    </dialog>
  </>;
}
