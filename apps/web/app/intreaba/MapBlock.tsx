"use client";

import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import EntityName from "../../components/EntityName";
import { formatInt, formatRon } from "../../lib/format";
import { countyMap, foldCounty } from "../../lib/map";
import { encodeSpec } from "../../lib/ask/permalink";
import { countWords, formatShare } from "../../lib/ask/answer-text";
import { exclusionBlocked } from "../../lib/ask/filters/exclusions";
import type { AskSpec, FirmSeat } from "../../lib/ask/spec";
import type { BlockData } from "../../lib/ask/compile";
import type { MapCountyFacts, MapFacts } from "../../lib/ask/map-facts";
import { useAnswerEvidence } from "./AnswerEvidence";
import DetailCard, { type CardFact, type CardLine } from "./answer/DetailCard";
import { recordsWords } from "./answer/KitLink";
import type { AnswerFact } from "./answer/use-answer-fact";
import HelpTip from "./builder/HelpTip";
import InfoMark from "../../components/InfoMark";
import type { KitLink } from "./builder/kit-types";
import { G } from "../../components/ghost/Ghost";
import { chartPace } from "../../components/motion/pace";
import { SelectPath } from "../../components/motion/Selection";
import { EASE_CAMERA } from "../../components/motion/outline";
import { countyMetrics, firmShare, lensEstimated, localNotes, mapFirm, metricWords, nationalMetric, recordWords, sumsHoldParts, type CountyMetric, type MapLensValue } from "./map-answer";
import { ESTIMATED_SHARES } from "../../lib/consortium";
import { EstimateMark } from "./answer/TotalLine";
import { TipBox } from "./use-tip";
import { useAdjustedReading } from "./answer/reading";

type MapData = Extract<BlockData, { block: "map" }>;
type CountyValue = MapData["counties"][number];
type MapUnknown = MapData["unknown"];

/** Five steps of the theme's map ramp (--map-0 … --map-4, light and dark in approved.css). */
const MAP_STEPS = 5;
/** The legend's (?) (final map §3.7, §6 Etapa 1). */
const LEGEND_TIP = { title: "Culorile hărții", text: "Cinci trepte egale ca număr de județe (cuantile), de la cele mai mici valori ale selecției la cele mai mari. Gri: nicio înregistrare. Hașurat: prea puține date pentru un procent." };
/** „Firme din județ” under the map (map final §3.9, §4). */
const SEAT_TIP = { title: "Sediul firmei", text: "Sediul social de azi (Registrul Comerțului; SEAP când lipsește), comparat cu județul instituției. Nu e locul lucrării; multe firme mari au sediul în București." };
/** The units of each lens, after the legend's ends. */
const LENS_UNIT: Record<MapLensValue, string> = { value: "lei", count: "înregistrări", value_per_capita: "lei/locuitor", seat: "la firme din județ", share: "cota firmei" };
const NO_FACTS: AnswerFact<MapFacts> = { status: "none" };

/** The county under the pointer: what the map shows there, in the answer's words. */
export function CountyTip({ label, value, count, national, asCount, lens, metric, estimated = false }: {
  label: string;
  value: number;
  count: number;
  national: number;
  asCount: boolean;
  /** F5: the lens beyond value and records, and the county's number on it. */
  lens?: MapLensValue;
  metric?: CountyMetric;
  /** The lens divides the county's value by something of the firm, on equal shares (map-answer.ts lensEstimated). */
  estimated?: boolean;
}) {
  // On a count the value is the number of records: said once, in words.
  const share = national > 0 ? `${formatShare(value / national)} din total` : null;
  const other = lens && lens !== "value" && lens !== "count" ? lens : null;
  return (
    <>
      <div className="t tipcard-t">{label}</div>
      {value > 0 ? (
        <>
          {other ? (
            <div className="v">{metric?.metric !== null && metric?.metric !== undefined ? `${metricWords(other, metric.metric)}${other === "seat" ? " la firme din județ" : ""}${estimated ? ` · ${ESTIMATED_SHARES}` : ""}` : "—"}</div>
          ) : (
            <div className="v">{asCount ? countWords(value, "înregistrare", "înregistrări") : formatRon(value)}</div>
          )}
          {other && metric?.muted && <div className="s">{metric.muted}</div>}
          {asCount ? share && <div className="s">{share}</div> : (
            <div className="s">
              {other ? `${formatRon(value)} · ` : ""}{countWords(count, "înregistrare", "înregistrări")}
              {share && !other && ` · ${share}`}
            </div>
          )}
          <div className="s">click → fișa județului</div>
        </>
      ) : (
        <div className="s">nicio înregistrare pentru aceste filtre</div>
      )}
    </>
  );
}

