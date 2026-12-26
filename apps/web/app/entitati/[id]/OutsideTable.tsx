"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useChangedMark } from "../../../components/motion/changed";
import { useSortedColumn } from "../../../components/motion/rows";
import { cleanName, formatCalendarDate, formatRonFull } from "@/lib/format";
import RecordReal from "@/components/record/RecordReal";
import { awardUrl, daUrl } from "@/lib/elicitatie";
import { countWords } from "@/lib/ask/answer-text";
import { titleName } from "../../../lib/tidy-name";
import type { OutsideRow } from "@/lib/entity-outside";
import { OUTSIDE_PAGE_PARAM, outsideColumns } from "@/lib/entity-outside-columns";
import { outsideReasonWords } from "@/lib/outside-totals-words";
import { filterParams, readFilters, writeFilters } from "@/lib/table-filters/codec";
import { chipsOf } from "@/lib/table-filters/describe";
import type { ColumnDef, FilterState, FilterValue } from "@/lib/table-filters/types";
import ColumnFilter from "@/components/table-filters/ColumnFilter";
import FilterBand from "@/components/table-filters/FilterBand";
import { useTableFilters } from "@/components/table-filters/useTableFilters";
import EntityName from "@/components/EntityName";
import Term from "@/components/Term";
import { G, Ghost } from "@/components/ghost/Ghost";
import { FloatStatus } from "@/components/ghost/client";
import { useTip } from "../../intreaba/use-tip";
import { useEntityTable } from "./useEntityTable";
import { emptyState, statusLine } from "./tx-filters";
import Pager from "./Pager";

/**
 * „În afara totalurilor” (owner, 21 December 2026; first listed on 6 December 2026): everything of an institution or a
 * firm that no total counts, in the records table's own model: the same columns, a funnel in each filterable header,
 * sortable dates and values, 10 rows a page, cards on a phone. What sets it apart is the column „Motiv”: every row
 * says why it is not counted, on a tag that explains itself on hover or a tap, and the column filters by it. Newest
 * first. Its filters live in the address under their own names (`a-…`), beside the records table's. Nothing here is a
 * signal.
 */

interface Resp { ok: boolean; rows?: OutsideRow[]; total?: number; error?: string }

/** At most this many firms of a contract are named on an institution's row; the rest are counted. */
const NAMED = 3;

/** The words of the link to the record a reason points at. */
const REF_WORDS: Readonly<Record<string, string>> = {
  catalog_twin: "achiziția din catalog",
  contract_twin: "contractul",
  contract_repeat: "contractul",
  corrected: "corecția",
  republished: "cealaltă publicare",
};

