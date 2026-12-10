"use client";

import { useState } from "react";
import Link from "next/link";
import { cleanName, formatCalendarDate, formatRonFull } from "@/lib/format";
import RecordReal from "@/components/record/RecordReal";
import { awardUrl } from "@/lib/elicitatie";
import { countWords } from "@/lib/ask/answer-text";
import { procedureLabel } from "@/lib/record-labels";
import type { OutsideRow } from "@/lib/entity-outside";
import { outsideInDoubt, outsideWords } from "@/lib/outside-totals-words";
import EntityName from "@/components/EntityName";
import Term from "@/components/Term";
import { G, Ghost } from "@/components/ghost/Ghost";
import { FloatStatus } from "@/components/ghost/client";
import { useEntityTable } from "./useEntityTable";
import Pager from "./Pager";

/**
 * „În afara totalurilor” (owner, 6 December 2026): an institution's or a firm's framework agreements and the
 * publications SEAP names in two ways, newest first, 10 a page. Each row says what it is on a tag that explains itself
 * on hover or a tap, and its amount says it is not counted. Nothing here is a signal.
 */

interface Resp { ok: boolean; rows?: OutsideRow[]; total?: number; error?: string }

/** At most this many firms of a framework are named on an institution's row; the rest are counted. */
const NAMED = 3;

export default function OutsideTable({ entityId, role, isAuth, initial }: {
  entityId: string;
  role: "furnizor" | "autoritate";
  isAuth: boolean;
  /** Page 1 as rendered by the server, so it is not fetched twice. */
  initial: { rows: OutsideRow[]; total: number };
}) {
  const [page, setPage] = useState(1);
  const urlFor = (n: number) => `/api/entity-outside?${new URLSearchParams({ id: entityId, rol: role, page: String(n) }).toString()}`;
  const [first] = useState(() => ({ url: urlFor(1), data: { ok: true, rows: initial.rows, total: initial.total } as Resp }));
  const { data, loading, error, retry } = useEntityTable<Resp>(urlFor(page), first);
  const rows = data?.rows ?? [];
  const stale = loading && rows.length > 0;
  // The count keeps its words while another page loads: they do not change with the page.
  const [total, setTotal] = useState(initial.total);
  if (!loading && data?.total !== undefined && data.total !== total) setTotal(data.total);
  const pages = Math.max(1, Math.ceil(total / 10));

  return (
    <div className="ent-out-wrap">
      <p className={`hint${stale ? " g-stale" : ""}`} role="status">
        {error ? "Lista nu a putut fi încărcată." : countWords(total, "publicație", "publicații")}
      </p>
      {stale && <FloatStatus>Se încarcă pagina {page}…</FloatStatus>}
      <div className={`ask-tablewrap${stale ? " g-stale" : ""}`} aria-busy={loading}>
        <table className="ask-table ent-out" aria-label="În afara totalurilor">
          <thead>
            <tr>
              <th scope="col" className="col-date">Data</th>
              <th scope="col">Ce și {isAuth ? "cu cine" : "de la cine"}</th>
              <th scope="col" className="num">Valoare</th>
              <th scope="col" className="col-links">Sursă</th>
            </tr>
          </thead>
          {loading && rows.length === 0 ? (
            <Ghost as="tbody" name="outside" wait="client" label="Se încarcă lista…">
              {Array.from({ length: Math.min(10, Math.max(1, total)) }, (_, i) => (
                <tr key={i}><td><G.Line w="9ch" /></td><td><G.Line w="70%" /></td><td className="num"><G.Line w="9ch" /></td><td><G.Line w="6ch" /></td></tr>
              ))}
            </Ghost>
          ) : (
          <tbody inert={stale || undefined}>
            {error && <tr><td colSpan={4} className="tx-empty">{error} <button type="button" onClick={retry}>Reîncearcă</button></td></tr>}
            {!error && rows.map((r) => {
              const words = outsideWords(r.kind);
              const named = r.parties.slice(0, NAMED), more = r.parties.length - named.length;
              const procedure = procedureLabel(r.procedureType);
              return (
                <tr key={r.contractId}>
                  <td className="c-date" title="Data semnării">{r.date ? formatCalendarDate(r.date) : "Dată sursă improbabilă"}</td>
                  <td className="c-what">
                    <span className="out-head">
                      <span className="out-title">{r.title ? cleanName(r.title) : r.cpvName ?? "Fără titlu în sursă"}</span>
                      <Term tip hold="box" className={`out-tag${outsideInDoubt(r.kind) ? " is-doubt" : ""}`} title={words.label} text={words.tip}>{words.label}</Term>
                    </span>
                    <span className="out-sub">
                      {named.map((p, k) => <span key={p.id}>{k > 0 && ", "}<EntityName id={p.id} role={isAuth ? "supplier" : "authority"}>{cleanName(p.name ?? `Entitate #${p.id}`)}</EntityName></span>)}
                      {more > 0 && ` și încă ${countWords(more, "firmă", "firme")}`}
                      {procedure && <> · {procedure}</>}
                      {r.title && r.cpvName && <> · {r.cpvName}</>}
                    </span>
                  </td>
                  <td className="num c-val">
                    {/* One record keeps its SEAP value; with the inflation adjustment on, the figure opens its
                        explanation, „Ajustat la inflație: ≈ … lei 2025”, on hover, focus or a tap (lib/sum-mode.ts). */}
                    <RecordReal value={r.valueRon} date={r.date} seap={formatRonFull(r.valueRon)} shown={formatRonFull(r.valueRon)} />
                    <span className="out-sub">{r.nWinners > 1 ? `nenumărați · plafon pentru ${r.nWinners} firme` : "nenumărați"}</span>
                  </td>
                  <td className="c-links">
                    {r.natId ? (
                      <>
                        <Link prefetch={false} href={`/contracte/${r.natId}`}>detalii →</Link>
                        {r.caNoticeId && <a className="tx-seap" href={awardUrl(r.caNoticeId)} target="_blank" rel="noopener noreferrer">SEAP ↗</a>}
                      </>
                    ) : r.caNoticeId ? <a href={awardUrl(r.caNoticeId)} target="_blank" rel="noopener noreferrer">anunț ↗</a> : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
          )}
        </table>
      </div>
      <Pager page={page} pages={pages} busy={loading} onPage={setPage} label="Paginile listei „În afara totalurilor”" />
    </div>
  );
}