/** The seat rows of the card (map final §3.9): label, class, the drawer's seat filter (none where no key holds it). */
const SEAT_ROWS: readonly { key: keyof NonNullable<MapCountyFacts["seat"]>; label: string; seat?: FirmSeat; indent?: boolean }[] = [
  { key: "same", label: "Firme din județ", seat: "same" },
  { key: "other", label: "Firme din alte județe", seat: "other" },
  { key: "bucuresti", label: "din care din București", indent: true },
  { key: "foreign", label: "Din străinătate", seat: "abroad" },
  { key: "unknown", label: "Sediu necunoscut" },
];

/**
 * The map on its way (owner, 6 November 2026: ghost loading; AskPanel AnswerGhost): the counties' outline in the
 * ghost's fill (the static map, never data), the legend, the line on the records without a county, and the side table's
 * ten rows, in the real classes.
 */
export function MapGhost() {
  return <div className="ask-maplayout" aria-hidden="true">
    <div className="ask-mapwrap">
      <svg viewBox={`0 0 ${countyMap.width} ${countyMap.height}`} className="ask-choropleth">
        {countyMap.shapes.map((s) => <path key={s.key} d={s.d} className="ask-county g-svg" />)}
      </svg>
      <div className="ask-legend g-quiet">
        <span>mai puțin</span>
        {Array.from({ length: MAP_STEPS }, (_, i) => <span key={i} className={`sw ask-county-${i}`} />)}
        <span>mai mult</span>
        <span className="qb" inert><HelpTip tip={LEGEND_TIP} /></span>
      </div>
      <p className="ask-fine"><G.Line w="92%" /><G.Line w="40%" /><G.Line w="50%" only="phone" /></p>
    </div>
    <div className="ask-mapside-wrap" inert>
      <table className="ask-table ask-mapside"><tbody>
        <G.Rows n={10} as="tr" cells={(i) => <><td className="pos">{i + 1}</td><td><a><G.Line inline w={`${[9, 7, 11, 8, 10, 6, 9, 12, 7, 8][i]}ch`} /></a></td><td className="num"><G.Line inline w="9ch" /></td></>} />
      </tbody></table>
    </div>
  </div>;
}

/**
 * The counties' first fill (owner, 6 November 2026: a map fills uniformly, never in the order of its values). Drawn
 * filled (the server's markup, reduced motion, back/forward, print), then, before the first paint, emptied to the empty
 * tint until the map is in view; then the counties take their classes and their fill transition (question-results.css)
 * fills them all together, over --slow. A later lens tweens them over --med.
 */
function useFillIn(ref: RefObject<Element | null>): "empty" | "filling" | "filled" {
  const [phase, setPhase] = useState<"empty" | "filling" | "filled">("filled");
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "settled") return;
    setPhase("empty");
    let frame = 0, timer = 0;
    const done = () => setPhase("filled");
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      io.disconnect();
      // A frame at the empty tint is painted first, so the fill has somewhere to start from.
      frame = requestAnimationFrame(() => { setPhase("filling"); timer = window.setTimeout(done, 480 * chartPace()); });
    }, { rootMargin: "0px 0px -6% 0px", threshold: 0.03 });
    io.observe(el);
    addEventListener("beforeprint", done);
    return () => { io.disconnect(); cancelAnimationFrame(frame); clearTimeout(timer); removeEventListener("beforeprint", done); };
  }, [ref]);
  return phase;
}

