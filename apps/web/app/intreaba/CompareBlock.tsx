"use client";
import { countyName } from "../../lib/counties";
import Link from "next/link";
import EntityName from "../../components/EntityName";
import { useState, type CSSProperties, type ReactNode } from "react";
import Term from "@/components/Term";
import { countWords, formatDecimal } from "@/lib/ask/answer-text";
import type { CompareData, CompareEntity, ComparePartner, PartialYear } from "@/lib/ask/compile";
import { readableCpvName } from "@/lib/entity-summary";
import { glossaryEntry } from "@/lib/glossary";
import { flagLabel } from "@/lib/flags";
import { signalTagTip } from "@/lib/ask/signal-tips";
import { riskLabel, riskScoreText } from "@/lib/risk-score";
import { cleanName, formatInt, formatRon } from "@/lib/format";
import { titleName } from "../../lib/tidy-name";
import { useAnswerEvidence } from "./AnswerEvidence";
import { useTip } from "./blocks";
import {
  cardSpan, consortiumWords, facingRows, generalRow, jointRow, partnersOfWhole, percent, perCapitaShown, seatRow, sharedSubtitle, yearColumns, yearReadout, type YearColumn,
} from "./compare-answer";
import { useChartMotion, type ChartMotion } from "./answer/chart-motion";
import { completIf } from "./esential";
import "./compare.css";
import { useAdjustedReading } from "./answer/reading";
import { priceYearPending } from "../../lib/price-index";

/*
 * Esențial (lib/view-mode.ts, owner 18 November 2026): the two cards keep who, the period, the amount, the signals in words
 * with one „pistă, nu dovadă” and the records; the split by channel, the context rows, the score and the sections under
 * the cards („Pe ani”, the shared partners, the domains, the contracts won together) are marked Complet's.
 */
const SIGNALS_TIP = { title: "Semnale", text: "Semnalele sunt calculate pe tot istoricul de achiziții directe al entității, nu pe selecția de mai sus. Un semnal este o pistă de verificat, nu o acuzație și nu dovedește o ilegalitate." };

/**
 * Two institutions or two firms side by side, on one selection: totals by
 * stream, years, shared counterparties, domains and, for firms, contracts won
 * together. Each card also carries the historical risk profile, labelled as
 * independent of the filters. Answers saved before 24 Oct 2026 lack the extra
 * fields; their cards then show only the totals.
 *
 * F4 (plan §4.6 P8, final compare §3.4, §4): the cards' context rows, each
 * defending a number that would mislead without it (the codes above a
 * domain, the suppliers' seat, "Pe locuitor" between two of one level, the
 * records of a consortium); "Pe ani" with the years before 2018 in one
 * column and a year's figures on a tap; with „Doar clienții comuni” the
 * cards say the selection without P and the part won together, and the
 * mirror is "Pe fiecare client comun". A card without records stays, faded.
 */
