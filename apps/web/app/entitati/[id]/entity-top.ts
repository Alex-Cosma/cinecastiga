import { countWords } from "../../../lib/ask/answer-text";
import { sumDecimalStrings } from "../../../lib/ask/evidence";
import { WITH_OTHERS } from "../../../lib/consortium";
import { formatInt, formatRon } from "../../../lib/format";
import type { EntityYear } from "../../../lib/marts";

/*
 * The entity page's top (owner, 2 November 2026): the risk against its bands, a ledger of the activity per channel
 * (its swatches are the chart's legend) and the value per year, as bars per channel; for a firm, its turnover per year
 * as a dashed line over them. Pure: the page computes it on the server, the chart (EntityYears) only draws it.
 */

/** Where the risk scale's „slab” starts: the lowest score a weak band displays (risk-score.ts, „0 · 20–39 · 40–67 · 68–100”). */
export const RISK_SCALE_SLAB = 20;

/** A year of the chart: per channel, its records, its value and its share of the scale; `partial` is the year in progress. */
export interface YearBar {
  year: number;
  nDa: number; valueDa: number;
  nCt: number; valueCt: number;
  total: number;
  daPct: number; ctPct: number;
  /**
   * A firm that won contracts with other winners (owner, 15 December 2026): the year as its two facts, won alone
   * (direct acquisitions and contracts with one winner) and the whole value of the contracts won with others. `total`
   * is then their sum and the bar is drawn from them, not per channel. Null on every other chart.
   */
  own: { nAlone: number; alone: number; alonePct: number; nJoint: number; joint: number; jointPct: number } | null;
  turnover: number | null; turnoverPct: number | null;
  partial: boolean;
  /** A year after the last one with records, up to the current one (UX audit Z5-15): drawn empty and named. */
  silent: boolean;
}
export interface YearsModel {
  bars: YearBar[]; ticks: { label: string; pct: number }[]; turnover: boolean;
  /**
   * The turnover said in a line under the chart instead of drawn (UX audit Z5-25, 16 November 2026): when the most the
   * firm won in a year is under TURNOVER_APART of its largest turnover, one axis would leave its bars invisible.
   */
  turnoverApart: string | null;
}

/** Below this share of the largest turnover, the most won in a year is drawn on its own axis and the turnover is said. */
export const TURNOVER_APART = 0.05;

/** A multiple in the chart's words: whole under 100, then to the tens („7.820”). */
const roundTimes = (x: number): number => (x < 100 ? Math.round(x) : Math.round(x / 10) * 10);

/**
 * „Cifra de afaceri (bilanț): 35,3–56,4 mil. lei pe an, de 1.430–7.820 de ori cât a câștigat; prea mare ca să încapă pe aceeași axă.”
 * `own`: the bars hold the whole value of contracts won with other winners, which is not the firm's alone, so the
 * turnover is not said as a multiple of them.
 */
export function turnoverApartWords(rows: readonly { total: number; turnover: number | null }[], own = false): string {
  const values = rows.flatMap((r) => (r.turnover !== null && r.turnover > 0 ? [r.turnover] : []));
  const lo = Math.min(...values), hi = Math.max(...values);
  // „35,3–56,4 mil. lei”: the unit once when both ends share it.
  const unit = (label: string) => / (mii|mil\.|mld\.)$/.exec(label)?.[0] ?? "";
  const loLabel = unit(axisLabel(lo)) === unit(axisLabel(hi)) ? axisLabel(lo).slice(0, axisLabel(lo).length - unit(axisLabel(lo)).length) : axisLabel(lo);
  const range = lo === hi ? `${axisLabel(hi)} lei` : `${loLabel}–${axisLabel(hi)} lei`;
  const times = own ? [] : rows.flatMap((r) => (r.turnover !== null && r.turnover > 0 && r.total > 0 ? [roundTimes(r.turnover / r.total)] : []));
  const tLo = Math.min(...times), tHi = Math.max(...times);
  // „de 1.430–7.820 de ori”: the range's last number decides the „de” before „ori”.
  const multiple = times.length === 0 ? "" : `, de ${tLo === tHi ? "" : `${formatInt(tLo)}–`}${countWords(tHi, "dată", "ori")} cât a câștigat`;
  return `Cifra de afaceri (bilanț): ${range} pe an${multiple}; prea mare ca să încapă pe aceeași axă.`;
}

