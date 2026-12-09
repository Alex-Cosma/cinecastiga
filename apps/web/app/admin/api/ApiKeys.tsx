"use client";
import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Ghost, G } from "@/components/ghost/Ghost";
import { API_DEFAULT_PER_DAY, API_DEFAULT_PER_MINUTE, API_ENDPOINTS, API_ENDPOINT_PATH, API_MAX_PER_DAY, API_MAX_PER_MINUTE,
  type ApiEndpoint, type ApiKeyEntry, type ApiKeyState, type ApiUsageDay } from "@/lib/public-api/shared";
import { Flash } from "../oameni/controls";
import { date, fmt, when } from "../model";


const STATE: Record<ApiKeyState, string> = { active: "Activă", expired: "Expirată", revoked: "Revocată" };
type Panel = { id: string; kind: "traffic" | "edit" | "revoke" };
interface Fields { name: string; contact: string; perMinute: string; perDay: string; expiresAt: string }
const EMPTY: Fields = { name: "", contact: "", perMinute: String(API_DEFAULT_PER_MINUTE), perDay: String(API_DEFAULT_PER_DAY), expiresAt: "" };
const fieldsOf = (k: ApiKeyEntry): Fields => ({ name: k.name, contact: k.contact ?? "", perMinute: String(k.perMinute), perDay: String(k.perDay), expiresAt: k.expiresOn ?? "" });
/**
 * What the tab holds between two mounts, in memory only. The administration's shell mounts a tab's content anew once
 * its own status arrives (CollectionDashboard), a moment after the page opens: without this a form being filled would
 * close and, worse, a key just made would leave the screen before it was copied, and a key is shown only once. The
 * list is here too, so coming back to the tab shows it at once and refreshes it quietly.
 */
const held: { keys: ApiKeyEntry[] | null; made: { name: string; key: string } | null; creating: boolean; draft: Fields; panel: Panel | null; edit: Fields } = { keys: null, made: null, creating: false, draft: EMPTY, panel: null, edit: EMPTY };

const bodyOf = (f: Fields) => ({ name: f.name, contact: f.contact, perMinute: Number(f.perMinute), perDay: Number(f.perDay), expiresAt: f.expiresAt });

/** One day of one endpoint, the outcomes side by side. */
interface TrafficRow { day: string; endpoint: ApiEndpoint; ok: number; notModified: number; wrong: number; limited: number; failed: number; ms: number; answered: number }
function trafficRows(usage: readonly ApiUsageDay[]): TrafficRow[] {
  const rows = new Map<string, TrafficRow>();
  for (const u of usage) {
    const name = `${u.day}|${u.endpoint}`;
    const r = rows.get(name) ?? { day: u.day, endpoint: u.endpoint, ok: 0, notModified: 0, wrong: 0, limited: 0, failed: 0, ms: 0, answered: 0 };
    if (u.outcome === "ok") r.ok += u.requests; else if (u.outcome === "not_modified") r.notModified += u.requests;
    else if (u.outcome === "limited") r.limited += u.requests; else if (u.outcome === "bad_request" || u.outcome === "not_found") r.wrong += u.requests; else r.failed += u.requests;
    // The average is of the answers that carried data: a refusal takes no time and would hide a slow read.
    if (u.outcome === "ok") { r.ms += u.ms; r.answered += u.requests; }
    rows.set(name, r);
  }
  return [...rows.values()].sort((a, b) => b.day.localeCompare(a.day) || API_ENDPOINTS.indexOf(a.endpoint) - API_ENDPOINTS.indexOf(b.endpoint));
}
const dayLabel = (day: string) => date(`${day}T12:00:00Z`);