export function CompareBlock({ data, partial = [], dataset = "all", shared = false, relax = [], onAllClients }: {
  data: CompareData; partial?: PartialYear[]; dataset?: string;
  /** „Doar clienții comuni” is applied (the answer's spec). */
  shared?: boolean;
  /** Both cards empty: the wider questions (relaxations, at most three). */
  relax?: readonly { label: string; onClick: () => void }[];
  /** The shared clients are none: the same question on every client. */
  onAllClients?: () => void;
}) {
  // The two cards' bars enter together, never A then B (owner, 6 November 2026); each section below is its own chart.
  const motion = useChartMotion();
  const [a, b] = data.entities;
  if (!a || !b) return <p className="ask-empty">Niciun rezultat.</p>;
  const firms = a.role === "supplier";
  // Final §5 "Stări goale": no shared client, or no record for either.
  if (shared && data.shared?.total === 0) return <div className="cmp"><div className="cmp-empty" role="status">
    <p>Niciun client comun în selecția aleasă.</p>
    {onAllClients && <div className="cmp-empty-actions"><button type="button" className="qb-link" onClick={onAllClients}>Toți clienții</button></div>}
  </div></div>;
  if (a.count === 0 && b.count === 0) return <div className="cmp"><div className="cmp-empty" role="status">
    <p>Niciuna nu are înregistrări în selecția aleasă.</p>
    {relax.length > 0 && <div className="cmp-empty-actions">{relax.map((r) => <button key={r.label} type="button" className="qb-link" onClick={r.onClick}>{r.label}</button>)}</div>}
  </div></div>;
  const perCapita = perCapitaShown(a, b);
  return (
    <div className="cmp">
      <div className="cmp-cards" {...motion.root}>
        <CompareCard entity={a} side="a" dataset={dataset} perCapita={perCapita} period={periodOf(a, b)} motion={motion} />
        <CompareCard entity={b} side="b" dataset={dataset} perCapita={perCapita} period={periodOf(a, b)} motion={motion} />
      </div>
      {/* A phone reads the two as one table, A and B on every row (UX audit Z3-05); the wide screen keeps the cards. */}
      <FacingTable a={a} b={b} dataset={dataset} perCapita={perCapita} period={periodOf(a, b)} />
      <Years a={a} b={b} partial={partial} />
      {data.shared && <Partners data={data} firms={firms} shared={shared} />}
      <Domains a={a} b={b} firms={firms} />
      {data.joint && data.joint.total > 0 && (
        <section className="cmp-section" data-only="complet">
          <h3>Câștigate împreună · {countWords(data.joint.total, "contract", "contracte")} <Term tip title="Câștigate împreună" text="Contracte în care ambele firme sunt printre câștigători: în asociere sau acorduri-cadru cu mai mulți furnizori. Suma este cota celor două, nu valoarea întregului contract." /></h3>
          <ul className="cmp-joint">
            {data.joint.rows.map((row) => (
              <li key={row.nid}>
                <EntityName id={row.authorityId} role="authority">{cleanName(row.authority ?? "Instituție neprecizată")}</EntityName>
                <span>{row.date?.slice(0, 4)} · {formatRon(row.value)} · <Link prefetch={false} href={`/contracte/${row.nid}`}>contractul →</Link></span>
              </li>
            ))}
          </ul>
          {data.joint.total > data.joint.rows.length && <p className="cmp-none">Primele {data.joint.rows.length}, după valoare.</p>}
        </section>
      )}
    </div>
  );
}

/** "cumulat 2018–2026": the years both cards' sums cover (the selection's, from 2018). */
function periodOf(a: CompareEntity, b: CompareEntity): string | null {
  const spans = [cardSpan(a).years, cardSpan(b).years].filter((s): s is string => Boolean(s));
  if (!spans.length) return null;
  const years = spans.flatMap((s) => s.split("–").map(Number));
  const from = Math.min(...years), to = Math.max(...years);
  return from === to ? String(from) : `${from}–${to}`;
}

/** The card's kind of entity, with the (?) "Doar primăria" on a town hall (final §4.4). */
function RoleWord({ entity: e }: { entity: CompareEntity }) {
  if (e.role === "supplier") return <>furnizor</>;
  if (e.populationLevel === "county") return <>consiliu județean</>;
  if (e.populationLevel === "local") return <Term hold="line" id="doar-primaria" tip>primărie</Term>;
  return <>autoritate</>;
}

