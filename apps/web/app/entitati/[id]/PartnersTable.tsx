"use client";

import { useState, type CSSProperties } from "react";
import Link from "next/link";
import { formatRon} from "@/lib/format";
import { titleName } from "../../../lib/tidy-name";
import { useTip } from "../../intreaba/use-tip";
import type { Partner } from "@/lib/marts";
import { useEntityTable } from "./useEntityTable";
import { ESTIMATED_SHARES, ESTIMATED_SHARES_TIP, WITH_OTHERS, WITH_OTHERS_TIP } from "@/lib/consortium";
import Term from "@/components/Term";
import { StillStack } from "@/components/still/Still";
import { G, Ghost, rankWidth } from "@/components/ghost/Ghost";
import { FloatStatus } from "@/components/ghost/client";
import Pager from "./Pager";
import TableLink from "./TableLink";
import { countWords, wholeShare } from "@/lib/ask/answer-text";

/**
 * "Principalele autorități / Principalii furnizori" — paginated counterparty
 * list (10/page, both channels); each row's records open in the table below, on this page (UX audit
 * Z5-12, 16 November 2026: no longer Întreabă's drawer, which the table's head still offers).
 *
 * Two kinds of list (owner, 15 December 2026). An institution's firms are a breakdown of its total: each firm's part
 * with its percentage, a contract with several winners split equally between them, and a row with such shares marked
 * „estimat”. The institutions of a firm that won contracts with other winners (`own`) are the firm's own numbers:
 * what it won there alone plus the whole value of the contracts won with others, largest first, the bar against the
 * list's largest row with the second part drawn lighter inside an outline, and no percentage (the contracts' whole
 * value is in the numbers of every winner). A firm that always won alone keeps the list it had.
 * Another page keeps the shown rows in place, dimmed, under a floating status (owner, 6 November 2026); ghost rows only
 * when there are none to keep (a retry after an error).
 */

interface Resp {
  ok: boolean;
  rows?: Partner[];
  total?: number;
  error?: string;
}

