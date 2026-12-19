"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { DECLINE_NEEDS_REASON, FEEDBACK_CATEGORIES, FEEDBACK_STATUSES, feedbackClosed, type FeedbackEntry, type FeedbackFilter, type FeedbackMail, type FeedbackPage, type FeedbackStatus } from "@/lib/feedback-shared";
import { FloatStatus } from "@/components/ghost/client";
import { Ghost, G } from "@/components/ghost/Ghost";
import { DoneCheck } from "@/components/motion/Done";
import { Flash } from "../oameni/controls";
import { FEEDBACK_OPEN_EVENT, when } from "../model";

/** How a read shows: the first one as a ghost, a page or „Reîncarcă” over the dimmed list, a return to the window quietly. */
type Read = "first" | "shown" | "quiet";
/** What a ticket's buttons do: send the answer and keep it open, close it either way, or open it again. */
type Act = "save" | "resolve" | "decline" | "reopen";

/** The last page read, in memory only: coming back to the tab shows the list at once, refreshed quietly. */
let lastRead: FeedbackPage | null = null;

/** Answers being written, by ticket. They stay in this browser tab's own storage until saved, so a look at „Toate”,
 *  at the message's page or at another tab of the administration does not lose them. */
const DRAFTS = "admin_feedback_drafts";
function storedDrafts(): Record<string, string> {
  try { const raw = JSON.parse(sessionStorage.getItem(DRAFTS) ?? "{}") as unknown; return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, string> : {}; } catch { return {}; }
}

/** The notice's outcome, said in the floating line: only what the button and the row do not already show. */
const MAIL: Partial<Record<FeedbackMail, string>> = { sent: "Autorul a fost anunțat pe e-mail.", unavailable: "Serverul acesta nu trimite e-mailuri: anunțul rămâne de trimis." };
/** A closed ticket leaves „Deschise”: the floating line says where it went. */
const CLOSED: Partial<Record<FeedbackStatus, string>> = { resolved: "Rezolvat.", declined: "Închis: nu schimbăm." };

/** A long message shows its first lines; „Tot mesajul” opens the rest. Its text can be selected: nothing here is a toggle but the link. */
function Message({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 220 || text.split("\n").length > 3;
  return <div className="fb-message">
    <p className={`fb-text${long && !open ? " is-cut" : ""}`}>{text}</p>
    {long && <button type="button" className="text-button fb-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Mai puțin" : "Tot mesajul"}</button>}
  </div>;
}

/**
 * Feedback (owner, 6 December 2026): the visitors' messages as tickets, in a tab of their own. A ticket is its message,
 * the conversation that followed (19 December 2026: the administrator answers as often as needed and the author can
 * answer back) and one answer box; the buttons under it say what happens („Trimite” keeps it open, „Rezolvat” and
 * „Nu schimbăm” close it), so there is no state to choose from a list. The list opens on the tickets still open. The author's
 * address never reaches this page: only whether a notice is wanted and whether one is still owed.
 */