/** The fields of a key, for a new one and for a change: whose it is, how to reach them, the two limits, an optional last day. */
function KeyFields({ id, value, onChange, disabled }: { id: string; value: Fields; onChange: (next: Fields) => void; disabled: boolean }) {
  const set = (name: keyof Fields) => (event: { target: { value: string } }) => onChange({ ...value, [name]: event.target.value });
  return <div className="people-fields api-fields">
    <div className="people-field">
      <label htmlFor={`${id}-nume`}>A cui e cheia</label>
      <input id={`${id}-nume`} type="text" required minLength={2} maxLength={80} autoComplete="off" value={value.name} onChange={set("name")} disabled={disabled} />
    </div>
    <div className="people-field">
      <label htmlFor={`${id}-contact`}>Contact <span>opțional</span></label>
      <input id={`${id}-contact`} type="text" maxLength={200} autoComplete="off" spellCheck={false} value={value.contact} onChange={set("contact")} disabled={disabled} />
    </div>
    <div className="people-field">
      <label htmlFor={`${id}-expira`}>Ultima zi <span>opțional</span></label>
      <input id={`${id}-expira`} type="date" value={value.expiresAt} onChange={set("expiresAt")} disabled={disabled} />
    </div>
    <div className="people-field">
      <label htmlFor={`${id}-minut`}>Cereri pe minut</label>
      <input id={`${id}-minut`} type="number" inputMode="numeric" required min={1} max={API_MAX_PER_MINUTE} step={1} value={value.perMinute} onChange={set("perMinute")} disabled={disabled} />
    </div>
    <div className="people-field">
      <label htmlFor={`${id}-zi`}>Cereri pe zi</label>
      <input id={`${id}-zi`} type="number" inputMode="numeric" required min={1} max={API_MAX_PER_DAY} step={1} value={value.perDay} onChange={set("perDay")} disabled={disabled} />
    </div>
  </div>;
}

/**
 * API (owner, 9 December 2026): the public API's keys. A key is made here for a developer who asked and is shown once,
 * in full, right after; the list keeps only its first characters. Each row says how much the key was used today and in
 * the last week; „Trafic” opens its days by endpoint. A revoked key stays in the list with its traffic.
 */
