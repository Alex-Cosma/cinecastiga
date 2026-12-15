"use client";

import { countyName } from "../../lib/counties";
import { Fragment, useEffect, useRef, useState } from "react";
import Link from "next/link";
import EntityName from "../../components/EntityName";
import Lei from "../../components/Lei";
import ValueHeldMark from "@/components/ValueHeldMark";
import { leiRounded } from "../../lib/lei";
import type { AskSpec } from "@/lib/ask/spec";
import type { PeerEvidenceSelection } from "@/lib/peers-evidence-shared";
import type { ConnectionEvidenceSelection } from "@/lib/connection-evidence-shared";
import type { DrillResult, DrillRow, DrillSort } from "@/lib/ask/compile";
import { EVIDENCE_CSV_LIMIT, evidenceLinks, formatEvidenceAmount, type EvidenceScope, type EvidenceFilters } from "@/lib/ask/evidence";
import { isHistoricalProfile } from "@/lib/ask/population";
import { coWinnerParts, coWinnersMore, ESTIMATED_SHARES, ESTIMATED_SHARES_TIP, jointRecordTip } from "@/lib/consortium";
import { tidyName } from "@/lib/tidy-name";
import { countWords } from "@/lib/ask/answer-text";
import { flagLabel } from "@/lib/flags";
import { RISK_CRITERIA, riskFact, riskScoreText, riskPoints } from "@/lib/risk-score";
import ClipButton from "@/components/ClipButton";
import Term from "@/components/Term";
import "@/components/how-note.css";
import FollowButton from "@/components/FollowButton";
import { useViewer } from "@/lib/use-viewer";
import { encodeSpec } from "@/lib/ask/permalink";
import "./evidence-drawer.css";
import { closeThenLeave } from "../../components/motion/leave";
import { G, Ghost } from "@/components/ghost/Ghost";
import {requestSourceCsv,downloadSourceCsv,sourceRefusal,SourceRequestError} from "@/lib/ask/source-csv";
import { drawerWatchBlocked, trendGroupHeader } from "./trend-answer";
import { listGroupHeader, type DrawerListGroup } from "./drawer-group";
import { ProfileSourceNote } from "./ProfileNotes";
import { countyFixed, cpvRepeatsTitle, drawerDate as date, drawerSort, firmList, kindCounts, recordExactValue, recordKey, records, savedKind, SELECTION_SHARE, selectionShare, splitScopeLabel, stateNote, summaryParts, wholeContractValue } from "./drawer-text";

export interface EvidenceDrawerProps {
  spec: AskSpec;
  /** The answer's title: the question exactly as it was answered. */
  title: string;
  /** The part of the answer opened (a row, a year, a category), shown under the title. */
  scopeLabel?: string | undefined;
  scope?: EvidenceScope | undefined;
  onClose: () => void;
  onSave?: (() => void) | undefined;
  initialFilters?: EvidenceFilters | undefined;
  connection?: ConnectionEvidenceSelection | undefined;
  peer?: PeerEvidenceSelection | undefined;
  /** A trend's executed months, sent with every request; not part of the scope saved links and watches keep. */
  months?: readonly [number, number] | undefined;
  /**
   * The data moved those months since the answer (409): true when the caller reloads the answer (the
   * drawer lists nothing), false when the answer on screen is already that reload (the drawer says so).
   */
  onStale?: (() => boolean) | undefined;
  /**
   * The first order, where the part opened asks for it (a bar's largest record, F3): by value, largest first. `whole`
   * (the contract's full value, from an older link) is the same order since a record is the whole contract (drawerSort).
   */
  initialSort?: "value" | "whole" | undefined;
  /**
   * A group of the answer whose records the drawer lists (S4 review; plan §4.2 Surse, §6.3): a ranking's
   * CÂȘTIGĂTORII band, a network's group or „Cu semnale”. Its members and the selection's value it is part of
   * come from the answer; the drawer says both figures (listGroupHeader), as a trend's group's.
   */
  listGroup?: DrawerListGroup | undefined;
}

type Response = ({ ok: true } & DrillResult) | { ok: false; error: string };
const count = (n: number) => n.toLocaleString("ro-RO");

