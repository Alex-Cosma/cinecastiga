import ValueHeldMark from "@/components/ValueHeldMark";
import type { Metadata } from "next";
import { cache } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getAwardNoticeDetail, type AwardNoticeDetail } from "@/lib/marts";
import { CONTRACT_DATE_FLOOR } from "@seap/db";
import { formatRonFull, formatInt, formatCalendarDate, cleanName, countyLabel } from "@/lib/format";
import { titleName } from "../../../lib/tidy-name";
import { leiRounded } from "@/lib/lei";
import { awardUrl } from "@/lib/elicitatie";
import { isGenericTitle, lotTitle, meaningfulLot, noticeGapNote, procedureLabel, recordHeadline } from "@/lib/record-labels";
import { awardValueLabel, noticeContractsNote } from "@/lib/risk-presentation";
import { countWords } from "@/lib/ask/answer-text";
import { tedNoticeUrl, tedPublicationNumber } from "@/lib/record-context";
import ClipButton from "@/components/ClipButton";
import EntityName from "@/components/EntityName";
import Term from "@/components/Term";
import Lei from "@/components/Lei";
import { GLOSSARY } from "@/lib/glossary";
import { LOT_COLUMNS } from "@/lib/notice-lots-columns";
import { readFilters } from "@/lib/table-filters/codec";
import { UrlFilterBand, UrlFunnel } from "@/components/table-filters/UrlFilters";
import { PendingRegion } from "@/components/ghost/client";
import ListPager from "@/components/record/ListPager";
import SeapDetails from "@/components/record/SeapDetails";
import RecordReal from "@/components/record/RecordReal";
import { StillSum } from "@/components/still/Still";
import { Facts, RecordHead, RecordPage, RecordSection, SignalList, Sources, type Source } from "@/components/record/Record";
import RecordTitle from "@/components/record/RecordTitle";
import "@/components/record/record-pages.css";
import "./notice.css";
import { NOTICE_PAGE_SIZE, noticePage, noticePages } from "./paging";

/**
 * Award-notice page, the "mother" of its contracts: one procedure, N records, keyed by SICAP's ca_notice_id. Each
 * record links to its /contracte page; ten a page, via ?p= (owner, 18 November 2026). SEAP republishes an award
 * notice under the same number when it adds call-offs; the date shown is this version's, next to the first contract
 * across its versions (owner, 21 October 2026). Record template of 7 November 2026.
 */

export const dynamic = "force-dynamic";

/** One read per request and address: the tab title and the page share it (the query string keys the filters). */
const noticeDetail = cache((caid: string, query: string) => {
  const sp = Object.fromEntries(new URLSearchParams(query));
  return getAwardNoticeDetail(caid, noticePage(sp["p"]), NOTICE_PAGE_SIZE, readFilters(LOT_COLUMNS, (key) => sp[key]));
});
const queryOf = (sp: Record<string, string | undefined>) => new URLSearchParams(Object.entries(sp).filter((e): e is [string, string] => e[1] !== undefined)).toString();

/** The title most of the notice's records carry, when at least half do: what the procedure is called (Z7-19, Z7-22). */
const sharedTitle = (n: AwardNoticeDetail) => n.commonTitle && n.nLots > 0 && n.commonTitle.n * 2 >= n.nLots ? n.commonTitle.title : null;

/**
 * The notice's title (UX audit Z7-19): its own in SEAP, else the title its records share, cleaned as on a contract,
 * and only then the CPV category (a generic title like "Contract" falls through; record-labels isGenericTitle).
 */
const headlineOf = (n: AwardNoticeDetail) => recordHeadline({ title: n.awardTitle, noticeTitle: sharedTitle(n), cpvName: n.cpvName, noticeNo: n.noticeNo, kind: `Anunț de atribuire ${n.noticeNo ?? n.caNoticeId}` });
const fold = (t: string | null | undefined) => (t ?? "").trim().replace(/\s+/g, " ").toLowerCase();

export async function generateMetadata({ params, searchParams }: { params: Promise<{ caid: string }>; searchParams: Promise<Record<string, string | undefined>> }): Promise<Metadata> {
  const n = await noticeDetail((await params).caid, queryOf(await searchParams));
  return n ? { title: `${cleanName(headlineOf(n)).slice(0, 70)} · ${titleName(n.authority?.name) || "anunț de atribuire"}` } : {};
}