export default function ApiKeys() {
  const [keys, setKeys] = useState<ApiKeyEntry[] | null>(held.keys), [listError, setListError] = useState("");
  const [notice, setNotice] = useState<{ text: string; n: number } | null>(null);
  const [creating, showCreating] = useState(held.creating), [draft, showDraft] = useState<Fields>(held.draft), [createError, setCreateError] = useState("");
  const [made, showMade] = useState(held.made), [copied, setCopied] = useState(false);
  const setCreating = (next: boolean) => { held.creating = next; showCreating(next); };
  const setDraft = (next: Fields) => { held.draft = next; showDraft(next); };
  const setMade = (next: { name: string; key: string } | null) => { held.made = next; showMade(next); };
  const [panel, showPanel] = useState<Panel | null>(held.panel), [edit, showEdit] = useState<Fields>(held.edit), [panelError, setPanelError] = useState("");
  const setPanel = (next: Panel | null) => { held.panel = next; showPanel(next); };
  const setEdit = (next: Fields) => { held.edit = next; showEdit(next); };
  const [usage, setUsage] = useState<{ id: string; rows: TrafficRow[] } | null>(null);
  const [working, setWorking] = useState(false);
  const reading = useRef<AbortController | null>(null), summary = useRef<HTMLElement>(null), keyField = useRef<HTMLInputElement>(null), busy = useRef(false);
  busy.current = working || creating || panel !== null;
  const say = (text: string) => setNotice((n) => ({ text, n: (n?.n ?? 0) + 1 }));
  const keep = (list: ApiKeyEntry[]) => { held.keys = list; setKeys(list); };

  const load = useCallback(async () => {
    reading.current?.abort(); const controller = new AbortController(); reading.current = controller;
    try {
      const response = await fetch("/api/admin/api-keys", { cache: "no-store", signal: controller.signal });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || "Cheile nu pot fi citite acum.");
      if (controller.signal.aborted) return;
      keep(result.keys); setListError("");
    } catch (e) { if (!controller.signal.aborted) setListError(e instanceof Error && e.message ? e.message : "Cheile nu pot fi citite acum."); }
  }, []);
  const readUsage = useCallback((id: string) => {
    setUsage(null);
    void fetch(`/api/admin/api-keys?trafic=${id}`, { cache: "no-store" }).then(async (r) => {
      const result = await r.json(); if (!r.ok) throw new Error(result.error);
      setUsage({ id, rows: trafficRows(result.usage) });
    }).catch((e) => setPanelError(e instanceof Error && e.message ? e.message : "Traficul nu poate fi citit acum."));
  }, []);
  useEffect(() => {
    void load();
    // A traffic panel left open before a new mount is read again.
    if (held.panel?.kind === "traffic") readUsage(held.panel.id);
    // Back in the window: the counts are read again, unless a form or a question is open.
    const focus = () => { if (!busy.current) void load(); };
    window.addEventListener("focus", focus);
    return () => { window.removeEventListener("focus", focus); reading.current?.abort(); };
  }, [load, readUsage]);

  async function send(method: "POST" | "PATCH", body: unknown): Promise<{ keys: ApiKeyEntry[]; key?: string } | { error: string }> {
    try {
      const response = await fetch("/api/admin/api-keys", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json();
      return response.ok ? result : { error: result.error || "Schimbarea nu a putut fi confirmată. Reîncearcă." };
    } catch { return { error: "Serverul nu a răspuns. Verifică legătura și reîncearcă." }; }
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (working) return;
    setWorking(true); setCreateError("");
    const result = await send("POST", bodyOf(draft));
    setWorking(false);
    if ("error" in result) { setCreateError(result.error); return; }
    keep(result.keys); setMade({ name: draft.name.trim(), key: result.key! }); setCopied(false); setCreating(false); setDraft(EMPTY);
  }
  // The new key is selected as soon as it shows: one press copies it even where the button cannot.
  useEffect(() => { if (made) { keyField.current?.focus(); keyField.current?.select(); } }, [made]);
  async function copy() {
    if (!made) return;
    try { await navigator.clipboard.writeText(made.key); setCopied(true); }
    catch { keyField.current?.focus(); keyField.current?.select(); }
  }

  function open(next: Panel, key: ApiKeyEntry) {
    if (panel?.id === next.id && panel.kind === next.kind) { setPanel(null); return; }
    setPanel(next); setPanelError("");
    if (next.kind === "edit") setEdit(fieldsOf(key));
    if (next.kind === "traffic") readUsage(next.id);
  }
  async function change(key: ApiKeyEntry, body: Record<string, unknown>, done: string) {
    if (working) return;
    setWorking(true); setPanelError("");
    const result = await send("PATCH", { id: key.id, ...body });
    setWorking(false);
    if ("error" in result) { setPanelError(result.error); return; }
    keep(result.keys); setPanel(null); say(done);
  }

  const active = keys?.filter((k) => k.state === "active").length ?? 0;
  return <section className="people-section people-accounts" aria-labelledby="api-chei">
    <div className="people-heading">
      <h2 id="api-chei" tabIndex={-1}>Chei API</h2>
      {keys && <span className="subtle">{keys.length === 0 ? "nicio cheie" : `${fmt(active)} ${active === 1 ? "activă" : "active"} din ${fmt(keys.length)}`}</span>}
    </div>
    <p className="section-description">O cheie pentru fiecare dezvoltator care a cerut acces. <Link href="/api">Documentația</Link></p>
    <Flash text={notice?.text ?? null} rev={notice?.n ?? 0} />

    {made && <div className="api-made" role="group" aria-labelledby="api-made-title">
      <h3 id="api-made-title">Cheia pentru {made.name}</h3>
      <div className="api-made-key">
        <label className="sr-only" htmlFor="api-made-field">Cheia</label>
        <input ref={keyField} id="api-made-field" type="text" readOnly value={made.key} spellCheck={false} onFocus={(e) => e.currentTarget.select()} />
        <button type="button" className="button primary" onClick={() => void copy()}>{copied ? "Copiată" : "Copiază"}</button>
      </div>
      <p className="people-hint">Se vede doar acum. Trimite-o pe un canal sigur; dacă se pierde, revoci cheia și faci alta.</p>
      <button type="button" className="text-button" onClick={() => { setMade(null); summary.current?.focus(); }}>Am copiat-o, ascunde</button>
    </div>}

    <details className="people-create" open={creating} onToggle={(e) => { setCreating(e.currentTarget.open); if (!e.currentTarget.open) setCreateError(""); }}>
      <summary ref={summary} className="button">
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 5v14M5 12h14" /></svg>
        Adaugă cheie
      </summary>
      <form className="people-create-form" onSubmit={(e) => void create(e)}>
        {createError && <p className="people-alert" role="alert">{createError}</p>}
        <KeyFields id="cheie-noua" value={draft} onChange={setDraft} disabled={working} />
        <div className="people-form-end">
          <p className="people-hint">Cheia apare o singură dată, după creare.</p>
          <button type="button" className="text-button" onClick={() => { setCreating(false); setDraft(EMPTY); setCreateError(""); summary.current?.focus(); }}>Renunță</button>
          <button type="submit" className="button primary" aria-disabled={working || undefined}>{working && creating ? "Se creează…" : "Creează cheia"}</button>
        </div>
      </form>
    </details>

    {listError && <div className="people-alert api-list-error" role="alert"><p>{listError}</p><button type="button" className="text-button" onClick={() => void load()}>Reîncearcă</button></div>}
    {!keys && !listError ? <Ghost name="api-keys" label="Se încarcă cheile…" wait="client" className="api-ghost"><G.Lines w={["42%", "88%", "80%"]} /></Ghost>
      : keys && keys.length === 0 ? <p className="api-empty">Nicio cheie încă. Prima se face cu „Adaugă cheie”.</p>
      : keys && <table className="people-table api-table">
        <thead>
          <tr>
            <th scope="col">Cheie</th><th scope="col">Stare</th><th scope="col">Limite</th><th scope="col" className="api-num">Azi</th>
            <th scope="col" className="api-num">7 zile</th><th scope="col">Ultima cerere</th><th scope="col" className="people-th-actions">Acțiuni</th>
          </tr>
        </thead>
        <tbody>
          {keys.map((k) => {
            const mine = panel?.id === k.id ? panel.kind : null, live = k.state === "active";
            return <Fragment key={k.id}>
              <tr className={live ? undefined : "is-banned"} data-key={k.id}>
                <th scope="row" className="people-account">
                  <span className="people-email">{k.name}</span>
                  <span className="people-name"><code>{k.prefix}…</code>{k.contact ? ` · ${k.contact}` : ""}</span>
                </th>
                <td data-label="Stare"><span className={live ? "badge" : "badge neutral"}>{STATE[k.state]}</span>{k.state !== "revoked" && k.expiresOn && <span className="api-until"> până pe {dayLabel(k.expiresOn)}</span>}</td>
                <td data-label="Limite">{fmt(k.perMinute)} pe minut · {fmt(k.perDay)} pe zi</td>
                <td data-label="Azi" className="api-num">{fmt(k.today)}</td>
                <td data-label="7 zile" className="api-num">{fmt(k.week)}{k.limitedWeek > 0 && <span className="api-warn"> · {fmt(k.limitedWeek)} peste limită</span>}{k.errorsWeek > 0 && <span className="api-warn"> · {fmt(k.errorsWeek)} erori</span>}</td>
                <td data-label="Ultima cerere">{k.lastUsedAt ? <time dateTime={k.lastUsedAt}>{when(k.lastUsedAt)}</time> : "niciuna"}</td>
                <td className="people-actions-cell">
                  <div className="people-actions">
                    <button type="button" className="button" aria-expanded={mine === "traffic"} onClick={() => open({ id: k.id, kind: "traffic" }, k)}>Trafic</button>
                    {k.state !== "revoked" && <button type="button" className="button" aria-expanded={mine === "edit"} onClick={() => open({ id: k.id, kind: "edit" }, k)}>Modifică</button>}
                    {k.state !== "revoked" && <button type="button" className="button people-danger" aria-expanded={mine === "revoke"} onClick={() => open({ id: k.id, kind: "revoke" }, k)}>Revocă</button>}
                  </div>
                </td>
              </tr>
              {mine && <tr className="api-detail">
                <td colSpan={7}>
                  {mine === "revoke" && <div className="people-panel" role="group" aria-label={`Revocă cheia ${k.name}`}>
                    <p>Revoci definitiv cheia <b>{k.name}</b>? Nu mai răspunde la nicio cerere și nu poate fi activată din nou.</p>
                    {panelError && <p className="people-alert" role="alert">{panelError}</p>}
                    <div className="people-panel-buttons">
                      <button type="button" className="button" autoFocus disabled={working} onClick={() => setPanel(null)}>Păstrează</button>
                      <button type="button" className="button people-danger" disabled={working} onClick={() => void change(k, { revoke: true }, `Cheia „${k.name}” e revocată.`)}>{working ? "Se revocă…" : "Revocă definitiv"}</button>
                    </div>
                  </div>}
                  {mine === "edit" && <form className="people-panel" aria-label={`Modifică cheia ${k.name}`} onSubmit={(e) => { e.preventDefault(); void change(k, bodyOf(edit), "Salvat."); }}>
                    {panelError && <p className="people-alert" role="alert">{panelError}</p>}
                    <KeyFields id={`cheie-${k.id}`} value={edit} onChange={setEdit} disabled={working} />
                    <div className="people-panel-buttons">
                      <button type="button" className="button" disabled={working} onClick={() => setPanel(null)}>Renunță</button>
                      <button type="submit" className="button primary" aria-disabled={working || undefined}>{working ? "Se salvează…" : "Salvează"}</button>
                    </div>
                  </form>}
                  {mine === "traffic" && <div className="people-panel api-traffic" role="group" aria-label={`Traficul cheii ${k.name}`}>
                    {panelError ? <p className="people-alert" role="alert">{panelError}</p>
                      : usage?.id !== k.id ? <p className="people-hint">Se citește traficul…</p>
                      : usage.rows.length === 0 ? <p>Nicio cerere în ultimele 14 zile.</p>
                      : <table className="api-traffic-table">
                        <caption>Ultimele 14 zile, pe zi și endpoint</caption>
                        <thead><tr><th scope="col">Zi</th><th scope="col">Endpoint</th><th scope="col">Răspunsuri</th><th scope="col">Nemodificate</th><th scope="col">Cereri greșite</th><th scope="col">Peste limită</th><th scope="col">Erori</th><th scope="col">Timp mediu</th></tr></thead>
                        <tbody>{usage.rows.map((r, i) => <tr key={`${r.day}|${r.endpoint}`}>
                          <th scope="row" className={usage.rows[i - 1]?.day === r.day ? "is-same" : undefined}>{dayLabel(r.day)}</th><td><code>{API_ENDPOINT_PATH[r.endpoint]}</code></td>
                          <td data-label="Răspunsuri">{fmt(r.ok)}</td><td data-label="Nemodificate">{fmt(r.notModified)}</td><td data-label="Cereri greșite">{fmt(r.wrong)}</td>
                          <td data-label="Peste limită" className={r.limited ? "api-warn" : undefined}>{fmt(r.limited)}</td><td data-label="Erori" className={r.failed ? "api-warn" : undefined}>{fmt(r.failed)}</td>
                          <td data-label="Timp mediu">{r.answered ? `${fmt(Math.round(r.ms / r.answered))} ms` : "–"}</td>
                        </tr>)}</tbody>
                      </table>}
                  </div>}
                </td>
              </tr>}
            </Fragment>;
          })}
        </tbody>
      </table>}
  </section>;
}