export default function MapBlock({
  counties,
  unknown,
  spec,
  local,
  facts = NO_FACTS,
  lens = (spec as AskSpec).measure === "count" ? "count" : "value",
}: {
  counties: CountyValue[];
  unknown: MapUnknown;
  spec: unknown;
  /** F5: the local administrations' map (populations, the councils its list lacks). */
  local?: MapData["local"];
  /** F5: the county facts (part `map`): the seat split, the largest buyer and record, the firm's share. */
  facts?: AnswerFact<MapFacts>;
  /** The lens drawn (map-answer.ts shownLens). */
  lens?: MapLensValue;
}) {
  const asked = spec as AskSpec;
  const asCount = lens === "count";
  const firm = mapFirm(asked);
  const estimated = lensEstimated(lens, asked);
  const ready = facts.status === "ready" ? facts.value : null;
  // With the sums adjusted (lib/sum-mode.ts) the largest record keeps its SEAP value (the facts send it so), and a
  // share of it against the adjusted county total would contradict that value: it is left out (owner, 10 December 2026).
  const adjusted = useAdjustedReading();
  const display = (v: number) =>
    asCount ? formatInt(v) + " înreg." : formatRon(v);
  // county click → same filters, scoped to that county, drill rows opened
  const countyUrl = (label: string): string =>
    `/intreaba?spec=${encodeURIComponent(encodeSpec(spec))}&drill=1&evidence=${encodeURIComponent(JSON.stringify({ county:label }))}`;

  // The answer's rows by the map's key; each county's number on the lens (map-answer.ts countyMetrics).
  const rowByKey = new Map<string, CountyValue>();
  for (const c of counties) rowByKey.set(foldCounty(c.county), c);
  const metrics = countyMetrics({ counties, ...(local ? { local } : {}) }, lens, ready);
  const metricOf = (key: string): CountyMetric => {
    const row = rowByKey.get(key);
    return row ? metrics.get(row.county) ?? { metric: null, muted: null } : { metric: null, muted: null };
  };
  const factsOf = (key: string): MapCountyFacts | undefined => { const row = rowByKey.get(key); return row ? ready?.counties[row.county] : undefined; };
  // Shares are of the whole selection, including records whose authority has
  // no known county and so are not on the map (audit F13).
  const unknownMeasure = asCount ? unknown.count : unknown.value;
  const national =
    counties.reduce((s, c) => s + (asCount ? c.count : c.value), 0) +
    unknownMeasure;
  const [tip, setTip] = useState<{ key: string; label: string; x: number; y: number } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const fill = useFillIn(svgRef);
  // Component 19, the county's card (plan §4.4, final map §3.11): a tap, a click or Enter opens it; the records are
  // its links, not the tap itself (a phone has no hover).
  const evidence = useAnswerEvidence();
  const [card, setCard] = useState<{ label: string; key: string } | null>(null);
  const blocked = exclusionBlocked(asked);
  const cardOf = (label: string, key: string) => {
    const row = rowByKey.get(key), value = row?.value ?? 0, count = row?.count ?? 0, f = factsOf(key), m = metricOf(key);
    const sources = (title: string, next: AskSpec = asked, sort?: "value"): KitLink => evidence
      ? { label: title, onClick: () => evidence.open(next, { county: row?.county ?? label }, `${label} · înregistrările județului`, sort ? { sort } : undefined) }
      : { label: title, href: countyUrl(label) };
    const cardFacts: CardFact[] = value > 0 ? [
      ...(asCount ? [] : [{ label: "Valoare", value: formatRon(value) }]),
      { label: "Înregistrări", value: formatInt(count) },
      ...(lens === "value_per_capita" && local?.population[row!.county] ? [
        { label: "Pe locuitor", value: m.metric !== null ? metricWords(lens, m.metric) : "—" },
        { label: "Populație", value: formatInt(local.population[row!.county]) },
      ] : []),
      // The firm's part of the county's value on equal shares (firmShare), said as the estimate it is.
      ...(lens === "share" && f?.base ? [{ label: `${firm && asked.filters.adminName ? "Cota firmelor" : "Cota firmei"}${estimated ? ` (${ESTIMATED_SHARES})` : ""}`, value: `${formatShare(firmShare(f) ?? 0)} din ${formatRon(f.base.value)}` }] : []),
      ...(firm && f ? [{ label: "Cumpărători", value: formatInt(f.buyers) }] : []),
      ...(!firm && lens !== "share" && national > 0 ? [{ label: "Din selecție", value: formatShare((asCount ? count : value) / national) }] : []),
    ] : [];
    const lines: CardLine[] = [];
    if (value > 0 && m.muted && (lens === "seat" || lens === "share" || lens === "value_per_capita")) lines.push({ text: `Gri pe hartă: ${m.muted}` });
    if (value > 0 && f?.buyer && !firm) lines.push({ text: <>Cel mai mare cumpărător: <EntityName id={f.buyer.id} role="authority">{f.buyer.name}</EntityName> · {formatShare(f.buyer.value / f.value)}</> });
    if (value > 0 && f?.record) lines.push({
      // Of the county's value on the card: on one firm's map the facts' own sum is its shares, the card's its own total.
      text: recordWords(f.record.value, value, adjusted, sumsHoldParts(asked)),
      records: sources("Vezi în surse", asked, "value"),
    });
    if (value > 0 && lens === "seat" && f?.seat) for (const r of SEAT_ROWS) {
      const part = f.seat[r.key];
      const said = `${r.indent ? "  " : ""}${r.label}: ${formatRon(part.value)} · ${formatShare(f.value > 0 ? part.value / f.value : 0)}`;
      // The split's first row carries the mark for all of them.
      const words = estimated && r.key === "same" ? <>{said} <EstimateMark /></> : said;
      lines.push(r.seat && part.count > 0
        ? { text: words, records: sources(recordsWords(part.count), { ...asked, filters: { ...asked.filters, firmSeat: r.seat } }) }
        : { text: words });
    }
    // Z3-08: a card's records as a row's: „N înregistrări →”.
    const actions: KitLink[] = count > 0 ? [{ ...sources(recordsWords(count)), glyph: "→" }] : [];
    // „Scoate din calcul” (map final §3.6, kit §5.13): the county's largest buyer, out of every county; not beside a firm.
    const excludable = !firm && f?.buyer && evidence?.exclude && !blocked;
    if (excludable) actions.push({ label: "Scoate cumpărătorul din calcul", onClick: () => evidence!.exclude!({ id: f!.buyer!.id, name: f!.buyer!.name, field: "authority" }, 0) });
    const meta = value > 0 ? (facts.status === "loading" ? "Se calculează cumpărătorul și înregistrarea…" : undefined) : "Nicio înregistrare pentru această întrebare.";
    return { label, value, count, facts: cardFacts, lines, actions, meta };
  };

  // Quantile classes over the counties with a number that is not grey.
  const values = countyMap.shapes
    .map((s) => metricOf(s.key))
    .filter((m) => m.metric !== null && m.metric > 0 && !m.muted)
    .map((m) => m.metric!)
    .sort((a, b) => a - b);
  const th: number[] = [];
  for (let i = 1; i < MAP_STEPS; i++) {
    th.push(
      values[
        Math.min(
          Math.floor((i / MAP_STEPS) * values.length),
          values.length - 1,
        )
      ] ?? 0,
    );
  }
  const bucket = (v: number) => {
    let b = 0;
    while (b < th.length && v > th[b]!) b++;
    return b;
  };
  const shapeClass = (key: string): string => {
    const m = metricOf(key);
    if (m.metric === null || m.metric <= 0) return "ask-county-none";
    return m.muted ? "ask-county-muted" : `ask-county-${bucket(m.metric)}`;
  };
  const ranked = countyMap.shapes
    .map((s) => ({ label: s.label, key: s.key, m: metricOf(s.key) }))
    .filter((r) => r.m.metric !== null && r.m.metric > 0)
    .sort((a, b) => Number(Boolean(a.m.muted)) - Number(Boolean(b.m.muted)) || b.m.metric! - a.m.metric!)
    .slice(0, 10);
  const sold = counties.filter((c) => c.count > 0).length;
  const country = lens === "value_per_capita" || lens === "seat" || lens === "share" ? nationalMetric({ counties, unknown, ...(local ? { local } : {}) }, lens, ready,
    Boolean(asked.filters.county) || asked.filters.uatSiruta != null) : null;
  const tipRow = tip ? rowByKey.get(tip.key) : undefined;
  // Fine print in marks (owner, 17 November 2026: less small print under the map): what the map leaves out is in the
  // legend's (?); Ilfov's seat, the population and the strict list are in an (i) after the national figure.
  const unknownNote = unknown.count > 0 && national > 0 ? `${asCount
    ? `${countWords(unknown.count, "înregistrare", "înregistrări")} (${formatShare(unknownMeasure / national)} din selecție)`
    : `${formatRon(unknown.value)} (${formatShare(unknownMeasure / national)} din selecție, ${countWords(unknown.count, "înregistrare", "înregistrări")})`} ${asCount && unknown.count === 1 ? "are instituția fără județ cunoscut și nu apare" : "au instituția fără județ cunoscut și nu apar"} pe hartă.` : null;
  const strict = local ? localNotes(local) : [];
  const countryMark = lens === "seat" ? <InfoMark title={SEAT_TIP.title} text={`București și Ilfov: firmele mari au sediul în capitală. ${SEAT_TIP.text}`} />
    : lens === "value_per_capita" ? <InfoMark title="Pe locuitor" text={`Populația rezidentă, RPL 2021.${strict[0] ? ` ${strict[0].text}. ${strict[0].tip}` : ""}`} /> : null;

  return (
    <div className="ask-maplayout">
      <div className="ask-mapwrap">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${countyMap.width} ${countyMap.height}`}
          className={`ask-choropleth${fill === "filling" ? " is-filling" : ""}`}
          role="img"
          aria-label="Hartă pe județe"
        >
          <defs>
            {/* Grey for a share on too few records (map final §3.9–§3.10): hatched, the theme's tokens. */}
            <pattern id="ask-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" className="ask-hatch-bg" />
              <line x1="0" y1="0" x2="0" y2="6" className="ask-hatch-line" />
            </pattern>
          </defs>
          {countyMap.shapes.map((s) => {
            const m = metricOf(s.key);
            const move = (e: React.MouseEvent) => setTip({ key: s.key, label: s.label, x: e.clientX, y: e.clientY });
            const said = m.metric !== null && m.metric > 0
              ? (lens === "value" || lens === "count" ? display(m.metric) : metricWords(lens, m.metric)) + (m.muted ? " (date puține)" : "")
              : "nicio înregistrare";
            // Colours and outline are theme tokens (question-results.css), so both themes keep their contrast.
            return (
              <a
                key={s.key}
                href={countyUrl(s.label)}
                aria-label={`${s.label}: ${said}`}
                onClick={(event) => {
                  // A new tab keeps the link; otherwise the card (Enter on the focused county too).
                  if (event.ctrlKey || event.metaKey || event.shiftKey) return;
                  event.preventDefault();
                  setTip(null);
                  setCard({ label: s.label, key: s.key });
                }}
              >
                <path
                  d={s.d}
                  className={`ask-county ${fill === "empty" ? "ask-county-none" : shapeClass(s.key)}${tip?.key === s.key || card?.key === s.key ? " hovered" : ""}`}
                  onMouseEnter={move}
                  onMouseMove={move}
                  onMouseLeave={() => setTip(null)}
                />
              </a>
            );
          })}
          {/* The county whose card is open draws its outline once, from its top both ways (M-03; no camera here). */}
          {card && (() => {
            const s = countyMap.shapes.find((x) => x.key === card.key);
            return s ? <SelectPath key={card.key} id={card.key} d={s.d} className="ask-county-chosen" duration={600 * chartPace()} easing={EASE_CAMERA} /> : null;
          })()}
        </svg>
        <div className="ask-legend qb-tipwrap">
          <span>mai puțin</span>
          {Array.from({ length: MAP_STEPS }, (_, i) => (
            <span key={i} className={`sw ask-county-${i}`} />
          ))}
          <span>mai mult</span>
          {(lens === "seat" || lens === "share" || lens === "value_per_capita") && <span className="sw ask-county-muted" aria-label="date puține" />}
          <span className="qb"><HelpTip tip={unknownNote ? { ...LEGEND_TIP, text: `${LEGEND_TIP.text} ${unknownNote}` } : LEGEND_TIP} /></span>
          {estimated && <EstimateMark />}
        </div>
        {card && (() => {
          const c = cardOf(card.label, card.key);
          return (
            <div className="qb ask-mapcard">
              <DetailCard
                title={c.label}
                {...(c.meta ? { meta: c.meta } : {})}
                facts={c.facts}
                lines={c.lines}
                actions={c.actions}
                onClose={() => setCard(null)}
              />
            </div>
          );
        })()}
        {country !== null && (
          <p className="ask-fine">Pe țară: {metricWords(lens, country)}{lens === "seat" ? " la firme din județ" : ""}{countryMark && <>{" "}{countryMark}</>}</p>
        )}
        {lens === "seat" && country === null && (
          <p className="ask-fine qb-tipwrap-sm">București și Ilfov: firmele mari au sediul în capitală <span className="qb"><HelpTip tip={SEAT_TIP} /></span></p>
        )}
        {/* The strict list's line is in the per-inhabitant (i) when the national figure is drawn. */}
        {strict.slice(lens === "value_per_capita" && country !== null ? 1 : 0).map((note) => (
          <p key={note.text} className="ask-fine qb-tipwrap-sm">{note.text} <span className="qb"><HelpTip tip={{ title: "Primăriile și consiliile județene", text: note.tip }} /></span></p>
        ))}
        {tip && (
          <TipBox x={tip.x} y={tip.y}>
            <CountyTip label={tip.label} value={tipRow?.value ?? 0} count={tipRow?.count ?? 0} national={national} asCount={asCount}
              lens={lens} metric={metricOf(tip.key)} estimated={estimated} />
          </TipBox>
        )}
      </div>
      <div className="ask-mapside-wrap">
        {firm && <p className="ask-fine ask-mapside-lead">Apare în {countWords(sold, "județ", "județe")}</p>}
        <table className="ask-table ask-mapside">
          <tbody>
            {ranked.map((r, i) => (
              <tr key={r.key}>
                <td className="pos">{i + 1}</td>
                <td>
                  <a href={countyUrl(r.label)}>
                    {r.label} →
                  </a>
                </td>
                <td className="num">{lens === "value" || lens === "count" ? display(r.m.metric!) : lens === "value_per_capita" ? formatInt(Math.round(r.m.metric!)) : metricWords(lens, r.m.metric!)}{r.m.muted ? " ·" : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {lens !== "value" && lens !== "count" && <p className="ask-fine">{LENS_UNIT[lens] === "lei/locuitor" ? "lei pe locuitor" : LENS_UNIT[lens]}{ranked.some((r) => r.m.muted) ? " · „·” = date puține" : ""}</p>}
      </div>
    </div>
  );
}