export default function OutsideTable({ entityId, role, isAuth, initial = {}, first, initialPage = 1 }: {
  entityId: string;
  role: "furnizor" | "autoritate";
  isAuth: boolean;
  /** The filters the page's address carries (lib/entity-outside-columns.ts). */
  initial?: FilterState;
  /** Page 1 under those filters, newest first, as the server rendered it: shown without fetching it again. */
  first: { rows: OutsideRow[]; total: number };
  /** The page the address asks for (`?a-p=`), the one `first` holds. */
  initialPage?: number;
}) {
  const columns = outsideColumns(isAuth);
  // The address as the browser has it now: Back to this page restores the server's first answer, whose parameters
  // predate the filters and the page written to the address since.
  const address = useSearchParams();
  const [start] = useState(() => {
    if (!address || address.toString() === "") return { filters: initial, page: initialPage };
    const p = address.get(OUTSIDE_PAGE_PARAM) ?? "";
    return { filters: readFilters(columns, (key) => address.get(key)), page: /^[1-9]\d{0,5}$/.test(p) ? Number(p) : 1 };
  });
  const [page, setPage] = useState(start.page);
  // An address that filters the list opens on it, as the records table does; only a fresh open at the page's top.
  useEffect(() => {
    if (window.location.hash || window.scrollY > 0 || (Object.keys(start.filters).length === 0 && start.page === 1)) return;
    document.getElementById("in-afara-totalurilor")?.scrollIntoView({ block: "start" });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, at the first paint
  // The page is in the address, without a history entry per page.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (page > 1) url.searchParams.set(OUTSIDE_PAGE_PARAM, String(page)); else url.searchParams.delete(OUTSIDE_PAGE_PARAM);
    if (url.search !== window.location.search) history.replaceState(history.state, "", `${url.pathname}${url.search.replaceAll("%2C", ",")}${url.hash}`);
  }, [page]);
  const [sort, setSort] = useState<"value" | "date">("date");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const tip = useTip();
  const status = useRef<HTMLDivElement>(null);
  const facetUrl = (key: string, state: FilterState, term = "") => {
    const p = filterParams(columns, state, new URLSearchParams({ id: entityId, rol: role, optiuni: key }));
    if (term) p.set("cauta", term);
    return `/api/entity-outside?${p.toString()}`;
  };
  const filters = useTableFilters(columns, start.filters, facetUrl);
  const update = (next: FilterState) => { filters.replace(next); setPage(1); };
  const setColumn = (key: string) => (value: FilterValue | null) => { filters.set(key, value); setPage(1); };

  const url = `/api/entity-outside?${filterParams(columns, filters.state, new URLSearchParams({ id: entityId, rol: role, page: String(page), sort, dir })).toString()}`;
  // The server's first page serves only the selection it was read for (after Back the address may ask another).
  const [seed] = useState(() => (start.page === initialPage && writeFilters(columns, "", start.filters) === writeFilters(columns, "", initial)
    ? { url, data: { ok: true, rows: first.rows, total: first.total } satisfies Resp } : undefined));
  const { data, loading, error, retry } = useEntityTable<Resp>(url, seed);

  const sortBy = (key: "value" | "date") => {
    if (sort === key) setDir(dir === "desc" ? "asc" : "desc");
    else { setSort(key); setDir("desc"); }
    setPage(1);
  };
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / 10));
  const rows = data?.rows ?? [];
  const table = useRef<HTMLTableElement>(null);
  useSortedColumn(table, `${sort}:${dir}`, sort === "date" ? "tbody td.c-date" : "tbody td.c-val", !loading && rows.length > 0);
  // An address whose page is past the end opens the last one.
  useEffect(() => { if (!loading && !error && data && page > pages) setPage(pages); }, [loading, error, data, page, pages]);
  // While a new page loads, the old rows stay where they are, dimmed and out of reach; ghost rows only before the first.
  const stale = loading && rows.length > 0;
  const line = loading ? null : error ? "Lista nu a putut fi încărcată." : statusLine(total, {});
  useChangedMark(status, loading || error ? null : total, entityId);
  const [shownLine, setShownLine] = useState(line);
  if (line !== null && line !== shownLine) setShownLine(line);
  // A new page starts under the sticky header and tabs, where the reader left the old one's first row.
  const goPage = (n: number) => {
    if (loading || n < 1 || n > pages) return;
    setPage(n);
    const el = status.current;
    if (!el) return;
    const covered = (document.querySelector(".site-header")?.getBoundingClientRect().height ?? 0)
      + (document.querySelector(".subnav")?.getBoundingClientRect().height ?? 0);
    const top = el.getBoundingClientRect().top;
    if (top >= covered) return;
    window.scrollTo({ top: top + window.scrollY - covered - 12, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    el.focus({ preventScroll: true });
  };

  const column = (key: string): ColumnDef => columns.find((c) => c.key === key)!;
  const funnel = (key: string, align: "start" | "end" = "start") => (
    <ColumnFilter
      column={column(key)}
      value={filters.state[key]}
      onChange={setColumn(key)}
      facetUrl={(term) => facetUrl(key, filters.state, term)}
      onFacet={(facet) => filters.learn(key, facet)}
      align={align}
    />
  );
  const sortState = (key: "value" | "date") => (sort === key ? (dir === "desc" ? "descending" : "ascending") : "none");
  const sortArrow = (key: "value" | "date") => sort === key && <> <span className={`mo-sort-arrow${dir === "asc" ? " is-up" : ""}`} aria-hidden="true">▾</span></>;
  const nCols = 6;
  const empty = !loading && !error && rows.length === 0 ? emptyState(chipsOf(columns, filters.state, filters.labels)) : null;
  return (
    <div>
      {tip.el}
      <FilterBand columns={columns} state={filters.state} labels={filters.labels} onChange={update} />
      <div className="tx-head">
        <div className={`ask-detmeta${stale ? " g-stale" : ""}`} role="status" ref={status} tabIndex={-1}>
          {line ?? (stale ? shownLine : "Se încarcă lista…")}
          {line !== null && !error && pages > 1 && <span className="d-sr-only"> · pagina {page} din {pages}</span>}
        </div>
      </div>
      <div className={`ask-tablewrap${stale ? " g-stale" : ""}`} aria-busy={loading}>
        <table ref={table} className="ask-table ask-drill ent-tx ent-out" aria-label="În afara totalurilor">
          <thead>
            <tr>
              <th scope="col" className="col-date sortable" aria-sort={sortState("date")}>
                <span className="th-filter">
                  <button type="button" className="th-sort" onClick={() => sortBy("date")}>Data{sortArrow("date")}</button>
                  {funnel("data")}
                </span>
              </th>
              <th scope="col" className="col-why"><span className="th-filter">Motiv{funnel("motiv")}</span></th>
              <th scope="col"><span className="th-filter">{isAuth ? "Furnizor" : "Autoritate"}{funnel("partener")}</span></th>
              <th scope="col" className="col-cpv"><span className="th-filter">Obiect (CPV){funnel("cpv")}</span></th>
              <th scope="col" className="col-value num sortable" aria-sort={sortState("value")}>
                <span className="th-filter">
                  <button type="button" className="th-sort" onClick={() => sortBy("value")}>Valoare{sortArrow("value")}</button>
                  {funnel("valoare", "end")}
                </span>
              </th>
              <th scope="col" className="col-links">Sursă</th>
            </tr>
          </thead>
          {loading && rows.length === 0 ? <OutsideGhostRows n={Object.keys(filters.state).length === 0 ? Math.max(1, Math.min(10, first.total)) : 10} /> :
          <tbody inert={stale || undefined}>
            {error && (
              <tr><td colSpan={nCols} className="tx-empty"><button type="button" onClick={retry}>Reîncearcă</button></td></tr>
            )}
            {empty && (
              <tr>
                <td colSpan={nCols} className="tx-empty">
                  <span>{empty.text}</span>
                  {empty.exits.map((x) => (
                    <button key={x.id} type="button" onClick={() => update(x.without)}>Fără {x.lead ? `${x.lead} ` : ""}{x.value}</button>
                  ))}
                  {empty.exits.length > 1 && <button type="button" onClick={() => update({})}>Scoate toate</button>}
                </td>
              </tr>
            )}
            {!error && rows.map((r) => {
              const why = outsideReasonWords(r.reason);
              const named = r.parties.slice(0, NAMED), more = r.parties.length - named.length;
              const partyRole = isAuth ? "supplier" : "authority";
              const refHref = r.refDaId ? `/achizitii/${r.refDaId}` : r.refContractNatId ? `/contracte/${r.refContractNatId}` : null;
              const object = r.cpvName ?? r.cpvCode;
              return (
                <tr key={`${r.src}:${r.rid}`}>
                  <td className="c-date" title={r.src === "contract" ? "Data semnării" : r.offline ? "Data publicării" : "Data finalizării"}>
                    {r.date ? formatCalendarDate(r.date) : "Dată sursă improbabilă"}
                  </td>
                  <td className="c-why">
                    {/* The reason explains itself on hover or a tap; an administrator's written reason follows it. */}
                    <Term tip hold="box" className={`out-tag${why.doubt ? " is-doubt" : ""}`} title={why.label} text={r.note ? `${why.tip} ${r.note}` : why.tip}>{why.label}</Term>
                    {refHref && <Link prefetch={false} className="out-ref" href={refHref}>{REF_WORDS[r.reason] ?? "dovada"} →</Link>}
                  </td>
                  <td className="clip c-party" {...tip.bindClip(named.map((p) => titleName(p.name)).join(", "))}>
                    {named.length === 0 ? "—" : named.map((p, k) => (
                      <span key={p.id}>{k > 0 && ", "}<EntityName id={p.id} role={partyRole}>{cleanName(p.name ?? `Entitate #${p.id}`)}</EntityName></span>
                    ))}
                    {more > 0 && <span className="cons-line">și încă {countWords(more, "firmă", "firme")}</span>}
                  </td>
                  <td className="clip c-cpv" {...tip.bindClip(object)}>
                    {object ?? (r.title ? null : "—")}
                    {/* What was bought, as the source publishes it: one line, whole on hover. */}
                    {r.title && <span className="tx-title" title={r.title}>{cleanName(r.title)}</span>}
                    {r.src === "da" && r.offline && <Term tip hold="box" id="achizitie-offline" className="package-tag sm">offline</Term>}
                  </td>
                  <td className="num c-val">
                    <span className="c-val-main">
                      {r.valueRon != null && r.valueRon > 0
                        ? <RecordReal value={r.valueRon} date={r.date} seap={formatRonFull(r.valueRon)} shown={formatRonFull(r.valueRon)} />
                        : r.valueRon != null ? formatRonFull(r.valueRon) : "—"}
                    </span>
                    {r.reason === "framework" && r.nWinners > 1 && <span className="cons-line">plafon pentru {r.nWinners} firme</span>}
                  </td>
                  <td className="c-links">
                    {r.src === "contract" ? (
                      r.natId ? (
                        <>
                          <Link prefetch={false} href={`/contracte/${r.natId}`}>detalii →</Link>
                          {r.caNoticeId && <a className="tx-seap" href={awardUrl(r.caNoticeId)} target="_blank" rel="noopener noreferrer">SEAP ↗</a>}
                        </>
                      ) : r.caNoticeId ? <a href={awardUrl(r.caNoticeId)} target="_blank" rel="noopener noreferrer">anunț ↗</a> : "—"
                    ) : (
                      <>
                        <Link prefetch={false} href={`/achizitii/${r.rid}`}>detalii →</Link>
                        <a className="tx-seap" href={daUrl(r.rid)} target="_blank" rel="noopener noreferrer">SEAP ↗</a>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>}
        </table>
      </div>
      {stale && <FloatStatus>Se încarcă lista…</FloatStatus>}
      <Pager page={page} pages={pages} busy={loading} onPage={goPage} label="Paginile listei „În afara totalurilor”" />
    </div>
  );
}

/** The rows before the first answer (a retry after an error): the real row and cell classes, with a typical row's lines. */
function OutsideGhostRows({ n }: { n: number }) {
  return (
    <Ghost as="tbody" name="outside" wait="client" label="Se încarcă lista…">
      <G.Rows n={n} as="tr" cells={(i) => <>
        <td className="c-date"><G.Line w="76%" /></td>
        <td className="c-why"><G.Line w={i % 2 === 0 ? "82%" : "60%"} inline /></td>
        <td className="c-party"><G.Line w={i % 3 === 1 ? "58%" : "88%"} /></td>
        <td className="c-cpv"><G.Line w="82%" /><G.Line w="48%" /></td>
        <td className="num c-val"><G.Line w="70%" inline /></td>
        <td className="c-links"><G.Line w="64%" /></td>
      </>} />
    </Ghost>
  );
}