export default function FeedbackInbox() {
  const [data, setData] = useState<FeedbackPage | null>(lastRead), [reading, setReading] = useState<Read | null>(lastRead ? "quiet" : "first"), [listError, setListError] = useState("");
  const [notice, setNotice] = useState<{ text: string; n: number } | null>(null);
  const [filter, setFilter] = useState<FeedbackFilter>(lastRead?.filter ?? "open"), shown = useRef<FeedbackFilter>(lastRead?.filter ?? "open");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [working, setWorking] = useState<{ id: string; act: Act | "delete" } | null>(null);
  // What the row itself says after a press: an error in words, or the pressed button's „✓ Salvat” for 1.6 s.
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null), [done, setDone] = useState<{ id: string; act: Act } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null), command = useRef<AbortController | null>(null);
  const page = useRef(lastRead?.page ?? 1), busyRef = useRef(false), doneTimer = useRef<number | undefined>(undefined), root = useRef<HTMLElement>(null);
  busyRef.current = working !== null || confirm !== null;

  useEffect(() => { setDrafts(storedDrafts()); }, []);
  // An answer box is one line until it holds more: it grows with its text, in every browser (no fold, no fixed height).
  useEffect(() => {
    root.current?.querySelectorAll<HTMLTextAreaElement>(".fb-answer textarea").forEach((t) => { t.style.height = "auto"; t.style.height = `${t.scrollHeight + t.offsetHeight - t.clientHeight}px`; });
  }, [data, drafts, confirm]);
  const keep = (next: Record<string, string>) => { setDrafts(next); try { sessionStorage.setItem(DRAFTS, JSON.stringify(next)); } catch { /* storage refused: the draft lives while the page does */ } };

  const load = useCallback(async (to = 1, how: Read = "shown") => {
    request.current?.abort(); const controller = new AbortController(); request.current = controller;
    setReading(how); if (how !== "quiet") { setListError(""); setConfirm(null); }
    try {
      const response = await fetch(`/api/admin/feedback?page=${to}${shown.current === "open" ? "&stare=deschise" : ""}`, { signal: controller.signal, cache: "no-store" });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || "Mesajele nu pot fi citite acum.");
      if (controller.signal.aborted) return;
      setData(result); setListError(""); page.current = result.page; lastRead = result;
      window.dispatchEvent(new CustomEvent(FEEDBACK_OPEN_EVENT, { detail: result.open }));
    }
    catch (e) { if (!controller.signal.aborted) setListError(e instanceof Error && e.message ? e.message : "Mesajele nu pot fi citite acum."); }
    finally { if (!controller.signal.aborted) setReading(null); }
  }, []);
  useEffect(() => {
    void load(page.current, lastRead ? "quiet" : "first");
    // Back in the window: the newest messages, without dimming the list (never in the middle of a command).
    const back = () => { if (!busyRef.current && !document.hidden) void load(page.current, "quiet"); };
    window.addEventListener("focus", back);
    return () => { window.removeEventListener("focus", back); request.current?.abort(); command.current?.abort(); window.clearTimeout(doneTimer.current); };
  }, [load]);

  // The box holds the next answer only: what was already said stands in the conversation above it.
  const draftOf = (item: FeedbackEntry) => drafts[item.id] ?? "";
  const changed = (item: FeedbackEntry) => draftOf(item).trim() !== "";
  const answered = (item: FeedbackEntry) => item.thread.some((m) => m.by === "admin");
  const write = (item: FeedbackEntry, text: string) => {
    const next = { ...drafts };
    if (text.trim() === "") delete next[item.id]; else next[item.id] = text;
    keep(next); if (rowError?.id === item.id) setRowError(null);
  };
  function choose(next: FeedbackFilter) { if (next === shown.current) return; shown.current = next; setFilter(next); void load(1); }
  const box = (id: string) => root.current?.querySelector<HTMLTextAreaElement>(`[data-ticket="${id}"] textarea`);

  async function act(item: FeedbackEntry, what: Act) {
    if (working) return;
    const reply = draftOf(item).trim(), open = !feedbackClosed(item.status);
    if (what === "decline" && !reply && !answered(item)) { setRowError({ id: item.id, text: DECLINE_NEEDS_REASON }); box(item.id)?.focus(); return; }
    // „Trimite” keeps the ticket where it is; an answer written on a new one says it is being worked on.
    const status: FeedbackStatus = what === "resolve" ? "resolved" : what === "decline" ? "declined" : what === "reopen" ? (reply ? "working" : "new")
      : open ? (reply ? "working" : item.status) : item.status;
    setWorking({ id: item.id, act: what }); setRowError(null);
    const controller = new AbortController(); command.current = controller;
    try {
      const response = await fetch("/api/admin/feedback", { method: "PATCH", headers: { "Content-Type": "application/json" }, signal: controller.signal, body: JSON.stringify({ id: item.id, status, reply }) });
      const result = await response.json() as { error?: string; mail?: FeedbackMail; entry?: FeedbackEntry };
      if (!response.ok || !result.entry) throw new Error(result.error || "Răspunsul nu a putut fi salvat.");
      if (controller.signal.aborted) return;
      const entry = result.entry, leaves = shown.current === "open" && feedbackClosed(entry.status);
      const next = { ...drafts }; delete next[item.id]; keep(next);
      setData((now) => { const fresh = now ? { ...now, items: now.items.map((x) => x.id === entry.id ? entry : x) } : now; lastRead = fresh; return fresh; });
      const said = [leaves ? CLOSED[entry.status] : null, MAIL[result.mail ?? "none"]].filter(Boolean).join(" ");
      if (said) setNotice((n) => ({ text: said, n: (n?.n ?? 0) + 1 }));
      if (!leaves) { setDone({ id: entry.id, act: what }); window.clearTimeout(doneTimer.current); doneTimer.current = window.setTimeout(() => setDone(null), 1600); }
      // A ticket that left „Deschise” (or came back) changes the list and its counts.
      if (feedbackClosed(entry.status) !== feedbackClosed(item.status)) void load(page.current, "quiet");
      // The pressed button may now be disabled: the focus goes to the row's answer box, once it takes focus again.
      else window.setTimeout(() => box(entry.id)?.focus(), 0);
    } catch (e) { if (!controller.signal.aborted) setRowError({ id: item.id, text: e instanceof Error && e.message ? e.message : "Răspunsul nu a putut fi salvat." }); }
    finally { if (!controller.signal.aborted) setWorking(null); }
  }
  async function remove(item: FeedbackEntry) {
    if (working) return; setWorking({ id: item.id, act: "delete" }); setRowError(null);
    const controller = new AbortController(); command.current = controller;
    try {
      const response = await fetch(`/api/admin/feedback?id=${encodeURIComponent(item.id)}`, { method: "DELETE", signal: controller.signal });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || "Mesajul nu a putut fi șters.");
      if (controller.signal.aborted) return;
      const next = { ...drafts }; delete next[item.id]; keep(next);
      setConfirm(null); setNotice((n) => ({ text: "Mesajul a fost șters.", n: (n?.n ?? 0) + 1 })); await load(data?.page ?? 1);
      root.current?.querySelector<HTMLElement>(".fb-views button[aria-pressed=true]")?.focus();
    } catch (e) { if (!controller.signal.aborted) setRowError({ id: item.id, text: e instanceof Error && e.message ? e.message : "Ștergerea nu a putut fi confirmată." }); }
    finally { if (!controller.signal.aborted) setWorking(null); }
  }

  const busy = reading === "first" || reading === "shown";
  const button = (item: FeedbackEntry, what: Act, label: string, className: string, enabled = true) => {
    const mine = working?.id === item.id && working.act === what, said = done?.id === item.id && done.act === what;
    return <button type={what === "save" ? "submit" : "button"} className={`button ${className}`} disabled={working !== null || !enabled}
      onClick={what === "save" ? undefined : () => void act(item, what)}>{mine ? (what === "save" ? "Se trimite…" : "Se salvează…") : said ? <><DoneCheck />{what === "save" ? "Trimis" : "Salvat"}</> : label}</button>;
  };
  return <section className="fb-inbox" aria-label="Mesaje" ref={root}>
    <div className="fb-bar">
      <div className="fb-views" role="group" aria-label="Ce mesaje se văd">
        <button type="button" aria-pressed={filter === "open"} disabled={busy} onClick={() => choose("open")}>Deschise{data && <span>{data.open}</span>}</button>
        <button type="button" aria-pressed={filter === "all"} disabled={busy} onClick={() => choose("all")}>Toate{data && <span>{data.all}</span>}</button>
      </div>
      <button type="button" className="text-button fb-reload" disabled={busy || working !== null} onClick={() => void load(data?.page ?? 1)}>Reîncarcă</button>
    </div>
    <Flash text={notice?.text ?? null} rev={notice?.n ?? 0} />
    {listError && <div className="people-alert fb-list-error" role="alert"><p>{listError}</p><button type="button" className="text-button" disabled={busy} onClick={() => void load(data?.page ?? 1)}>Reîncearcă</button></div>}
    {!data && reading === "first" ? <Ghost name="feedback" label="Se încarcă mesajele…" wait="client" className="fb-list">
      <G.Rows n={3} as="article" className="fb-ticket" cells={() => <><p><G.Line w="34%" /></p><p><G.Line w="88%" /></p></>} />
    </Ghost> : <div className={`fb-list${reading === "shown" ? " g-stale" : ""}`} aria-busy={reading === "shown" || undefined} inert={reading === "shown"}>
      {data?.items.map((item) => {
        const open = !feedbackClosed(item.status), sent = when(item.createdAt), error = rowError?.id === item.id ? rowError.text : null;
        return <article className="fb-ticket" key={item.id} data-ticket={item.id} aria-labelledby={`fb-${item.id}`}>
          <header className="fb-head">
            <div className="fb-what">
              <span className={`fb-state is-${item.status}`}>{FEEDBACK_STATUSES[item.status]}</span>
              <h2 id={`fb-${item.id}`}>{FEEDBACK_CATEGORIES[item.category]}</h2>
              {item.account && <span className="fb-chip">cont: {item.account}</span>}
              {item.wantsEmail && <span className="fb-chip">vrea e-mail</span>}
              {item.awaiting && <span className="fb-chip is-warn">a răspuns</span>}
              {!item.reachable && <span className="fb-chip is-warn">autorul nu vede răspunsul</span>}
            </div>
            <time dateTime={item.createdAt}>{sent}</time>
            <button type="button" className="text-button fb-delete" disabled={working !== null} aria-expanded={confirm === item.id} aria-label={`Șterge mesajul din ${sent}`} onClick={() => setConfirm(confirm === item.id ? null : item.id)}>Șterge</button>
          </header>
          {item.about && <p className="fb-about">Urmare la mesajul din {when(item.about.at)}: „{item.about.preview}”</p>}
          <Message text={item.message} />
          {item.sourcePath && <Link className="fb-page" href={item.sourcePath}>{item.sourcePath} <span aria-hidden="true">→</span></Link>}
          {item.thread.length > 0 && <ol className="fb-thread" aria-label={`Conversația mesajului din ${sent}`}>
            {item.thread.map((m, i) => <li key={i} className={`is-${m.by}`}>
              <span className="fb-who">{m.by === "admin" ? "Răspuns" : "Autorul"} · <time dateTime={m.at}>{when(m.at)}</time></span>
              <p>{m.text}</p>
            </li>)}
          </ol>}
          {confirm === item.id ? <div className="fb-confirm" role="group" aria-label="Confirmă ștergerea">
            <p>Ștergi definitiv mesajul{item.thread.length ? " și conversația" : ""}?</p>
            <div><button type="button" className="button" autoFocus disabled={working !== null} onClick={() => setConfirm(null)}>Păstrează</button><button type="button" className="button people-danger" disabled={working !== null} onClick={() => void remove(item)}>{working?.id === item.id && working.act === "delete" ? "Se șterge…" : "Șterge definitiv"}</button></div>
          </div> : <form className="fb-answer" onSubmit={(event) => { event.preventDefault(); void act(item, "save"); }} aria-busy={working?.id === item.id || undefined}>
            <label className="sr-only" htmlFor={`fb-a-${item.id}`}>{item.reachable ? "Răspuns pentru autor" : "Notă pentru tine"}, mesajul din {sent}</label>
            <textarea id={`fb-a-${item.id}`} rows={1} maxLength={3000} value={draftOf(item)} disabled={working?.id === item.id}
              placeholder={item.reachable ? "Răspuns pentru autor" : "Notă pentru tine"} aria-invalid={error ? true : undefined} aria-describedby={error ? `fb-e-${item.id}` : undefined}
              onChange={(event) => write(item, event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && changed(item)) { event.preventDefault(); void act(item, "save"); } }} />
            <div className="fb-acts">
              {button(item, "save", "Trimite", "fb-save", changed(item))}
              {open ? <>{button(item, "decline", "Nu schimbăm", "fb-decline")}{button(item, "resolve", "Rezolvat", "fb-resolve")}</> : button(item, "reopen", "Redeschide", "fb-reopen")}
            </div>
            {/* What the row itself has to say: why a press did nothing, or that the author's notice is still owed. */}
            {error ? <p className="fb-error" id={`fb-e-${item.id}`} role="alert">{error}</p>
              : item.mailPending && !changed(item) ? <p className="fb-owed">Anunțul nu a plecat. <button type="button" className="text-button" disabled={working !== null} onClick={() => void act(item, "save")}>Retrimite</button></p> : null}
          </form>}
        </article>;
      })}
      {data?.total === 0 && <p className="fb-empty">{filter === "open" ? "Niciun mesaj deschis." : "Niciun mesaj încă."}</p>}
    </div>}
    {reading === "shown" && <FloatStatus>Se încarcă mesajele…</FloatStatus>}
    {data && data.pages > 1 && <nav className="queue-pagination" aria-label="Paginile mesajelor">
      <span>{(data.page - 1) * 10 + 1}–{Math.min(data.page * 10, data.total)} din {data.total}</span>
      <button type="button" className="button" disabled={busy || working !== null || data.page <= 1} onClick={() => void load(data.page - 1)}>Înapoi</button>
      <button type="button" className="button" disabled={busy || working !== null || data.page >= data.pages} onClick={() => void load(data.page + 1)}>Următoarele</button>
    </nav>}
  </section>;
}
