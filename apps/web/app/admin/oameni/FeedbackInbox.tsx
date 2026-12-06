"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { FEEDBACK_CATEGORIES, FEEDBACK_STATUSES, feedbackClosed, type FeedbackEntry, type FeedbackFilter, type FeedbackMail, type FeedbackPage, type FeedbackStatus } from "@/lib/feedback-shared";
import { FloatStatus } from "@/components/ghost/client";
import { Ghost, G } from "@/components/ghost/Ghost";
import { Flash } from "./controls";

/** How a read shows: the first one as a ghost, a page or „Reîncarcă” over the dimmed list, a return to the window quietly. */
type Read = "first" | "shown" | "quiet";

/** The last page read, in memory only: an account command's redirect mounts the page anew, and the list then stays in
 *  place (refreshed quietly) instead of a ghost that would move the accounts under it. */
let lastRead: FeedbackPage | null = null;

/** What saving an answer says, by what happened to the author's notice. */
const SAVED: Record<FeedbackMail, string> = {
  none: "Salvat.", sent: "Salvat. Autorul a fost anunțat pe e-mail.",
  failed: "Salvat, dar e-mailul nu a plecat. Apasă „Retrimite anunțul”.",
  unavailable: "Salvat. Serverul acesta nu trimite e-mailuri; anunțul rămâne de trimis.",
};
/** Who reads the answer, said under its box. */
const reader = (item: FeedbackEntry) => !item.reachable ? "Trimis înainte de tichete: autorul nu vede răspunsul."
  : item.wantsEmail ? "Autorul primește un e-mail și vede răspunsul în „Mesajele mele”."
  : `Autorul${item.account ? ` (contul ${item.account})` : ""} vede răspunsul în „Mesajele mele”.`;

/**
 * Mesaje, the first half of Oameni (owner, 7 November 2026): the visitors' messages, newest first, ten a page. Each
 * is a ticket (owner, 6 December 2026): a state and an answer only its author reads; the list opens on the ones
 * still waiting.
 */