/** The scale's top: the first of 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8 × 10ᵏ at or above the largest value. */
export function niceTop(max: number): number {
  if (!(max > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(max));
  return ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((m) => m * power >= max) ?? 10) * power;
}

const decimal = (v: number) => v.toLocaleString("ro-RO", { maximumFractionDigits: 1 });
/** An axis value in the chart's short words: „0”, „750 mii”, „1,5 mil.”, „2 mld.”. */
export function axisLabel(v: number): string {
  if (v >= 1e9) return `${decimal(v / 1e9)} mld.`;
  if (v >= 1e6) return `${decimal(v / 1e6)} mil.`;
  if (v >= 1e3) return `${decimal(v / 1e3)} mii`;
  return decimal(v);
}

/**
 * The chart from the years with records: every calendar year from the first to the current one (a year without records
 * is a gap, never skipped; the years after the last record are `silent`, so a silence shows: UX audit Z5-15,
 * 16 November 2026), the turnover of those years only, and a scale over both so the line and the bars share one axis.
 */
export function yearsModel(years: readonly EntityYear[], turnover: readonly { year: number; value: number }[] | null, currentYear: number,
  /** The turnover drawn apart or on the bars' axis as another reading of the same chart decided (the sums at the base
   *  year's prices follow the SEAP reading's choice, so the chart has the same lines under it in both). */
  apartAs?: boolean,
  /** A firm that won contracts with other winners: each year as won alone and with others (YearBar.own). */
  own = false): YearsModel | null {
  const withRecords = years.filter((y) => y.nDa + y.nCt > 0);
  if (withRecords.length === 0) return null;
  const first = withRecords[0]!.year, lastRecord = withRecords.at(-1)!.year, last = Math.max(lastRecord, currentYear);
  const byYear = new Map(years.map((y) => [y.year, y]));
  const turnoverByYear = new Map((turnover ?? []).map((t) => [t.year, t.value]));
  const rows = Array.from({ length: last - first + 1 }, (_, i) => {
    const year = first + i, y = byYear.get(year);
    const valueDa = Number(y?.valueDa ?? 0), valueCt = Number(y?.valueCt ?? 0), nDa = y?.nDa ?? 0, nCt = y?.nCt ?? 0;
    const facts = own ? ownFacts({ nDa, valueDa: String(valueDa), nCt, valueCt: String(valueCt), nJoint: y?.nJoint ?? 0, jointPart: y?.jointPart ?? "0", jointFull: y?.jointFull ?? "0" }) : null;
    return { year, nDa, valueDa, nCt, valueCt, facts, total: facts ? facts.total : valueDa + valueCt, turnover: turnoverByYear.get(year) ?? null };
  });
  const maxWon = Math.max(...rows.map((r) => r.total)), maxTurnover = Math.max(0, ...rows.map((r) => r.turnover ?? 0));
  // A turnover thousands of times larger than what was won would flatten the bars: drawn apart, said in words.
  const apart = maxTurnover > 0 && (apartAs ?? maxWon < TURNOVER_APART * maxTurnover);
  const top = niceTop(apart ? maxWon : Math.max(maxWon, maxTurnover));
  const pct = (v: number) => Math.round((v / top) * 1000) / 10;
  return {
    bars: rows.map(({ facts, ...r }) => ({ ...r, daPct: pct(r.valueDa), ctPct: pct(r.valueCt),
      own: facts && { nAlone: facts.nAlone, alone: facts.alone, alonePct: pct(facts.alone), nJoint: facts.nJoint, joint: facts.joint, jointPct: pct(facts.joint) },
      turnoverPct: apart || r.turnover === null ? null : pct(r.turnover),
      partial: r.year === currentYear, silent: r.year > lastRecord })),
    ticks: [0, top / 2, top].map((v) => ({ label: axisLabel(v), pct: pct(v) })),
    turnover: !apart && rows.some((r) => r.turnover !== null),
    turnoverApart: apart ? turnoverApartWords(rows, own) : null,
  };
}