export default function PartnersTable({
  entityId,
  role,
  isAuth,
  own = false,
  initial,
  adjusted = false,
  page: sharedPage,
  onPage,
}: {
  entityId: string;
  /** Kept for the callers; the rows no longer build Întreabă links. */
  entityName?: string;
  role: "furnizor" | "autoritate";
  isAuth: boolean;
  /** A firm that won contracts with other winners: the rows are its own numbers, not parts of a whole. */
  own?: boolean;
  /** Page 1 as rendered by the server (also feeds "Pe scurt"), so it is not fetched twice. */
  initial?: { rows: Partner[]; total: number };
  /** The list at the base year's prices (lib/sum-mode.ts): ranked by the adjusted value. */
  adjusted?: boolean;
  /** The page, when two readings of the list turn together (PartnersPair); its own otherwise. */
  page?: number;
  onPage?: (page: number) => void;
}) {
  const [ownPage, setOwnPage] = useState(1);
  const page = sharedPage ?? ownPage, setPage = onPage ?? setOwnPage;
  // Another page's rows are new: they enter shorter and together (owner, 6 November 2026); the first page's bars grow
  // top to bottom when the list first comes into view.
  const [paged, setPaged] = useState(false);
  const turn = (to: number) => { setPaged(true); setPage(to); };
  const tip = useTip();
  const urlFor = (n: number) => `/api/entity-partners?${new URLSearchParams({ id: entityId, rol: role, page: String(n), ...(adjusted ? { sume: "ajustat" } : {}) }).toString()}`;
  const [first] = useState(() => (initial ? { url: urlFor(1), data: { ok: true, rows: initial.rows, total: initial.total } as Resp } : undefined));
  const { data, loading, error, retry } = useEntityTable<Resp>(urlFor(page), first);

  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / 10));
  const rows = data?.rows ?? [];
  const stale = loading && rows.length > 0;
  // The count keeps its words while another page loads: they do not change with the page.
  const [shownTotal, setShownTotal] = useState(total);
  if (!loading && total !== shownTotal) setShownTotal(total);

  return (
    <div>
      {tip.el}
      <div className="ent-partners-head">
        <p className={`hint${stale ? " g-stale" : ""}`} role="status">
          {stale ? countWords(shownTotal, "partener", "parteneri") : loading ? "Se încarcă partenerii…" : error ? "Partenerii nu au putut fi încărcați." : countWords(total, "partener", "parteneri")}
        </p>
        {/* The bars' two parts, named once on the count's line; the one explanation of the second is on its "?". */}
        {own && <p className="ent-partners-key ent-tip">
          <span><i className="ent-sw ent-sw-alone" aria-hidden="true" />singură</span>
          <span><i className="ent-sw ent-sw-joint" aria-hidden="true" />{WITH_OTHERS} <Term tip title={WITH_OTHERS_TIP.title} text={WITH_OTHERS_TIP.text} /></span>
        </p>}
      </div>
      {loading && rows.length === 0 ? <PartnersGhost /> :
      <div className={`bars ent-partners${paged ? " is-paged" : ""}${stale ? " g-stale" : ""}`} aria-busy={loading} inert={stale || undefined} data-chart>
        {error && <p className="county">{error} <button type="button" onClick={retry}>Reîncearcă</button></p>}
        {!loading && !error && rows.length === 0 && <p className="county">Niciun partener înregistrat.</p>}
        {!error && rows.map((p, i) => {
          // A firm's own row: what it won there with other winners, and alone.
          const joint = own ? Math.min(p.totalRon, p.jointRon ?? 0) : 0, alone = p.totalRon - joint;
          return (
          <div className="bar-row ent-tip" key={p.partnerId}>
            <div className="bar-label" {...tip.bindClip(titleName(p.partnerName))}>
              {p.partnerId !== "0" ? <Link prefetch={false} href={`/entitati/${p.partnerId}`}>{p.partnerName ? titleName(p.partnerName) : `Entitate #${p.partnerId}`}</Link> : <span>Partener neidentificat</span>}
              {/* Beside the name, not in the value column, so every row's bar and value stay aligned (owner, 4 November 2026).
                  Only in a breakdown: a firm's part of an institution's total that includes estimated equal shares. */}
              {isAuth && p.nConsortium > 0 && <Term tip hold="box" title={ESTIMATED_SHARES_TIP.title} text={ESTIMATED_SHARES_TIP.text} className="cons-tag">{ESTIMATED_SHARES}</Term>}
            </div>
            <div className="bar-track">
              {own
                // One bar of two parts, grown as one piece.
                ? <div className="bar-own cm-x" style={{ width: `${Math.min(100, (p.ofTop ?? 0) * 100)}%`, "--i": i } as CSSProperties}>
                    {alone > 0 && <i className="bar-alone" style={{ flexGrow: alone }} />}
                    {joint > 0 && <i className="bar-joint" style={{ flexGrow: joint }} />}
                  </div>
                : <div className="bar-fill cm-x" style={{ width: `${Math.min(100, p.pct * 100)}%`, "--i": i } as CSSProperties} />}
            </div>
            <div className="bar-val">
              {/* A firm's own total at an institution is not a percentage of anything; where part of it was won with
                  other winners, the value says both parts on hover, focus or a tap. */}
              {!own ? <span className="v">{formatRon(p.totalRon)} · {wholeShare(p.pct)}</span>
                : joint > 0 ? <Term tip hold="line" className="v bar-own-val" title={p.partnerName ? titleName(p.partnerName) : "Aici"}
                    text={`${alone > 0 ? `Singură: ${formatRon(alone)}\n` : ""}Cu alți câștigători: ${formatRon(joint)}\n${WITH_OTHERS_TIP.text}`}>{formatRon(p.totalRon)}</Term>
                : <span className="v">{formatRon(p.totalRon)}</span>}
            </div>
            <div className="bar-go">
              {/* The partner's records in the table below, on this page (UX audit Z5-12); one word for them (Z5-07). */}
              {p.partnerId !== "0" ? (
                <TableLink href={`?${isAuth ? "furnizor" : "autoritate"}=${p.partnerId}#achizitii`} filter={{ partener: { kind: "pick", values: [p.partnerId] } }}>
                  {countWords(p.n, "înregistrare", "înregistrări")} →
                </TableLink>
              ) : (
                <span className="county">{countWords(p.n, "înregistrare", "înregistrări")}</span>
              )}
            </div>
          </div>
          );
        })}
      </div>}
      {stale && <FloatStatus>Se încarcă partenerii…</FloatStatus>}
      <Pager page={page} pages={pages} busy={loading} onPage={turn} label="Paginile partenerilor" />
    </div>
  );
}

/** Ten rows of the list before its first answer: the real row, label, track and value classes. Shown after 120 ms. */
function PartnersGhost() {
  return (
    <Ghost className="bars ent-partners" name="entity-partners" wait="client">
      <G.Rows n={10} as="div" className="bar-row" cells={(i) => <>
        <div className="bar-label"><G.Line w={rankWidth(i, 86, 5, 48)} /></div>
        <div className="bar-track g-quiet" />
        <div className="bar-val"><G.Line w="96px" inline /></div>
        <div className="bar-go"><G.Line w="88px" inline /></div>
      </>} />
    </Ghost>
  );
}

/**
 * The list in both readings (lib/sum-mode.ts): as in SEAP and ranked again by the adjusted value. Both are laid out in
 * the same place and turn their pages together, so the list is the same height whichever is shown and the page does not
 * move when the inflation adjustment is turned (owner, 10 December 2026). Without the adjusted first page, one list.
 */
export function PartnersPair({ initial, initialReal, ...list }: {
  entityId: string; entityName?: string; role: "furnizor" | "autoritate"; isAuth: boolean; own?: boolean;
  initial?: { rows: Partner[]; total: number }; initialReal?: { rows: Partner[]; total: number } | null;
}) {
  const [page, setPage] = useState(1);
  if (!initialReal) return <PartnersTable {...list} {...(initial ? { initial } : {})} />;
  return <StillStack
    nominal={<PartnersTable {...list} {...(initial ? { initial } : {})} page={page} onPage={setPage} />}
    real={<PartnersTable {...list} initial={initialReal} adjusted page={page} onPage={setPage} />} />;
}