/** A request that never reached the server, or an answer that was not ours (a proxy's page instead of JSON). */
const OFFLINE = "Nu am putut ajunge la server. Verifică legătura la internet.";
/**
 * What a refused request says to the reader: the server's own Romanian words, or ours. The browser's ("Failed to
 * fetch", "Load failed", a JSON parse error) never reach the screen.
 */
function refusalText(error: unknown, onStale: (() => boolean) | undefined, fallback: string): string | null {
  if (error instanceof SourceRequestError) return sourceRefusal(error, onStale, fallback);
  if (error instanceof TypeError || error instanceof SyntaxError) return OFFLINE;
  return error instanceof Error && /[ăâîșțĂÂÎȘȚ]/.test(error.message) ? error.message : fallback;
}

/** The rows of a page of sources (compile.ts DRILL_PAGE_SIZE). */
const SOURCES_PAGE = 10;
const GHOST_TITLES = ["86%", "64%", "92%", "58%", "78%", "70%", "88%", "54%", "74%", "66%"];

/**
 * The records' list on its way (owner, 6 November 2026: ghost loading): the selection's card, "Cum ajungem…", the
 * search and order, the table's head and a page of rows, in the real classes, so the list takes the place it will have.
 * The controls are quiet replicas (inert); the labels are the real ones.
 */
function SourcesGhost({ listGroup, streams, toolsOpen }: { listGroup: boolean; streams: boolean; toolsOpen: boolean }) {
  return <Ghost name="ask-sources" wait="client">
    {/* The selection's one line ("N înregistrări · X lei · from–to", Z3-03). */}
    <div className={`ev-source-summary${listGroup ? " is-group" : ""}`} aria-hidden="true">
      <p className="ev-summary-line"><G.Line inline w="44ch" /></p>
    </div>
    <div className="g-quiet" inert>
      <p className="how-note ev-how"><span className="how-ghost">Cum ajungem la acest rezultat</span></p>
      <div className={`ev-tools${toolsOpen ? " is-open" : ""}`}>
        <button type="button" className="ev-tools-toggle" aria-expanded={toolsOpen}>Caută / filtrează</button>
        <div className="ev-filters">
          <label className="ev-search"><span>Caută în această listă</span><input type="search" placeholder="Firmă, instituție, cod sau obiect…" /></label>
          {streams && <label><span>Ce fel de achiziții</span><select><option>Toate achizițiile</option></select></label>}
          <label className="ev-sort"><span>Ordonează</span><select><option>Ordinea sursei</option></select></label>
        </div>
      </div>
    </div>
    <div className="ev-records" inert>
      <table className="ev-table"><thead><tr><th>Înregistrare</th><th>Instituție → furnizor</th><th>Valoare (lei)</th><th>Sursă</th></tr></thead>
        <tbody><G.Rows n={SOURCES_PAGE} as="tr" cells={(i) => <>
          <td><span className="ev-contract-title"><G.Line w={GHOST_TITLES[i]!} /></span><span className="ev-muted"><G.Line inline w="30ch" /></span></td>
          <td><div className="ev-party ev-party-buyer"><a><G.Line inline w="24ch" /></a></div><div className="ev-party ev-party-supplier"><span className="ev-party-arrow">→</span><a><G.Line inline w="20ch" /></a></div></td>
          <td><strong className="ev-row-value"><G.Line inline w="11ch" /></strong><details className="ev-record-details g-quiet" data-only="complet"><summary>Detalii importate</summary></details></td>
          <td><span className="ev-seap g-quiet">SEAP ↗</span></td>
        </>} /></tbody>
      </table>
    </div>
  </Ghost>;
}

/**
 * The other winners of a contract, in one line under the row's firm: „cu Y”, „cu Y și Z”, „cu Y și încă 3”, each name
 * a link to its page, then the row's one explanation of whose the value is, as an entity's records say them
 * (app/entitati/[id]/TxTable.tsx CoWinners). The line never wraps: a long name is cut with „…” (evidence-drawer.css)
 * and the explanation lists the winners whole: all of them on a list of an institution, a territory or a selection,
 * the others on one firm's list (`ofFirm`).
 */