/** The sums a firm's two facts are read from: a year's, or the ledger's. */
type JointSums = { nDa: number; valueDa: string; nCt: number; valueCt: string; nJoint?: number; jointPart?: string; jointFull?: string };

/**
 * A firm's own numbers (owner, 15 December 2026): won alone (direct acquisitions and contracts with one winner, the
 * channels' sum less the estimated shares in it) and won with other winners (the whole value of those contracts);
 * `total` is both. Not additive across firms: the whole contract is in the numbers of each of its winners.
 */
export function ownFacts(s: JointSums): { nAlone: number; alone: number; nJoint: number; joint: number; total: number } {
  const nJoint = s.nJoint ?? 0, joint = Number(s.jointFull ?? 0);
  // Cents in whole numbers, so the alone part of a firm that never won alone is exactly 0.
  const alone = Math.max(0, Math.round((Number(s.valueDa) + Number(s.valueCt) - Number(s.jointPart ?? 0)) * 100) / 100);
  return { nAlone: s.nDa + s.nCt - nJoint, alone, nJoint, joint, total: alone + joint };
}

/**
 * The ledger's rows: per channel, the years with the undated rest, so they add up to the page's total. Beside them,
 * the contracts counted once (`nContracts`, an institution's count) and the sums of the contracts with several winners
 * (a firm's two facts, ownFacts).
 */
export function ledgerTotals(years: readonly EntityYear[], undated: Omit<EntityYear, "year">): Required<JointSums> & { nContracts: number } {
  const all = [...years, undated];
  return {
    nDa: all.reduce((n, y) => n + y.nDa, 0), valueDa: sumDecimalStrings(all.map((y) => y.valueDa)),
    nCt: all.reduce((n, y) => n + y.nCt, 0), valueCt: sumDecimalStrings(all.map((y) => y.valueCt)),
    nContracts: all.reduce((n, y) => n + (y.nContracts ?? y.nCt), 0), nJoint: all.reduce((n, y) => n + (y.nJoint ?? 0), 0),
    jointPart: sumDecimalStrings(all.map((y) => y.jointPart ?? "0")), jointFull: sumDecimalStrings(all.map((y) => y.jointFull ?? "0")),
  };
}

/**
 * An institution's years with each contract counted once (owner, 15 December 2026): a contract with several winners
 * is a row per winner in the mart, and one contract to whoever reads the institution's page.
 */
export function contractsOnce<T extends { nCt: number; nContracts?: number }>(y: T): T {
  return { ...y, nCt: y.nContracts ?? y.nCt };
}

/** A line of a year's tip: which swatch of the legend it is, and its words. */
export type YearLine = { key: "da" | "ct" | "alone" | "joint" | "turnover"; text: string };

/**
 * A year's figures as its tip and its name say them: „2021 · 3,9 mil. lei”, then a line per channel and the turnover.
 * A firm's own bar (YearBar.own) says its two facts instead: „singură: …”, „cu alți câștigători: …”.
 */
export function yearWords(bar: YearBar): { head: string; lines: YearLine[] } {
  const lines: YearLine[] = bar.own
    ? [
        ...(bar.own.nAlone > 0 ? [{ key: "alone" as const, text: `singură: ${countWords(bar.own.nAlone, "înregistrare", "înregistrări")} · ${formatRon(bar.own.alone)}` }] : []),
        ...(bar.own.nJoint > 0 ? [{ key: "joint" as const, text: `${WITH_OTHERS}: ${countWords(bar.own.nJoint, "contract", "contracte")} · ${formatRon(bar.own.joint)}` }] : []),
      ]
    : [
        { key: "da", text: `${countWords(bar.nDa, "achiziție directă", "achiziții directe")} · ${formatRon(bar.valueDa)}` },
        ...(bar.nCt > 0 ? [{ key: "ct" as const, text: `${countWords(bar.nCt, "contract", "contracte")} · ${formatRon(bar.valueCt)}` }] : []),
      ];
  if (bar.turnover !== null) lines.push({ key: "turnover", text: `cifră de afaceri · ${formatRon(bar.turnover)}` });
  return { head: `${bar.year}${bar.partial ? " (parțial)" : ""} · ${formatRon(bar.total)}`, lines };
}