function CompareCard({ entity: e, side, dataset, perCapita, period, motion }: { entity: CompareEntity; side: "a" | "b"; dataset: string; perCapita: boolean; period: string | null; motion: ChartMotion }) {
  const evidence = useAnswerEvidence();
  const firms = e.role === "supplier";
  const contracts = e.streams?.contracts;
  const total = (e.streams?.da.value ?? 0) + (contracts?.value ?? 0);
  const span = cardSpan(e);
  const subtitle = sharedSubtitle(e);
  const consortium = consortiumWords(e), joint = jointRow(e), general = generalRow(e), whole = partnersOfWhole(e);
  const seats = seatRow(e);
  const empty = e.count === 0;
  return (
    <article className={`cmp-card cmp-${side}${empty ? " cmp-card-empty" : ""}`}>
      <h3><Link prefetch={false} href={`/entitati/${e.entityId}`}>{titleName(e.name)}</Link></h3>
      <p className="cmp-sub">{subtitle ?? <>
        {countyName(e.county) ?? (firms ? "sediu necunoscut" : "județ necunoscut")} · <RoleWord entity={e} />
        {span.years && ` · ${span.years}`}{span.older > 0 && ` · +${formatInt(span.older)} mai vechi`}
      </>}</p>
      {empty
        ? <p className="cmp-big">0 lei <small>nicio înregistrare aici</small></p>
        // Its records are the card's button („983 de înregistrări →”), not said beside the number too (owner, 17 November 2026).
        : <p className="cmp-big">{formatRon(e.value)}</p>}
      {e.streams && dataset === "all" && total > 0 && (
        <>
          <div className={`cmp-split ${motion.enter("cm-x")}`} ref={motion.join} aria-hidden="true" data-only="complet">
            <i className="cm-tw" style={{ width: `${(contracts!.value / total) * 100}%` }} />
            <i className="cm-tw" style={{ width: `${(e.streams.da.value / total) * 100}%` }} />
          </div>
          <p className="cmp-legend" data-only="complet">
            <span>Proceduri · {formatRon(contracts!.value)} · {formatInt(contracts!.count)}</span>
            <span>Directe · {formatRon(e.streams.da.value)} · {formatInt(e.streams.da.count)}</span>
          </p>
        </>
      )}
      <dl className="cmp-kv" data-only="complet">
        {/* On direct acquisitions there are no offers (final §3.3): the row is not drawn. */}
        {dataset !== "da" && contracts && contracts.count > 0 && contracts.singleBid !== null && (
          <div>
            <dt>O singură ofertă <Term id="oferte-cunoscute" tip /></dt>
            <dd>{contracts.bidsKnown > 0
              ? `${formatInt(contracts.singleBid)} din ${formatInt(contracts.bidsKnown)} (${Math.round((contracts.singleBid / contracts.bidsKnown) * 100)}%)`
              : "necunoscut"}</dd>
          </div>
        )}
        {e.partners !== undefined && (
          <div>
            <dt>{firms ? "Instituții client" : "Firme furnizoare"}</dt>
            <dd>{whole ?? formatInt(e.partners)}</dd>
          </div>
        )}
        {joint && (
          <div>
            <dt>Din care câștigate împreună <Term id="clienti-comuni" tip /></dt>
            <dd>{joint}</dd>
          </div>
        )}
        {seats && (
          <div className="cmp-kv-wide">
            <dt>Sediul furnizorilor <Term id="sediu-furnizori" tip /></dt>
            {/* Against the institution's county: without it, no class can be said (S4 review: „0%” read as none local). */}
            {"none" in seats ? <dd className="cmp-seat-none">{seats.none}</dd> : <dd>
              <span className={`cmp-seat ${motion.enter("cm-x")}`} ref={motion.join} aria-hidden="true">
                <i className="cm-tw" style={{ "--w": `${seats.parts.same * 100}%` } as CSSProperties} />
                <i className="cm-tw" style={{ "--w": `${seats.parts.other * 100}%` } as CSSProperties} />
                <i className="cm-tw" style={{ "--w": `${seats.parts.abroad * 100}%` } as CSSProperties} />
                <i className="cmp-seat-unknown cm-tw" style={{ "--w": `${seats.parts.unknown * 100}%` } as CSSProperties} />
              </span>
              <span className="cmp-seat-legend">{seats.words.map((words) => <span key={words}>{words}</span>)}</span>
            </dd>}
          </div>
        )}
        {e.firm && (
          <div>
            <dt>Firmă (bilanț MF)</dt>
            <dd>{[e.firm.employees !== null ? countWords(e.firm.employees, "angajat", "angajați") : null, e.firm.turnover !== null ? `CA ${formatRon(e.firm.turnover)}` : null].filter(Boolean).join(" · ")}{e.firm.year ? ` (${e.firm.year})` : ""}</dd>
          </div>
        )}
        {perCapita && e.population !== null && e.population > 0 && (
          <div>
            <dt>Pe locuitor <Term tip title="Pe locuitor" text="Suma pe toată perioada, nu pe an. Populația RPL 2021; asocierea primărie–UAT e o inferență a aplicației." /></dt>
            <dd>{formatInt(Math.round(e.value / e.population))} lei/locuitor{period && <small>cumulat {period}</small>}</dd>
          </div>
        )}
        {general && (
          <div>
            <dt>Pe coduri mai generale <Term id="coduri-generale" tip /></dt>
            <dd>{general}</dd>
          </div>
        )}
      </dl>
      <RiskProfile entity={e} />
      {evidence && !empty && (
        <button
          type="button"
          className="cq-record-link"
          onClick={() => evidence.open(undefined, { entityIds: [e.entityId], role: firms ? "supplier" : "authority" }, `${cleanName(e.name)} · sursele selecției`)}
        >
          {countWords(e.count, "înregistrare", "înregistrări")} →
        </button>
      )}
      {/* A consortium's records against its contracts in the (?) beside its records (final §4.5, §9 compare 5). */}
      {evidence && !empty && consortium && <> <Term tip title={glossaryEntry("inregistrari-consortiu").title} text={`${glossaryEntry("inregistrari-consortiu").text} ${consortium}`} /></>}
    </article>
  );
}