function CoWinners({ row, ofFirm }: { row: DrillRow; ofFirm: boolean }) {
  const others = row.coWinners ?? [];
  const parts = coWinnerParts(others, row.nWinners);
  if (!parts || row.nWinners == null) return null;
  const names = others.map((m) => tidyName(m.name));
  const explained = jointRecordTip(row.nWinners, ofFirm ? names : [tidyName(row.supplier ?? ""), ...names], ofFirm ? "others" : "all");
  return <div className="ev-with">
    {/* The pieces are spaced by the line's gap; the spaces between them are for a screen reader and a copy. */}
    <span>cu</span>{" "}
    {parts.named.map((m, k) => <Fragment key={k}>
      {k > 0 && <><span>și</span>{" "}</>}
      <EntityName id={m.id} role="supplier" className="ev-with-name">{m.name}</EntityName>{" "}
    </Fragment>)}
    {parts.more > 0 && <><span>{parts.named.length > 0 ? "și " : ""}{coWinnersMore(parts.more, parts.named.length > 0)}</span>{" "}</>}
    <Term tip className="ev-with-tip" title={explained.title} text={explained.text} />
  </div>;
}

export default function EvidenceDrawer({ spec, title: questionTitle, scopeLabel, scope, onClose, onSave, initialFilters, connection, peer, months, onStale, initialSort, listGroup }: EvidenceDrawerProps) {
  // Saved and followed selections keep both the question and the part opened.
  const title = scopeLabel ? `${questionTitle} · ${scopeLabel}` : questionTitle;
  const dialog = useRef<HTMLDialogElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // M-06: the drawer closes at once (the page is usable, the focus is back), plays its exit, then tells its owner.
  const restore = useRef<() => void>(() => {}), cancelLeave = useRef<() => void>(() => {});
  const leave = () => { restore.current(); cancelLeave.current = closeThenLeave(dialog.current, () => closeRef.current()); };
  const staleRef = useRef(onStale);
  staleRef.current = onStale;
  const [responseData, setResult] = useState<DrillResult | null>(null);
  const [loadedKey, setLoadedKey] = useState("");
  const [busy, setBusy] = useState(true);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState(initialFilters?.search ?? "");
  // No state control: a saved state is read as its kind (savedKind); one it cannot read stays, cleared with the filters.
  const [state, setState] = useState(() => savedKind(initialFilters).state);
  const [stream, setStream] = useState<string>(() => savedKind(initialFilters).stream);
  const [sort, setSort] = useState<DrillSort>(() => drawerSort(initialSort) ?? (!isHistoricalProfile(spec) && !spec.filters.authorityId && !spec.filters.authorityName && !spec.filters.supplierId && !spec.filters.supplierName ? "source" : "value"));
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(0);
  // On a phone search, filters and order fold behind „Caută / filtrează”; a saved drawer's filters open it.
  const [toolsOpen, setToolsOpen] = useState(() => !!(initialFilters?.search || initialFilters?.state || initialFilters?.stream));
  const [retry, setRetry] = useState(0);
  const [exporting, setExporting] = useState<"all" | "filtered" | null>(null);
  const [exportMessage, setExportMessage] = useState("");
  const exportController = useRef<AbortController | null>(null);
  const queryKey = JSON.stringify({ spec, scope, connection, peer, months });
  const result = loadedKey === queryKey ? responseData : null;
  const activeQuery = useRef(queryKey);
  activeQuery.current = queryKey;
  const filtered = !!(search.trim() || state || stream);
  const kinds = result ? kindCounts(result.statuses) : null;
  // The drawer of a trend's group names it, with its share of the selection (DrillResult.group).
  // So do a ranking's band and a network's group, from the answer's figures (listGroup).
  const group = result?.group ? trendGroupHeader(spec, result.group, result.sourceValue)
    : result && listGroup ? listGroupHeader(listGroup, result.sourceValue) : null;
  // Following a group's own records fixes all its members, as „Urmărește grupa” does: the same limit, said before the setup page.
  const watchBlocked = drawerWatchBlocked(spec, result?.group);
  // A phone's title is the part opened with its records counted (the question one line under it); the desktop's is the question.
  const [scopeName, scopeTail] = scopeLabel ? splitScopeLabel(scopeLabel) : ["", ""];
  // While the list loads, the phone's count keeps its place in the title (a line), so the header does not grow after.
  // The question fixes the buyers' county (a county, a locality, one institution): the rows leave it out (Z3-03).
  const sameCounty = countyFixed(spec, scope);
  // One firm's own list: its rows name the other winners; any other list names all of a contract's winners.
  const ofFirm = firmList(spec, scope);
  // Firms kept by something of theirs: the list adds whole contracts, the answer the kept firms' estimated shares.
  const share = result ? selectionShare(result) : null;
  const titleCount = (result || busy) && <span className="ev-title-count"> <span>· {result ? records(result.sourceTotal) : <G.Line inline w="19ch" />}</span></span>;
  /*
   * Esențial (lib/view-mode.ts, owner 18 November 2026): the list keeps its search, kind and order (the table's filters
   * stay everywhere), its rows with the SEAP link and its pages; the exports, the imported details and the risk score's
   * formula are Complet's. The footer stays for a signed-in reader's „Urmărește” and „Salvează în anchetă”.
   */
  const viewer = useViewer();

  useEffect(() => {
    const node = dialog.current;
    const focused = document.activeElement;
    const previous = (focused instanceof HTMLElement || focused instanceof SVGElement) && "focus" in focused
      ? focused as HTMLElement | SVGElement & { focus: () => void } : null;
    const oldOverflow = document.body.style.overflow;
    node?.showModal();
    document.body.style.overflow = "hidden";
    restore.current = () => { document.body.style.overflow = oldOverflow; previous?.focus(); };
    return () => {
      exportController.current?.abort();
      cancelLeave.current();
      node?.close();
      document.body.style.overflow = oldOverflow;
      previous?.focus();
    };
  }, []);

  useEffect(() => {
    const saved = savedKind(initialFilters);
    setResult(null); setSearch(initialFilters?.search ?? ""); setState(saved.state); setStream(saved.stream); setPage(0); setExportMessage("");
    exportController.current?.abort(); setExporting(null);
  }, [queryKey]);

  useEffect(() => {
    const controller = new AbortController();
    setBusy(true); setError(""); setSlow(false);
    const slowTimer = setTimeout(() => setSlow(true), 8000);
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/ask/rows", {
          method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal,
          body: JSON.stringify({ ...JSON.parse(queryKey), page, sort, dir, search, state, stream }),
        });
        const data = await response.json() as Response;
        if (controller.signal.aborted || activeQuery.current !== queryKey) return;
        if (!data.ok) throw new SourceRequestError(data.error, response.status);
        setResult(data); setLoadedKey(queryKey);
      } catch (e) {
        if (controller.signal.aborted) return;
        // A trend's months moved with the data (plan §2.8): the answer is reloaded once, never another list shown.
        const refusal = refusalText(e, staleRef.current, "Sursele nu au putut fi încărcate.");
        if (refusal !== null) setError(refusal);
      } finally {
        clearTimeout(slowTimer);
        if (!controller.signal.aborted) setBusy(false);
      }
    }, search ? 300 : 0);
    return () => { clearTimeout(timer); clearTimeout(slowTimer); controller.abort(); };
  }, [queryKey, search, state, stream, sort, dir, page, retry]);

  function reset() { setSearch(""); setState(""); setStream(""); setPage(0); }

  async function exportCsv(which: "all" | "filtered") {
    exportController.current?.abort();
    const controller = new AbortController();
    exportController.current = controller;
    const requestedQuery = queryKey;
    setExporting(which); setExportMessage("");
    try {
      const file = await requestSourceCsv({ ...JSON.parse(queryKey), sort, dir, ...(which === "filtered" ? { search, state, stream } : {}) }, controller.signal);
      if (controller.signal.aborted || activeQuery.current !== requestedQuery) return;
      downloadSourceCsv(file);
      setExportMessage(file.message);
    } catch (e) {
      const refusal = controller.signal.aborted ? null : refusalText(e, staleRef.current, "Exportul nu a reușit. Încearcă din nou.");
      if (refusal !== null) setExportMessage(refusal);
    } finally {
      if (!controller.signal.aborted) setExporting(null);
    }
  }

  return <dialog ref={dialog} className="evidence-drawer" aria-labelledby={scopeLabel ? "evidence-scope evidence-title" : "evidence-title"}
    onCancel={(event) => { event.preventDefault(); leave(); }}
    onClick={(event) => {
      if (event.target !== event.currentTarget) return;
      const box = event.currentTarget.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) leave();
    }}>
    <header className={`ev-header${scopeLabel ? " has-scope" : ""}`}>
      <div className="ev-heading"><p className="ev-eyebrow">Înregistrările din spatele răspunsului</p><h2 id="evidence-title">{questionTitle}{!scopeLabel && titleCount}</h2>{scopeLabel && <p className="ev-scope-label" id="evidence-scope">{scope?.entityIds?.length === 1 ? <EntityName id={scope.entityIds[0]} role={scope.role}>{scopeName}</EntityName> : scopeName}{scopeTail && <span className="ev-scope-tail">{scopeTail}</span>}{titleCount}</p>}{group && <p className="ev-scope-label ev-group-label">{group}</p>}</div>
      <button type="button" className="ev-close" onClick={leave} aria-label="Închide lista surselor" autoFocus>×</button>
    </header>
    {/* The wait floats over the list's top (owner, 6 November 2026): nothing under it moves, and a quick answer never
        shows it (g-float, 150 ms). The region stays in place, so its words are read when they change. */}
    <div className="ev-load-status" role="status" aria-live="polite" aria-atomic="true">
      {busy && <p className="ask-loader g-float"><span className="bars" aria-hidden="true"><i /><i /><i /></span><span>
        {result ? "Se actualizează lista…" : "Se încarcă înregistrările sursă…"}
        {slow && <small className="ev-load-slow">Încă se lucrează. Pentru selecții mari, încărcarea poate dura mai mult.</small>}
      </span></p>}
    </div>
    <div className="ev-content">

      {peer?.selection.kind === "comparison" && <p className="ev-exact-total">La salvare se păstrează grupul complet; filtrele listei nu schimbă comparația salvată.</p>}
      {busy && !result && !error && <SourcesGhost listGroup={Boolean(listGroup)} streams={(spec.dataset ?? "all") === "all"} toolsOpen={toolsOpen} />}
      {result && <>
      {/* The selection in one line at every width (UX audit Z3-03): the count (a phone's title says it), the value, the dates. */}
      <div className="ev-source-summary" aria-live="polite">
        <p className="ev-summary-line">{summaryParts(result.sourceTotal, result.sourceValue, result.dateFrom, result.dateTo).map((part, i) => i === 0
          ? <strong key={i} className="ev-summary-count">{part}</strong>
          : <span key={i}><span className={i === 1 ? "ev-summary-sep" : undefined}>{" · "}</span>{i === 1 ? <><strong className="ev-money">{part}{result.profile ? " în profil" : ""}</strong>{share && <span className="ev-summary-share">, {SELECTION_SHARE} <strong>{share}</strong> <Term tip hold="line" title={ESTIMATED_SHARES_TIP.title} text={ESTIMATED_SHARES_TIP.text}>{ESTIMATED_SHARES}</Term></span>}</> : <span>{part}</span>}</span>)}</p>
      </div>
      {result?.profile && <ProfileSourceNote reconciled={result.profileReconciled} profileCount={result.profileCount} />}
      {/* How the result is reached floats over the drawer (owner, 20 November 2026; before: a fold that pushed the list down). */}
      {result && <p className="how-note ev-how"><Term tip hold="line" title="Cum ajungem la acest rezultat" text={<>
          <span className="how-n">Numărul reprezintă rândurile incluse. Totalul însumează valorile înregistrate ale acelor rânduri, înainte de rotunjirea pentru afișare. Căutarea, starea și pagina din această listă nu schimbă întrebarea aplicată.</span>
          <span className="how-n ev-exact-total">Suma în precizia stocată: <strong>{formatEvidenceAmount(result.sourceValue, true)}</strong>. Afișarea principală este rotunjită la leu; CSV păstrează toate zecimalele.</span>
          {filtered && <span className="how-n ev-exact-total">Suma exactă a listei filtrate: <strong>{formatEvidenceAmount(result.value, true)}</strong>.</span>}
          {result.scopeNotes.map((note, i) => <span className="how-n" key={i}>{note}</span>)}
          {result.profile && <span className="ev-how-profiles" data-only="complet">
            <span className="how-n">Riscul adună punctele tiparelor din achizițiile directe, pe tot istoricul, de la 0 la 100. Nu este o probabilitate de corupție. <Link href="/metodologie">Vezi metodologia →</Link></span>
            {result.profiles.map((p) => {
              // A saved drawer never holds these: they are read live, so every profile has its score (rf-2026.18).
              const points = riskPoints(p.parts, p.score);
              const codes = RISK_CRITERIA[p.role].filter((code) => p.parts[code]);
              return <span className="ev-formula-profile" key={`${p.role}:${p.entityId}`}>
                <Link prefetch={false} href={`/entitati/${p.entityId}`}>{p.name}</Link>
                <span>{riskScoreText(p.score)}{codes.length > 1 ? ` = ${codes.map((code) => points[code] ?? 0).join(" + ")}` : ""}</span>
                {codes.length
                  ? codes.map((code) => <small key={code}>{flagLabel(code)} +{points[code] ?? 0}: {riskFact(code, p.parts[code]!, p.role)}</small>)
                  : <small>Niciun tipar găsit</small>}
              </span>;
            })}
            {result.profileCount > result.profiles.length && <span className="how-n">Sunt prezentate primele {countWords(result.profiles.length, "profil", "profiluri")} din {count(result.profileCount)}. Pentru formula unei entități, deschide profilul din diagramă. Lista de surse include întreaga selecție.</span>}
          </span>}
        </>}>Cum ajungem la acest rezultat</Term></p>}
      <div className={`ev-tools${toolsOpen ? " is-open" : ""}`}>
      <button type="button" className="ev-tools-toggle" aria-expanded={toolsOpen} aria-controls="ev-filters ev-sort" onClick={() => setToolsOpen((open) => !open)}>Caută / filtrează</button>
      <div className="ev-filters" id="ev-filters">
        <label className="ev-search"><span>Caută în această listă</span><input type="search" value={search} maxLength={200} placeholder="Firmă, instituție, cod sau obiect…" onChange={(e) => { setSearch(e.target.value); setPage(0); }} /></label>
        {!result?.profile && (spec.dataset ?? "all") === "all" && <label><span>Ce fel de achiziții</span><select value={stream} onChange={(e) => { setStream(e.target.value); setPage(0); }}><option value="">Toate achizițiile</option><option value="da">Achizițiile directe{kinds && ` · ${count(kinds.da)}`}</option><option value="contracts">Contractele din proceduri{kinds && ` · ${count(kinds.contracts)}`}</option></select></label>}
        {/* The order beside the search and the kind, one row (Z3-03); the list's own line is only for a filtered list. */}
        <label className="ev-sort" id="ev-sort"><span>Ordonează</span><select value={`${drawerSort(sort)}:${dir}`} onChange={(e) => { const [key, direction] = e.target.value.split(":"); setSort(key as DrillSort); setDir(direction as "asc" | "desc"); setPage(0); }}>
          <option value="source:desc">Ordinea sursei</option><option value="value:desc">Valoare ↓</option><option value="value:asc">Valoare ↑</option><option value="date:desc">Cele mai recente</option><option value="date:asc">Cele mai vechi</option><option value="supplier:asc">Furnizor A–Z</option><option value="authority:asc">Instituție A–Z</option>
        </select></label>
      </div>
      <div className={`ev-list-toolbar${filtered ? " is-filtered" : ""}`}>
        <div className="ev-filtered-summary" aria-live="polite">{busy ? "Se actualizează rezultatele…" : result && !error ? <><strong>{filtered ? countWords(result.total, "potrivire", "potriviri") : records(result.total)}</strong> · <Lei value={result.value} /></> : ""}{filtered && <button type="button" onClick={reset}>Șterge filtrele listei</button>}</div>
      </div>
      </div>
      </>}
      {error && <div className="ev-error" role="alert"><p>{error}</p><button type="button" onClick={() => setRetry((v) => v + 1)}>Reîncearcă</button></div>}
      {/* A new page, order or filter of the same list: the old rows stay, dimmed, until the new ones arrive. */}
      <div className={`ev-records${busy && result ? " g-stale" : ""}`} aria-busy={busy} inert={busy}>
        {!busy && !error && result && result.rows.length === 0 && !result.held && <div className="ev-empty"><strong>Nicio înregistrare{filtered ? " pentru aceste filtre" : " în selecție"}.</strong><p>{filtered ? "Totalul selecției rămâne vizibil mai sus. Șterge filtrele pentru a reveni la toate înregistrările." : "Absența unui rezultat se referă la datele și condițiile acestei întrebări."}</p></div>}
        {result && !error && (result.rows.length > 0 || result.held) && <table className="ev-table"><caption className="ev-sr-only">Înregistrările sursă pentru {title}</caption>
          <thead><tr><th>Înregistrare</th><th>Instituție → furnizor</th><th>Valoare (lei)</th><th>Sursă</th></tr></thead>
          {/* The selection's contracts held out of the totals come first, marked (owner, 26 November 2026): beside the
              counted records, never among them; the figures above and the pages count only the rows after them. */}
          <tbody>{[...(result.held?.rows ?? []), ...result.rows].map((r, i) => {
            const links = evidenceLinks(r), exact = recordExactValue(r), note = stateNote(r), cpv = r.cpvName ?? "Categorie CPV neprecizată";
            const heading = r.title || r.cpvName || r.daCode || `Înregistrarea ${r.refId}`;
            return <tr key={recordKey(r, i)} className={r.valueHeld ? "ev-held" : undefined}>
              {/* Z3-03: the code joins the date line; the domain line goes when it repeats the title. */}
              <td data-label="Înregistrare">{r.refId ? <Link className="ev-contract-title" href={r.src === "contracts" ? `/contracte/i/${r.refId}` : `/achizitii/${r.refId}`}>{heading}</Link> : null}<span className="ev-muted ev-record-line">{r.daCode ?? `#${r.refId ?? "?"}`} · {r.src === "contracts" && !r.date ? "Dată sursă improbabilă" : date(r.date)} · {r.src === "da" ? "Achiziție directă" : "Contract"}</span>{!cpvRepeatsTitle(r.refId ? heading : null, cpv) && <span>{r.cpvCode ? <span className="ev-hint" data-hint={`CPV ${r.cpvCode}`}>{cpv}</span> : cpv}</span>}</td>
              {/* Z3-03: the buyer one quiet line, „→” the firm under it; the county only when the question leaves it open.
                  A contract with several winners is one row: the others on a line under the firm (15 December 2026). */}
              <td data-label="Instituție și furnizor"><div className="ev-party ev-party-buyer"><EntityName id={r.authorityId} role="authority">{r.authorityId ? r.authority ?? `Instituție #${r.authorityId}` : r.authority ?? "Instituție neprecizată"}</EntityName></div>{r.county && !sameCounty && <small className="ev-muted">Județul instituției: {countyName(r.county)}</small>}<div className="ev-party ev-party-supplier"><span className="ev-party-arrow" aria-hidden="true">→</span><EntityName id={r.supplierId} role="supplier">{r.supplierId ? r.supplier ?? `Furnizor #${r.supplierId}` : r.supplier ?? "Furnizor neprecizat"}</EntityName></div><CoWinners row={r} ofFirm={ofFirm} /></td>
              <td data-label="Valoare"><strong className="ev-row-value">{r.valueHeld ? <><ValueHeldMark /><span className="value-held-figure"><Lei value={r.valueExact} /></span></> : <Lei value={r.valueExact} />}</strong>{r.valueHeld && <span className="ev-muted">În afara totalului</span>}{r.valueSuspect && <span className="ev-warning">Valoare de verificat</span>}
                <details className="ev-record-details" data-only="complet"><summary>Detalii importate</summary><dl><dt>ID SEAP</dt><dd>{r.src === "da" ? r.refId : r.caNoticeId ?? "Lipsește"}</dd>{r.cpvCode && <><dt>Cod CPV</dt><dd>{r.cpvCode}</dd></>}{r.src !== "da" && <><dt>ID rând</dt><dd>{r.refId}</dd></>}{exact && <><dt>Valoare exactă</dt><dd>{exact}</dd></>}{wholeContractValue(r) !== null && <><dt>Contract integral</dt><dd><Lei value={r.contractValueFull} /></dd></>}{r.contractValueFull !== null && <><dt>Câștigători</dt><dd>{r.nWinners}</dd></>}{r.estimatedValueRon !== null && <><dt>Valoare estimată</dt><dd><Lei value={r.estimatedValueRon} /></dd></>}</dl></details>
              </td>
              <td data-label="Sursă">{note && <span className="ev-state">{note}</span>}{links.seap ? <a className="ev-seap" href={links.seap} target="_blank" rel="noopener noreferrer" aria-label={`Deschide ${r.daCode ?? r.refId} în SEAP`}>SEAP ↗</a> : <span className="ev-source-missing">Fără ID SEAP în import</span>}{links.ted && <a className="ev-ted" href={links.ted} target="_blank" rel="noopener noreferrer" aria-label="Același anunț în TED">TED ↗</a>}</td>
            </tr>;
          })}</tbody>
        </table>}
        {result && !error && result.held && result.held.contracts > new Set(result.held.rows.map((r) => r.refId)).size
          && <p className="ev-muted ev-held-more">Încă {countWords(result.held.contracts - new Set(result.held.rows.map((r) => r.refId)).size, "contract", "contracte")} din selecție stau în afara totalului, ca eroare probabilă de valoare; sunt marcate pe paginile instituțiilor.</p>}
      </div>
      {result && !error && result.total > result.pageSize && <nav className="ev-pagination" aria-label="Pagini de înregistrări"><button type="button" disabled={busy || result.page === 0} onClick={() => setPage(result.page - 1)}>← Înapoi</button><span>Pagina {count(result.page + 1)} din {count(Math.ceil(result.total / result.pageSize))}</span><button type="button" disabled={busy || (result.page + 1) * result.pageSize >= result.total} onClick={() => setPage(result.page + 1)}>Înainte →</button></nav>}
      {result && result.sourceTotal > EVIDENCE_CSV_LIMIT && <p className="ev-export-limit" data-only="complet">Export: max. 100.000 de rânduri; fișierul spune dacă e parțial.</p>}
      {exportMessage && <p className="ev-export-message" role="status">{exportMessage}</p>}
    </div>
    <footer className="ev-footer" data-only={!viewer.userId && !onSave ? "complet" : undefined}><div>{result && !busy && !connection && !peer && <FollowButton spec={spec} options={{ ...(scope ? { scope } : {}), search, state, ...(stream === "da" || stream === "contracts" ? { stream } : {}) }} title={title} label="Urmărește această selecție" blocked={watchBlocked} />}<button type="button" className="ev-export-main" disabled={!result || busy || !!exporting} onClick={() => void exportCsv("all")} data-only="complet">{exporting === "all" ? "Se exportă…" : result && result.sourceTotal > EVIDENCE_CSV_LIMIT ? "Exportă primele 100.000 · CSV" : "Exportă toate · CSV"}</button><button type="button" disabled={!result || busy || !!exporting || !filtered} onClick={() => void exportCsv("filtered")} data-only="complet">{exporting === "filtered" ? "Se exportă…" : result && result.total > EVIDENCE_CSV_LIMIT ? "Lista filtrată · primele 100.000" : "Exportă lista filtrată"}</button></div>{onSave ? <button type="button" className="ev-save" onClick={onSave}>+ Salvează în Anchete</button> : result && !busy && <ClipButton key={JSON.stringify({ queryKey, search, state, stream })} kind="query" spec={spec} label={title} snapshot={{
      title, headline: `${records(result.sourceTotal)} · ${leiRounded(result.sourceValue) ?? "—"}`,
      pills: [], evidenceScope: scope ?? null, evidenceOptions: peer?.selection.kind === "comparison" ? {} : { search, state, stream }, sourceTotal: result.sourceTotal, sourceValue: result.sourceValue,
      dateFrom: result.dateFrom, dateTo: result.dateTo, profile: result.profile, scopeNotes: result.scopeNotes,
      capturedAt: new Date().toISOString(), snapshotKind: "query-scope-and-totals",
      ...(connection ? { connection } : {}),
      ...(peer ? { peer } : {}),
      sourceUrl: (connection || peer) && typeof window !== "undefined" ? window.location.pathname + window.location.search : `/intreaba?spec=${encodeURIComponent(encodeSpec(spec))}&drill=1${scope ? `&evidence=${encodeURIComponent(JSON.stringify(scope))}` : ""}&sourceFilters=${encodeURIComponent(JSON.stringify({ search, state, stream }))}`,
    }} />}</footer>
  </dialog>;
}