export default function FeedbackInbox() {
  const [data,setData] = useState<FeedbackPage | null>(lastRead), [reading,setReading] = useState<Read | null>(lastRead ? "quiet" : "first"), [error,setError] = useState("");
  const [notice,setNotice] = useState<{ text:string; n:number } | null>(null);
  const [confirm,setConfirm] = useState<string | null>(null), [deleting,setDeleting] = useState<string | null>(null);
  const [filter,setFilter] = useState<FeedbackFilter>(lastRead?.filter ?? "open"), shown = useRef<FeedbackFilter>(lastRead?.filter ?? "open");
  // What the administrator is writing, by ticket, until it is saved.
  const [drafts,setDrafts] = useState<Record<string,{ status:FeedbackStatus; reply:string }>>({}), [saving,setSaving] = useState<string | null>(null);
  const saveRequest = useRef<AbortController | null>(null);
  const request = useRef<AbortController | null>(null), deletion = useRef<AbortController | null>(null), pendingDelete = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null), page = useRef(lastRead?.page ?? 1), asking = useRef(false);
  asking.current = confirm !== null || deleting !== null || saving !== null || Object.keys(drafts).length > 0;
  const load = useCallback(async (to=1, how:Read="shown") => {
    request.current?.abort(); const controller = new AbortController(); request.current=controller;
    setReading(how); if(how!=="quiet") { setError(""); setConfirm(null); }
    try {
      const response=await fetch(`/api/admin/feedback?page=${to}${shown.current==="open" ? "&stare=deschise" : ""}`,{ signal:controller.signal,cache:"no-store" });
      const result=await response.json(); if(!response.ok) throw new Error(result.error || "Mesajele nu pot fi citite acum.");
      if(controller.signal.aborted) return;
      setData(result); setError(""); page.current=result.page; lastRead=result;
    }
    catch(e) { if(!controller.signal.aborted) setError(e instanceof Error && e.message ? e.message : "Mesajele nu pot fi citite acum."); }
    finally { if(!controller.signal.aborted) setReading(null); }
  },[]);
  useEffect(() => {
    void load(page.current,lastRead ? "quiet" : "first");
    // Back in the window: the newest messages, without dimming the list (never while a deletion is being asked).
    const back = () => { if(!asking.current && !document.hidden) void load(page.current,"quiet"); };
    window.addEventListener("focus",back);
    return () => { window.removeEventListener("focus",back); request.current?.abort(); deletion.current?.abort(); saveRequest.current?.abort(); };
  },[load]);
  async function remove(id:string) {
    if(pendingDelete.current) return; pendingDelete.current=true; setDeleting(id); setError("");
    const controller=new AbortController(); deletion.current=controller;
    try {
      const response=await fetch(`/api/admin/feedback?id=${encodeURIComponent(id)}`,{ method:"DELETE",signal:controller.signal });
      const result=await response.json(); if(!response.ok) throw new Error(result.error || "Mesajul nu a putut fi șters.");
      if(controller.signal.aborted) return;
      setConfirm(null); setNotice(n => ({ text:"Mesajul a fost șters.", n:(n?.n ?? 0)+1 })); await load(data?.page ?? 1); heading.current?.focus();
    } catch(e) { if(!controller.signal.aborted) setError(e instanceof Error && e.message ? e.message : "Ștergerea nu a putut fi confirmată."); }
    finally { pendingDelete.current=false; if(!controller.signal.aborted) setDeleting(null); }
  }
  const draftOf = (item:FeedbackEntry) => drafts[item.id] ?? { status:item.status,reply:item.reply ?? "" };
  const changed = (item:FeedbackEntry) => { const d=draftOf(item); return d.status!==item.status || d.reply.trim()!==(item.reply ?? ""); };
  const write = (item:FeedbackEntry, patch:Partial<{ status:FeedbackStatus; reply:string }>) => setDrafts(all => ({ ...all,[item.id]:{ ...draftOf(item),...patch } }));
  function choose(next:FeedbackFilter) { if(next===shown.current) return; shown.current=next; setFilter(next); setDrafts({}); void load(1); }
  async function save(item:FeedbackEntry) {
    if(saving) return; setSaving(item.id); setError("");
    const controller=new AbortController(); saveRequest.current=controller; const d=draftOf(item);
    try {
      const response=await fetch("/api/admin/feedback",{ method:"PATCH",headers:{ "Content-Type":"application/json" },signal:controller.signal,body:JSON.stringify({ id:item.id,status:d.status,reply:d.reply }) });
      const result=await response.json() as { ok?:boolean; error?:string; mail?:FeedbackMail; entry?:FeedbackEntry };
      if(!response.ok || !result.entry) throw new Error(result.error || "Răspunsul nu a putut fi salvat.");
      if(controller.signal.aborted) return;
      const entry=result.entry;
      setDrafts(all => { const rest={ ...all }; delete rest[item.id]; return rest; });
      setData(now => { const next=now ? { ...now,items:now.items.map(x => x.id===entry.id ? entry : x) } : now; lastRead=next; return next; });
      setNotice(n => ({ text:SAVED[result.mail ?? "none"], n:(n?.n ?? 0)+1 }));
      // A ticket that left „Deschise” (or came back) changes the list and its counts.
      if(feedbackClosed(entry.status)!==feedbackClosed(item.status)) void load(page.current,"quiet");
    } catch(e) { if(!controller.signal.aborted) setError(e instanceof Error && e.message ? e.message : "Răspunsul nu a putut fi salvat."); }
    finally { if(!controller.signal.aborted) setSaving(null); }
  }
  const busy = reading==="first" || reading==="shown";
  return <section className="people-section feedback-inbox" aria-labelledby="mesaje-titlu">
    <div className="people-heading">
      <h2 id="mesaje-titlu" ref={heading} tabIndex={-1}>Mesaje</h2>
      {data && <div className="feedback-filter" role="group" aria-label="Ce mesaje se văd">
        <button type="button" aria-pressed={filter==="open"} disabled={busy} onClick={() => choose("open")}>Deschise · {data.open}</button>
        <button type="button" aria-pressed={filter==="all"} disabled={busy} onClick={() => choose("all")}>Toate</button>
      </div>}
      <button type="button" className="text-button people-reload" disabled={busy || !!deleting} onClick={() => void load(data?.page ?? 1)}>Reîncarcă</button>
    </div>
    <p className="section-description">Le văd doar administratorii. Răspunsul îl vede doar autorul.</p>
    <Flash text={notice?.text ?? null} rev={notice?.n ?? 0} />
    {error && <div className="people-alert feedback-inbox-error" role="alert"><p>{error}</p><button type="button" className="text-button" disabled={busy || !!deleting} onClick={() => void load(data?.page ?? 1)}>Reîncearcă</button></div>}
    {!data && reading==="first" ? <Ghost name="feedback" label="Se încarcă mesajele…" wait="client" className="feedback-entries">
      <G.Rows n={2} as="article" className="feedback-entry" cells={() => <>
        <div className="feedback-entry-head"><G.Line w="24%" /></div>
        <p className="feedback-preview"><G.Line w="92%" /><G.Line w="64%" /></p>
      </>} />
    </Ghost> : <div className={`feedback-entries${reading==="shown" ? " g-stale" : ""}`} aria-busy={reading==="shown" || undefined} inert={reading==="shown"}>
      {data?.items.map(item => <article className="feedback-entry" key={item.id}>
        <div className="feedback-entry-head"><span><span className={`feedback-state is-${item.status}`}>{FEEDBACK_STATUSES[item.status]}</span> <strong>{FEEDBACK_CATEGORIES[item.category]}</strong></span><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString("ro-RO",{ dateStyle:"medium",timeStyle:"short",timeZone:"Europe/Bucharest" })}</time></div>
        <details><summary><span className="feedback-preview">{item.message.slice(0,180)}{item.message.length>180 ? "…" : ""}</span><span className="feedback-read">Citește mesajul</span><span className="feedback-close-message">Închide mesajul</span></summary><p className="feedback-message">{item.message}</p></details>
        <form className="feedback-answer" onSubmit={event => { event.preventDefault(); void save(item); }} aria-busy={saving===item.id || undefined}>
          <label>Stare<select value={draftOf(item).status} disabled={saving===item.id} onChange={event => write(item,{ status:event.target.value as FeedbackStatus })}>{Object.entries(FEEDBACK_STATUSES).map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label className="feedback-answer-text">Răspuns<textarea rows={3} maxLength={3000} value={draftOf(item).reply} disabled={saving===item.id} onChange={event => write(item,{ reply:event.target.value })} placeholder="Ce ai verificat și ce s-a schimbat." /></label>
          <div className="feedback-answer-foot"><span>{reader(item)}</span><button type="submit" className="button" disabled={saving!==null || !!deleting || !(changed(item) || item.mailPending)}>{saving===item.id ? "Se salvează…" : item.mailPending && !changed(item) ? "Retrimite anunțul" : "Salvează"}</button></div>
        </form>
        <div className="feedback-entry-actions">{item.sourcePath ? <Link href={item.sourcePath} target="_blank" rel="noopener noreferrer">Deschide pagina <span>{item.sourcePath}</span></Link> : <span>Fără pagină atașată</span>}<button type="button" className="button feedback-delete" disabled={!!deleting} aria-expanded={confirm===item.id} onClick={() => setConfirm(confirm===item.id ? null : item.id)}>Șterge</button></div>
        {confirm===item.id && <div className="feedback-delete-confirm" role="group" aria-label="Confirmă ștergerea"><p>Ștergi definitiv acest mesaj? Acțiunea nu poate fi anulată.</p><div><button type="button" className="button" disabled={!!deleting} onClick={() => setConfirm(null)}>Păstrează mesajul</button><button type="button" className="button people-danger" disabled={!!deleting} onClick={() => void remove(item.id)}>{deleting===item.id ? "Se șterge…" : "Șterge definitiv"}</button></div></div>}
      </article>)}
      {data?.total===0 && <p className="feedback-empty">{filter==="open" ? "Niciun mesaj deschis." : "Niciun mesaj încă. Problemele semnalate de vizitatori apar aici, cele noi primele."}</p>}
    </div>}
    {reading==="shown" && <FloatStatus>Se încarcă mesajele…</FloatStatus>}
    {data && data.pages>1 && <nav className="queue-pagination" aria-label="Paginile mesajelor">
      <span>{(data.page-1)*10+1}–{Math.min(data.page*10,data.total)} din {data.total}</span>
      <button type="button" className="button" disabled={busy || !!deleting || data.page<=1} onClick={() => void load(data.page-1)}>Înapoi</button>
      <button type="button" className="button" disabled={busy || !!deleting || data.page>=data.pages} onClick={() => void load(data.page+1)}>Următoarele</button>
    </nav>}
  </section>;
}