/**
 * The comparison on a phone (Z3-05): one table, the two names on top in their colours, then a row per measure with
 * A and B side by side, each (?) beside its row's label (the risk's says what it is computed on), and the two records'
 * buttons together.
 * Hidden on a wide screen (compare.css), where the cards stand side by side.
 */
function FacingTable({ a, b, dataset, perCapita, period }: { a: CompareEntity; b: CompareEntity; dataset: string; perCapita: boolean; period: string | null }) {
  const evidence = useAnswerEvidence();
  const firms = a.role === "supplier";
  const rows = facingRows(a, b, { dataset, perCapita, period });
  const side = (e: CompareEntity) => ({ e, key: e === a ? "a" : "b" });
  const sides = [side(a), side(b)];
  const value = (e: CompareEntity) => {
    const consortium = consortiumWords(e);
    return e.count === 0 ? <>0 lei<small>nicio înregistrare aici</small></>
      // Its records are the buttons under the table, not said under the value too (owner, 17 November 2026); a consortium's (?) stays beside it.
      : <>{formatRon(e.value)}{consortium && <> <Term tip title={glossaryEntry("inregistrari-consortiu").title} text={`${glossaryEntry("inregistrari-consortiu").text} ${consortium}`} /></>}</>;
  };
  return (
    <div className="cmp-ab" role="table" aria-label={`${titleName(a.name)} și ${titleName(b.name)}`}>
      <div className="cmp-ab-head" role="row">
        <span className="ev-sr-only" role="columnheader">Măsura</span>
        {sides.map(({ e, key }) => (
          <div key={key} className={`cmp-ab-name cmp-ab-${key}`} role="columnheader">
            <EntityName id={e.entityId} role={firms ? "supplier" : "authority"}>{cleanName(e.name)}</EntityName>
            <small className="cmp-sub">{sharedSubtitle(e) ?? <>{countyName(e.county) ?? (firms ? "sediu necunoscut" : "județ necunoscut")} · <RoleWord entity={e} />{cardSpan(e).years && ` · ${cardSpan(e).years}`}{cardSpan(e).older > 0 && ` · +${formatInt(cardSpan(e).older)} mai vechi`}</>}</small>
          </div>
        ))}
      </div>
      <div className="cmp-ab-row cmp-ab-big" role="row">
        <span className="cmp-ab-label" role="rowheader">Valoare înregistrată</span>
        {sides.map(({ e, key }) => <span key={key} className="cmp-ab-val" role="cell">{value(e)}</span>)}
      </div>
      {rows.map((row) => (
        <div key={row.key} className="cmp-ab-row" role="row" data-only={row.key === "flags" ? undefined : "complet"}>
          <span className="cmp-ab-label" role="rowheader">{row.key === "flags"
            ? <><span data-only="complet">{row.label}</span><span data-only="esential">Semnale · pistă, nu dovadă</span></>
            : row.label}{row.tip && <> {"id" in row.tip ? <Term id={row.tip.id} tip /> : <Term tip title={row.tip.title} text={row.tip.text} />}</>}</span>
          <span className="cmp-ab-val" role="cell">{row.a ?? "–"}</span>
          <span className="cmp-ab-val" role="cell">{row.b ?? "–"}</span>
        </div>
      ))}
      {evidence && (a.count > 0 || b.count > 0) && (
        <div className="cmp-ab-actions">
          {sides.map(({ e, key }) => e.count > 0
            ? <button key={key} type="button" className="cq-record-link"
              onClick={() => evidence.open(undefined, { entityIds: [e.entityId], role: firms ? "supplier" : "authority" }, `${cleanName(e.name)} · sursele selecției`)}>
              {countWords(e.count, "înregistrare", "înregistrări")} →
            </button>
            : <span key={key} />)}
        </div>
      )}
    </div>
  );
}