/**
 * A signal's evidence line with its period, said once (critique 2 November 2026: „Perioada calculului: 2022 · 2022: 36%
 * din …”): a plain one-year period leads its line as „2021: …”; any other period (a source named, several years, the
 * whole archive) keeps its label.
 */
export function evidenceWithPeriod(label: string, period: string | null, line: string): string {
  if (!period || !/^\d{4}$/.test(period) || label !== `Perioada calculului: ${period}`) return `${label} · ${line}`;
  if (line.startsWith(`${period}:`)) return line;
  // The line's first word in lower case after the year, unless it is an acronym („CPV …”, „HHI …”).
  const first = /^\p{Lu}\p{Ll}/u.test(line) ? line.charAt(0).toLocaleLowerCase("ro-RO") + line.slice(1) : line;
  return `${period}: ${first}`;
}

/** The event a year of the chart sends the records table (TxTable): its year as the table's only filter. */
export const ENTITY_YEAR_EVENT = "entity:year";

/** The event a link of the page sends the records table (UX audit Z5-12): these filters, and nothing else. */
export const ENTITY_TABLE_EVENT = "entity:table";

/** Filters the records table to `filter` and scrolls to it (a partner's records, a channel of the ledger). */
export function showInTable(filter: Readonly<Record<string, unknown>>): void {
  window.dispatchEvent(new CustomEvent(ENTITY_TABLE_EVENT, { detail: filter }));
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.getElementById("achizitii")?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
}

/**
 * Where a year's tip starts, under the plot (critique 2 November 2026: over it, it hid the bar under inspection and
 * took its click; the plot is too narrow for a tip beside a bar): centred on its column, inside the plot's width.
 */
export function tipLeft(index: number, count: number, width: number, tipWidth: number): number {
  const center = ((index + 0.5) / count) * width;
  return Math.min(Math.max(0, center - tipWidth / 2), Math.max(0, width - tipWidth));
}

/**
 * The profile's signals by name, the Esențial form of its score (owner, 18 November 2026): the patterns that count (in
 * the score, most points first), then the signals outside the score, then, last, the patterns found but too few to count
 * („găsit, prea puțin”, drawn quieter), each group in the signals page's tab order. `points` holds only the criteria
 * that add points. Without a computed score nothing is called too few: those patterns come last, plain.
 */
export function signalNames(
  signalTypes: readonly string[],
  points: Readonly<Partial<Record<string, number>>>,
  riskCodes: ReadonlySet<string>,
  order: readonly string[],
  hasScore: boolean,
): { code: string; quiet: boolean }[] {
  const at = (code: string) => { const i = order.indexOf(code); return i < 0 ? order.length : i; };
  const byOrder = (a: string, b: string) => at(a) - at(b);
  const counting = hasScore ? signalTypes.filter((c) => (points[c] ?? 0) > 0).sort((a, b) => (points[b] ?? 0) - (points[a] ?? 0)) : [];
  const rest = signalTypes.filter((c) => !counting.includes(c));
  return [
    ...counting.map((code) => ({ code, quiet: false })),
    ...rest.filter((c) => !riskCodes.has(c)).sort(byOrder).map((code) => ({ code, quiet: false })),
    ...rest.filter((c) => riskCodes.has(c)).sort(byOrder).map((code) => ({ code, quiet: hasScore })),
  ];
}

/** The current calendar year in Romania: the chart's year in progress. */
export const bucharestYear = (now = new Date()): number =>
  Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Bucharest", year: "numeric" }).format(now));

/**
 * The page's own browser title (critique 2 November 2026: every entity tab read „cinecâștigă? — Cine câștigă …”):
 * „BUG FOREST SRL · furnizor, Vaslui”, the layout adding „ — cinecâștigă?”.
 */
export function entityTitle(name: string, role: "supplier" | "authority", county: string | null): string {
  return `${name} · ${role === "supplier" ? "furnizor" : "autoritate"}${county ? `, ${county}` : ""}`;
}