export default async function NoticePage({ params, searchParams }: {
  params: Promise<{ caid: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { caid } = await params;
  const sp = await searchParams;
  // The records' column funnels (owner, 4 November 2026; lib/notice-lots-columns.ts) and the page, from the address.
  const n = await noticeDetail(caid, queryOf(sp));
  if (!n) notFound();

  const ted = n.tedNoticeNo ? tedPublicationNumber(n.tedNoticeNo) : null;
  const pages = noticePages(n.nShown, n.pageSize);
  const scope = { caid: String(caid) };
  // No #anchor in the address: the pager brings the list into view from code, so Back from a record returns to its row
  // (UX audit Z7-20).
  const pageHref = (p: number) => {
    const q = new URLSearchParams(Object.entries(sp).filter((e): e is [string, string] => e[1] !== undefined));
    q.set("p", String(p));
    return `?${q.toString()}`;
  };
  // Rows that carry the notice's shared title show their lot instead, the shared title said once above (Z7-22).
  const shared = sharedTitle(n);
  const rowLot = (l: AwardNoticeDetail["lots"][number]) => shared && n.commonTitle!.n >= 2 && fold(l.title) === fold(shared) ? lotTitle(l.lotsCaption) : null;
  const anyLotRow = n.lots.some((l) => rowLot(l));
  const none = n.nLots === 0;
  const headline = cleanName(headlineOf(n));
  const procedure = procedureLabel(n.procedureType);
  // Sums to the leu, the exact amount on hover or tap (Decision A, owner, 20 November 2026), as on the contract and the
  // acquisition.
  const lei = (value: string) => <Lei value={value} />;
  const e = n.exact;
  const offers = e.lowestOffer != null && e.highestOffer != null && Number(e.highestOffer) > 0
    ? (Number(e.lowestOffer) === Number(e.highestOffer) ? lei(e.lowestOffer) : <>{lei(e.lowestOffer)} – {lei(e.highestOffer)}</>) : null;
  const awarded = e.award != null && Number(e.award) > 0 ? e.award : null;
  // The contracts found against the value the notice declares, when both count the same things (Z7-09).
  const gapNote = noticeGapNote(e);
  // The head's sum of several records at the base year's prices (lib/sum-mode.ts); one record alone keeps its value.
  const totalReal = e.total != null && e.totalReal != null && (e.nTotal ?? 0) > 1 && leiRounded(e.totalReal) !== leiRounded(e.total) ? Number(e.totalReal).toFixed(2) : null;
  const sources: Source[] = [
    { href: awardUrl(n.caNoticeId), label: `Anunțul de atribuire${n.noticeNo ? ` ${n.noticeNo}` : ""} în SEAP`, external: true },
    ...(ted ? [{ href: tedNoticeUrl(ted)!, label: `Publicarea în TED ${ted}`, external: true }] : []),
  ];

  return (
    <RecordPage className="record-entry notice-record">
      <RecordHead
        title={headline}
        heading={<RecordTitle>{headline}</RecordTitle>}
        parties={n.authority ? <><EntityName id={n.authority.entityId} role="authority">{cleanName(n.authority.name)}</EntityName>{countyLabel(n.authority.county) && <span className="record-quiet"> ({countyLabel(n.authority.county)})</span>} {none ? " a publicat anunțul" : <> a atribuit {n.nLots === 1 ? "o înregistrare" : countWords(n.nLots, "înregistrare", "înregistrări")}</>}</> : null}
        value={{
          // No contract found is said in words, in body type, not as a figure (Z7-10, Z7-21).
          amount: e.total != null ? (totalReal ? <StillSum nominal={lei(e.total)} real={lei(totalReal)} /> : lei(e.total)) : <span className="record-amount-words is-quiet">{none ? "Niciun contract găsit" : "Nicio valoare identificată"}</span>,
          // "nu e plată" once on the page, beside the figure (Z7-08, Z7-09).
          // The ceilings' sum is in the label's "?", which already says they are separate (owner, 17 November 2026).
          // The "?" stays on the line of the words before it (polish H2, 20 November 2026: it fell alone onto a line).
          label: (() => {
            const why = e.frameworks != null
              ? <Term tip title={GLOSSARY["comenzi-identificate"].title} text={`${GLOSSARY["comenzi-identificate"].text} Plafoane de acord-cadru publicate: ${leiRounded(e.frameworks)}.`} />
              : <Term tip id="comenzi-identificate" />;
            return e.total != null
              ? <>Contracte și comenzi identificate <span className="record-not-paid is-line">nu e plată {why}</span></>
              : <>Contracte și comenzi <span className="record-nowrap">identificate {why}</span></>;
          })(),
        }}
        meta={[
          <span className="record-kind" key="k">Anunț de atribuire</span>,
          // The procedure is in Atribuirea (Z7-07); on a phone the number gives way (it is in Sources). Complet only
          // (owner, 18 November 2026).
          n.noticeNo && { only: "complet", node: <span key="n" className={n.versionDate ? "record-meta-wide" : undefined}>{n.noticeNo}</span> },
          n.versionDate && <span key="v">Versiunea din {formatCalendarDate(n.versionDate)}</span>,
        ]}
        actions={<>
          <a className="record-seap" href={awardUrl(n.caNoticeId)} target="_blank" rel="noopener noreferrer">Verifică în SEAP <span aria-hidden="true">↗</span><span className="sr-only"> (anunțul de atribuire, filă nouă)</span></a>
          <ClipButton kind="notice" refId={String(caid)} label={headline} />
        </>}
      />

      {/* The award's signals, as on its contracts (Z7-18): whoever arrives on the notice first sees the lead. */}
      <SignalList flags={n.flags} authorityId={n.authority?.entityId ?? null} modeMarks
        fallbackEvidence={(f) => f.evidence?.["value"] != null ? <>{procedureLabel(String(f.evidence?.["procedure"] ?? n.procedureType ?? ""))} · {awardValueLabel(f.evidence)}: {formatRonFull(Number(f.evidence?.["value"]))}{noticeContractsNote(f.evidence!) ? ` · ${noticeContractsNote(f.evidence!).trim()}` : ""}</> : null} />

      {/* The declared value against the one found, the offers, the procedure, the versions: Complet only (owner, 18 November 2026). */}
      <RecordSection id="atribuire" title="Atribuirea" only="complet">
        <Facts facts={[
          // The note under it sets SEAP's own figures against each other; while the head's sum is adjusted, the label's
          // explanation says they are not (inside the tip: nothing is added to the page; owner, 10 December 2026).
          awarded && { label: gapNote && totalReal
            ? <StillSum nominal={<Term hold="line" tip id="valoare-atribuita">Valoarea atribuită în anunț</Term>}
                real={<Term hold="line" tip title={GLOSSARY["valoare-atribuita"].title} text={`${GLOSSARY["valoare-atribuita"].text} Diferența față de contractele găsite e calculată pe sumele din SEAP: neajustat.`}>Valoarea atribuită în anunț</Term>} />
            : <Term hold="line" tip id="valoare-atribuita">Valoarea atribuită în anunț</Term>, value: <>{lei(awarded)}{gapNote && <small>{gapNote}</small>}</>, wide: !!gapNote },
          offers && { label: <Term hold="line" tip title="Oferte" text={Number(e.lowestOffer) === Number(e.highestOffer) ? "Cea mai mică = cea mai mare." : "De la cea mai mică la cea mai mare."}>Oferte</Term>, value: offers },
          procedure && { label: <Term hold="line" tip id="contract-procedura">Procedura</Term>, value: procedure },
          (n.cpvName || n.cpvCode) && { label: "Domeniu CPV", value: n.cpvName ?? <span className="record-quiet">Denumire neprecizată</span> },
          // Only a notice with several records has a "first" one (Z7-29).
          n.nLots > 1 && { label: "Primul contract din anunț", value: n.firstContractDate ? formatCalendarDate(n.firstContractDate) : <span className="record-quiet">Fără dată plauzibilă</span> },
          // That the republications are not added up is said by this label's explanation (owner, 17 November 2026).
          n.versions.length > 1 && { label: <Term hold="line" tip title={GLOSSARY["versiuni-anunt"].title} text={`${GLOSSARY["versiuni-anunt"].text} Republicările aceluiași anunț nu se adună.`}>Versiuni SEAP</Term>, wide: true, value: n.versions.map((v, i) => <span key={v.caNoticeId}>{i > 0 && ", "}{v.caNoticeId === n.caNoticeId
            ? <span aria-current="page">{formatCalendarDate(v.versionDate)} (aceasta)</span>
            : <Link prefetch={false} href={`/anunturi/${v.caNoticeId}`}>{formatCalendarDate(v.versionDate)}</Link>}</span>) },
        ]} />
        <SeapDetails facts={[
          n.cpvCode && { label: "Cod CPV", value: n.cpvCode },
          { label: "ID SEAP al anunțului", value: n.caNoticeId },
        ]} />
      </RecordSection>

      {/* The funnels and the pager keep the records in place, dimmed, while the next ones come (owner, 6 November 2026). */}
      <PendingRegion as="section" className="record-section notice-lots" label="Se încarcă înregistrările…">
        <h2 id="inregistrari" className="list-anchor">Înregistrările din acest anunț</h2>
        {none ? <div className="record-empty">
          <p>Nu am găsit contractele acestui anunț în date.</p>
          <p>Pot lipsi din arhiva colectată sau pot fi publicate altfel în SEAP. <a href={awardUrl(n.caNoticeId)} target="_blank" rel="noopener noreferrer">Vezi anunțul în SEAP <span aria-hidden="true">↗</span><span className="sr-only"> (filă nouă)</span></a></p>
        </div> : <>
        <UrlFilterBand table="loturi" scope={scope} />
        {(pages > 1 || n.nShown !== n.nLots) && (
          <p className="record-lead">
            {n.nShown !== n.nLots ? `${formatInt(n.nShown)} din ${countWords(n.nLots, "înregistrare", "înregistrări")}` : countWords(n.nLots, "înregistrare", "înregistrări")}
            {pages > 1 ? ` · pagina ${n.page} din ${formatInt(pages)}` : ""} · ordonate după valoare
          </p>
        )}
        {/* Said once above the rows, unless it is already the page's title. */}
        {anyLotRow && fold(cleanName(shared)) !== fold(headline) && <p className="record-shared-title"><span>{n.commonTitle!.n === n.nLots ? "Titlul comun al loturilor" : `Titlul a ${countWords(n.commonTitle!.n, "înregistrare", "înregistrări")} din ${formatInt(n.nLots)}`}</span> {cleanName(shared)}</p>}
        <table className="record-lots">
          <thead>
            <tr>
              <th scope="col"><UrlFunnel table="loturi" column="tip" label="Obiect · tip" scope={scope} /></th>
              <th scope="col"><UrlFunnel table="loturi" column="castigator" label="Câștigător" scope={scope} /></th>
              <th scope="col"><UrlFunnel table="loturi" column="data" label="Data" scope={scope} /></th>
              <th scope="col" className="lot-value"><UrlFunnel table="loturi" column="valoare" label="Valoare" align="end" scope={scope} /></th>
            </tr>
          </thead>
          <tbody>
            {n.lots.map((l) => {
              const lot = rowLot(l);
              // The row's kind qualifies its value and stays; its number exists only in Complet (owner, 18 November 2026).
              const kinds = [l.financialKind === "framework" && "plafon de acord-cadru", l.financialKind === "calloff" && "comandă subsecventă", l.financialKind === "amendment" && "act adițional, neadăugat", l.financialKind === "review" && "tip contrazis de titlu", l.temporarilyExcluded && "exclus temporar din totaluri"].filter(Boolean).join(" · ");
              return <tr key={l.natId}>
                <th scope="row" className="lot-object">
                  <Link prefetch={false} href={`/contracte/${l.natId}`} title={lot ? cleanName(l.title) : undefined}>{lot
                    ? <>{lot.no && <span className="lot-no">Lot {lot.no}</span>}{cleanName(lot.object)}</>
                    : cleanName(isGenericTitle(l.title) ? meaningfulLot(l.lotsCaption, null) ?? l.title : l.title) || (l.contractNo ? `Contractul nr. ${l.contractNo}` : "Contractul")}</Link>
                  <small data-only={kinds ? undefined : "complet"}>{l.contractNo && <span data-only="complet">nr. {l.contractNo}{kinds && " · "}</span>}{kinds}</small>
                </th>
                <td data-label="Câștigător">
                  {l.winners.length === 0 ? "—" : l.winners.map((w, i) => (
                    <span key={w.entityId}>{i > 0 && ", "}<EntityName id={w.entityId} role="supplier">{cleanName(w.name)}</EntityName></span>
                  ))}
                </td>
                <td data-label="Data">{l.contractDate ? formatCalendarDate(l.contractDate.slice(0, 10)) : "—"}{l.contractDate && l.contractDate < CONTRACT_DATE_FLOOR && <small> dată improbabilă</small>}</td>
                {/* A contract held out of the totals (owner, 26 November 2026): the icon, and the source's value struck through. */}
                <td data-label="Valoare" className="lot-value">{l.valueHeld && <ValueHeldMark />}{/* One record keeps its SEAP value and its place in the list; while the inflation adjustment is on, the same
                    amount at the base year's prices is in the value's explanation (a line under it would grow the row). */}
                  {!l.valueHeld && l.contractDate && l.contractDate >= CONTRACT_DATE_FLOOR
                    ? <RecordReal value={l.contractValue} date={l.contractDate} seap={<span>{formatRonFull(l.contractValue)}</span>} shown={formatRonFull(l.contractValue)} />
                    : <span className={l.valueHeld ? "value-held-figure" : undefined}>{formatRonFull(l.contractValue)}</span>}</td>
              </tr>;
            })}
          </tbody>
        </table>
        {n.lots.length === 0 && n.nShown !== n.nLots && <p className="record-missing">Nicio înregistrare cu filtrele alese.</p>}
        {pages > 1 && <ListPager page={n.page} pages={pages} prev={n.page > 1 ? pageHref(n.page - 1) : null} next={n.page < pages ? pageHref(n.page + 1) : null} target="inregistrari" label="Paginile înregistrărilor" />}
        </>}
      </PendingRegion>

      {/* The original is the head's „Verifică în SEAP”; TED is a secondary source: Complet only (owner, 18 November 2026). */}
      <Sources sources={sources} only="complet" />
    </RecordPage>
  );
}