function RiskProfile({ entity: e }: { entity: CompareEntity }) {
  if (e.hasProfile === undefined) return null;
  // A saved answer from before rf-2026.18 has no score: it keeps the index it showed.
  const score = e.score ?? null;
  const scored = e.hasProfile && (score !== null ? score > 0 : e.cri !== null && e.cri > 0);
  // Esențial: the score and its band go (the owner's risk decision); the signals' names stay under one „pistă, nu dovadă”.
  // A card without a signal named keeps no box there.
  const named = e.flags.length;
  return (
    <div className={`cmp-risk${scored ? "" : " cmp-risk-none"}`} data-only={completIf(named === 0)}>
      <p data-only="complet">
        {!e.hasProfile ? "Fără profil de risc: prea puține achiziții directe"
          : score !== null ? <>Risc <b>{riskScoreText(score)}</b> · {riskLabel(score).replace(/^risc · /, "")}{score > 0 && <> · {countWords(e.nFlags, "tipar", "tipare")}</>}</>
          : <>Indice de risc <b>{formatDecimal(e.cri ?? 0, 2)}</b> · {countWords(e.nFlags, "semnal", "semnale")}</>}
        {" "}<Term id="profil-risc" tip />
      </p>
      {named > 0 && <p data-only="esential">{countWords(named, "semnal", "semnale")} · pistă, nu dovadă <Term tip title={SIGNALS_TIP.title} text={SIGNALS_TIP.text} /></p>}
      {e.flags.length > 0 && (
        <div className="cmp-flags">{e.flags.map((flag) => {
          // Each tag explains itself on hover or a tap (owner, 15 November 2026), never by a native title.
          const tip = signalTagTip(flag, e.role === "supplier" ? "supplier" : "authority");
          return tip ? <Term tip hold="box" key={flag} className="cmp-flag" title={tip.title} text={tip.text}>{flagLabel(flag)}</Term> : <span key={flag} className="cmp-flag">{flagLabel(flag)}</span>;
        })}</div>
      )}
    </div>
  );
}

const shortName = (name: string) => titleName(name).split(/\s+/).slice(0, 2).join(" ");

/**
 * "Pe ani" (final §4.6): the years before 2018 in one faded column
 * ("înainte de 2018", "<2018" on a phone), the partly covered years hatched;
 * a column is a button whose tap (or hover) says both figures of its year.
 */
function Years({ a, b, partial }: { a: CompareEntity; b: CompareEntity; partial: PartialYear[] }) {
  const t = useTip();
  const [chosen, setChosen] = useState<string | null>(null);
  // A year's two columns grow together, the years left to right; the same years asked again tween their heights.
  const motion = useChartMotion();
  // With the sums adjusted for inflation the year in progress stays as it is: its own tip says so (nothing is added to the layout).
  const adjusted = useAdjustedReading();
  const columns = yearColumns(a, b);
  if (columns.length === 0) return null;
  const max = Math.max(...columns.flatMap((c) => [c.a.value, c.b.value]), 1);
  const nameA = shortName(a.name), nameB = shortName(b.name);
  const read = (column: YearColumn) => yearReadout(column, { a: nameA, b: nameB });
  const shown = columns.find((c) => c.key === chosen) ?? null;
  return (
    <section className="cmp-section" data-only="complet">
      <h3>Pe ani</h3>
      <p className="cmp-key"><span className="cmp-key-a">{nameA}</span><span className="cmp-key-b">{nameB}</span>{partial.length > 0 && <span>hașurat = an acoperit parțial</span>}</p>
      {t.el}
      <div className="cmp-years" style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))`, maxWidth: columns.length * 120 }} {...motion.root}>
        {columns.map((column, i) => {
          const part = !column.older && partial.some((p) => String(p.year) === column.key) ? " cmp-part" : "";
          const [one, two] = read(column);
          return (
            <button key={column.key} ref={motion.join} type="button" className={`cmp-year${column.older ? " cmp-year-old" : ""}`} aria-pressed={chosen === column.key}
              aria-label={`${column.label}: ${one}; ${two}`} onClick={() => setChosen((current) => current === column.key ? null : column.key)}
              {...t.bind(adjusted && priceYearPending(column.key) ? `${column.label} · neajustat` : column.label, one, two)}>
              <span className="cmp-bars" aria-hidden="true">
                <i className={`cmp-bar-a${part} cm-tw ${motion.enter("cm-y")}`} style={{ height: `${(column.a.value / max) * 100}%`, "--i": i } as CSSProperties} />
                <i className={`cmp-bar-b${part} cm-tw ${motion.enter("cm-y")}`} style={{ height: `${(column.b.value / max) * 100}%`, "--i": i } as CSSProperties} />
              </span>
              <span className="cmp-year-label" aria-hidden="true"><span className="cmp-long">{column.label}</span><span className="cmp-short">{column.short}</span>{part ? "*" : ""}</span>
            </button>
          );
        })}
      </div>
      {shown && <p className="cmp-year-read" aria-live="polite"><b>{shown.label}</b> {read(shown).map((line) => <span key={line}>{line}</span>)}</p>}
    </section>
  );
}

const SHOWN_SHARED = 6;

function Partners({ data, firms, shared }: { data: CompareData; firms: boolean; shared: boolean }) {
  const [all, setAll] = useState(false);
  // Both sides of a row grow together, from the names outwards; rows top down; a row added later fades in.
  const motion = useChartMotion();
  const [a, b] = data.entities as [CompareEntity, CompareEntity];
  const both = data.shared!;
  if (both.total === 0) {
    return (
      <section className="cmp-section" data-only="complet">
        <h3>{firms ? "Clienți" : "Furnizori"}</h3>
        <p className="cmp-none">{firms ? "Niciun client comun." : "Niciun furnizor comun."}</p>
        <div className="cmp-two" {...motion.root}>
          <TopPartners entity={a} side="a" firms={firms} motion={motion} />
          <TopPartners entity={b} side="b" firms={firms} motion={motion} />
        </div>
      </section>
    );
  }
  const rows = all ? both.rows : both.rows.slice(0, SHOWN_SHARED);
  const max = Math.max(...both.rows.flatMap((r) => [r.a.value, r.b.value]), 1);
  const width = (v: number) => `${Math.max((v / max) * 100, v > 0 ? 1 : 0)}%`;
  // With P, each bar hatches the part won together (final §3.4): its share of the bar.
  const jointPart = (side: { value: number; joint?: number }) => side.joint && side.value > 0 ? `${Math.min(side.joint / side.value, 1) * 100}%` : null;
  const anyJoint = both.rows.some((r) => (r.a.joint ?? 0) > 0 || (r.b.joint ?? 0) > 0);
  // A function, not a component made in the render: the same bar element stays, so its width tweens.
  const bar = (side: { value: number; joint?: number }, grow: "cm-x" | "cm-xr", i: number) => {
    const part = jointPart(side);
    // The bar in its own track, as wide on every row (the amount beside it has a fixed width): one scale for both sides.
    return <span className="cmp-mirror-track"><i className={`cm-tw ${motion.enter(grow)}`} style={{ width: width(side.value), "--i": i } as CSSProperties}>{part && <b className="cm-tw" style={{ width: part }} />}</i></span>;
  };
  return (
    <section className="cmp-section" data-only="complet">
      <h3>{shared ? "Pe fiecare client comun" : firms ? "Clienți comuni" : "Furnizori comuni"} · {countWords(both.total, firms ? "instituție" : "firmă", firms ? "instituții" : "firme")}{shared && <> <Term id="clienti-comuni" tip /></>}</h3>
      {shared && anyJoint && <p className="cmp-key"><span className="cmp-key-a">{shortName(a.name)}</span><span className="cmp-key-b">{shortName(b.name)}</span><span className="cmp-key-joint">câștigat împreună</span></p>}
      <div className="cmp-mirror" {...motion.root}>
        <p className="cmp-mirror-head"><span>{shortName(a.name)}</span><span>{firms ? "Instituția" : "Firma"}</span><span>{shortName(b.name)}</span></p>
        {rows.map((row, i) => (
          <div className="cmp-mirror-row" key={row.entityId} ref={motion.join}>
            <Link prefetch={false} className="cmp-mirror-name" href={`/entitati/${row.entityId}`}>{titleName(row.name)}</Link>
            <div className="cmp-mirror-a"><span>{formatRon(row.a.value)} · {formatInt(row.a.count)}</span>{bar(row.a, "cm-xr", i)}</div>
            <div className="cmp-mirror-b">{bar(row.b, "cm-x", i)}<span>{formatRon(row.b.value)} · {formatInt(row.b.count)}</span></div>
          </div>
        ))}
      </div>
      {both.rows.length > SHOWN_SHARED && (
        <button type="button" className="cmp-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? "Arată mai puține" : both.total > both.rows.length ? `Arată primele ${both.rows.length}, după valoare` : `Arată toate cele ${both.total}`}
        </button>
      )}
    </section>
  );
}

function TopPartners({ entity: e, side, firms, motion }: { entity: CompareEntity; side: "a" | "b"; firms: boolean; motion: ChartMotion }) {
  const rows: ComparePartner[] = e.topPartners ?? [];
  return (
    <div className={`cmp-panel cmp-${side}`}>
      <p className="cmp-panel-head"><EntityName id={e.entityId} role={firms ? "supplier" : "authority"}>{cleanName(e.name)}</EntityName>{e.partners !== undefined && ` · ${countWords(e.partners, firms ? "instituție" : "firmă", firms ? "instituții" : "firme")}`}</p>
      {rows.length === 0 ? <p className="cmp-none">Niciunul în selecție.</p> : rows.map((row, i) => (
        <ShareRow key={row.entityId} label={<Link prefetch={false} href={`/entitati/${row.entityId}`}>{titleName(row.name)}</Link>} value={row.value} total={e.value} detail={countWords(row.count, "înregistrare", "înregistrări")} motion={motion} i={i} />
      ))}
      <Link prefetch={false} className="cmp-all" href={`/entitati/${e.entityId}#parteneri`}>Toți {firms ? "clienții" : "furnizorii"} →</Link>
    </div>
  );
}

const SHOWN_DOMAINS = 4;

function Domains({ a, b, firms }: { a: CompareEntity; b: CompareEntity; firms: boolean }) {
  const [all, setAll] = useState(false);
  // The two panels' rows grow together, row by row; „Vezi toate domeniile” fades the rows it adds in.
  const motion = useChartMotion();
  if (!a.domains?.length && !b.domains?.length) return null;
  const more = [a, b].some((e) => (e.domains?.length ?? 0) > SHOWN_DOMAINS);
  return (
    <section className="cmp-section" data-only="complet">
      <h3>{firms ? "Ce vinde fiecare" : "Ce cumpără fiecare"}</h3>
      <div className="cmp-two" {...motion.root}>
        {[a, b].map((e, i) => {
          const shown = (e.domains ?? []).slice(0, all ? undefined : SHOWN_DOMAINS);
          return (
            <div key={e.entityId} className={`cmp-panel cmp-${i === 0 ? "a" : "b"}`}>
              <p className="cmp-panel-head"><EntityName id={e.entityId} role={firms ? "supplier" : "authority"}>{cleanName(e.name)}</EntityName></p>
              {shown.map((d, at) => (
                <ShareRow key={d.code} label={d.name ? readableCpvName(d.name) : `CPV ${d.code}`} value={d.value} total={e.value} motion={motion} i={at} />
              ))}
              <RestRow entity={e} shown={shown} motion={motion} />
            </div>
          );
        })}
      </div>
      {more && (
        <button type="button" className="cmp-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? "Arată mai puține" : "Vezi toate domeniile"}
        </button>
      )}
    </section>
  );
}

/** The value outside the listed groups, so each panel adds up to 100%. */
function RestRow({ entity: e, shown, motion }: { entity: CompareEntity; shown: NonNullable<CompareEntity["domains"]>; motion: ChartMotion }) {
  const listed = shown.reduce((sum, d) => sum + d.value, 0);
  const rest = Math.max(e.value - listed, 0);
  if (e.domainCount === undefined) return null;
  const groups = e.domainCount - shown.length;
  const noCpv = (e.noCpvValue ?? 0) > 0;
  // Unlisted groups always get the line, however small; otherwise only CPV-less value.
  if (groups <= 0 && (!noCpv || rest <= e.value * 0.0005)) return null;
  const label = groups > 0
    ? `Restul · ${countWords(groups, "domeniu", "domenii")}${noCpv ? " și fără cod CPV" : ""}`
    : "Fără cod CPV";
  return <div className="cmp-rest"><ShareRow label={label} value={rest} total={e.value} motion={motion} i={shown.length} /></div>;
}

function ShareRow({ label, value, total, detail, motion, i }: { label: ReactNode; value: number; total: number; detail?: string; motion: ChartMotion; i: number }) {
  const share = total > 0 ? (value / total) * 100 : 0;
  return (
    <div className="cmp-share" ref={motion.join}>
      <p><span className="cmp-share-label">{label}</span><span className="num">{formatRon(value)} · {share < 0.5 ? "<1" : Math.round(share)}%</span></p>
      <div className="cmp-track"><i className={`cm-tw ${motion.enter("cm-x")}`} style={{ width: `${Math.min(share, 100)}%`, "--i": i } as CSSProperties} /></div>
      {detail && <small>{detail}</small>}
    </div>
  );
}
