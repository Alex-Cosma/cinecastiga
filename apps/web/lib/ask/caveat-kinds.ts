/**
 * Where an answer's notes are read (owner, 19 November 2026). An answer carries every note that shaped its number
 * (compile.ts `caveats`): the export and a saved capture keep them all. The page shows them by kind:
 *
 *  - "general": a rule of the site or the fixed definition of a condition (the sources, the ceilings, whose county a
 *    county is). The guide says it (/metodologie#totaluri and „Alte reguli ale site-ului”); the page does not repeat it.
 *  - "shown": the reader would read the number wrongly without it: a word matched approximately, a name chosen among
 *    several, a period cut or a year only partly in the data. One line under the answer, in both modes.
 *  - "calc": how this question was read (what a word leaves out, who a locality includes, a threshold). In „Cum am
 *    calculat”, Complet only.
 *
 * A note this file does not know is "calc": shown where the details are, never dropped. The patterns are the openings
 * of the texts in compile.ts, filters/describe.ts and per-capita.ts; caveat-kinds.test.ts feeds the real texts through.
 *
 * One note is not the engine's (owner, 15 December 2026): where a figure on screen is a sum of estimated equal shares
 * of contracts with several winners, „Cum am calculat” says so (estimatedPart, estimateNote below). The engine's old
 * sentence on the split was part of a „Sursă:” note, a general rule the page did not show; the rule is now that a
 * record and a firm's own total are whole, so the split is said only on the answers that still show it.
 */
import { ESTIMATED_SHARES_TIP } from "../consortium";

export type CaveatKind = "general" | "shown" | "calc";

const GENERAL: readonly RegExp[] = [
  /^Sursă:/,
  /^Contractele prin proceduri peste 1 miliard lei /,
  // The wording while direct acquisitions stopped at 2 mil. lei (until the bound was lifted): saved captures carry it.
  /^Achizițiile directe peste .+ lei sunt excluse/,
  /^Achizițiile directe intră în totaluri la orice valoare/,
  // The wording before 20 December 2026 (offline acquisitions joined the totals): saved captures still carry it.
  /^Doar achizițiile directe acceptate/,
  /^Achizițiile directe acceptate în catalog și cele offline/,
  /^Riscul \(0–100\) este un semnal statistic/,
  /^Județul = sediul /,
  /^Județul firmei = /,
  /^„O singură ofertă”: /,
  /^Filtrul pe angajați /,
  /^Filtrul «conduse azi de» /,
  /^Pe locuitor: /,
  /^Populația afișată este /,
  /^Mărimea e valoarea întregului contract /,
];

/** A year or a period only partly in the data (partialYearsCaveat, PERIOD_UNKNOWN_CAVEAT, TREND_2018_NOTE). */
const PARTIAL: readonly RegExp[] = [
  /^(?:An|Ani) (?:cu date parțiale sau provizorii|acoperi(?:t|ți) parțial de date)/,
  /^Perioada aleasă include /,
  /^Nu am putut citi perioada acoperită/,
  /^2018 e incomplet/,
  /^Și contractele din 2018 /,
];

const SHOWN: readonly RegExp[] = [
  /^Am interpretat „/,
  /am ales/i,
  /^Am restrâns /,
  /^Riscul și semnalele sunt calculate pe TOATĂ activitatea/,
  // Notes of older answers and of the written question's reading („am ignorat …”, „… nu există”, „în afara …”).
  /nu există|ignor|în afara/i,
  ...PARTIAL,
];

export function caveatKind(text: string): CaveatKind {
  if (GENERAL.some((pattern) => pattern.test(text))) return "general";
  if (SHOWN.some((pattern) => pattern.test(text))) return "shown";
  return "calc";
}

/** What follows the years in a partial-years note: why it matters, and that late publications may still raise it. */
const PARTIAL_TAIL = / (?:Totalul lui|Totalurile lor|Diferența dintre cei doi ani|Valoarea lui|Valorile lor|SEAP publică) /;

/** The line under the answer: a partial-years note keeps its first sentence (which years, which months). */
export function shownWords(text: string): string {
  if (!PARTIAL.some((pattern) => pattern.test(text))) return text;
  const tail = PARTIAL_TAIL.exec(text);
  return tail ? text.slice(0, tail.index) : text;
}

/**
 * A note as „Cum am calculat” says it: a locality's note keeps who it includes and drops how a town hall is matched to
 * its locality (UAT_SCOPE_METHOD, a fixed rule: the guide's „Tipul instituției”).
 */
export function calcWords(text: string): string {
  if (!text.startsWith("Localitatea „")) return text;
  const method = text.indexOf(" Asocierea autoritate–UAT este o inferență a aplicației");
  return method < 0 ? text : text.slice(0, method);
}

/**
 * An answer's notes for the page: `shown` under the answer in both modes, `calc` in „Cum am calculat”. A note cut for
 * its line under the answer is whole in „Cum am calculat”.
 */
export function splitCaveats(caveats: readonly string[]): { shown: string[]; calc: string[] } {
  const shown: string[] = [], calc: string[] = [];
  for (const text of caveats) {
    const kind = caveatKind(text);
    if (kind === "general") continue;
    if (kind === "calc") { calc.push(calcWords(text)); continue; }
    const line = shownWords(text);
    shown.push(line);
    if (line !== text) calc.push(text);
  }
  return { shown, calc };
}

/** A question and its answer, as far as the estimate's rule reads them (AskSpec, BlockData). */
type Asked = { dataset?: string | undefined; dim?: string | undefined; filters: { [key: string]: unknown } };
type Answer = {
  block: string;
  rows?: readonly { joint?: number | undefined }[]; group?: unknown;
  stat?: { joint?: number | undefined };
  series?: readonly { joint?: number | undefined }[];
};

/** The conditions that keep records by something of the firm: one firm, a person's firms, the firm's seat, size or age. */
const FIRM_KEYS = ["supplierId", "supplierName", "adminPersonKey", "adminName", "firmSeat", "seatCounty", "minEmployees", "maxEmployees", "newSince", "mainClient"] as const;
export function keepsByFirm(spec: Asked): boolean {
  return FIRM_KEYS.some((key) => spec.filters[key] !== undefined && spec.filters[key] !== null && spec.filters[key] !== "");
}

/**
 * The figure of an answer that is a sum of estimated equal shares, or null. A contract with several winners is whole
 * on a record, in a firm's own total and on the institutions' side; it is split equally only where parts must add up
 * by something of the firm:
 *  - "band": a ranking of firms' own totals narrowed to a category (size, age): the category's total and its
 *    percentage of the selection;
 *  - "seat", "share": the map's lenses „Firme din județ” and „Cota firmei”;
 *  - "sums": every sum of the answer: a selection kept by the firm's seat, size or age, a person's firms, or a list of
 *    firms that does not carry their own totals (an answer from before the rule).
 * One firm's own total, its years and what divides it („Din care”, lib/ask/answer-facts.ts) hold its contracts whole.
 * Never on direct acquisitions alone: each has one winner. `lens`: the map's lens on screen.
 */
export type EstimatedPart = "band" | "seat" | "share" | "sums";
export function estimatedPart(spec: Asked, data: Answer, lens?: string | null): EstimatedPart | null {
  if (spec.dataset === "da") return null;
  const own = (rows: Answer["rows"]) => rows?.some((row) => row.joint !== undefined) ?? false;
  const oneFirm = Boolean(spec.filters["supplierId"]);
  switch (data.block) {
    case "table":
      if (own(data.rows)) return data.group ? "band" : null;
      return spec.dim === "supplier" || keepsByFirm(spec) ? "sums" : null;
    case "map":
      if (lens === "seat" || lens === "share") return lens;
      return keepsByFirm(spec) && !oneFirm ? "sums" : null;
    case "stat":
      return data.stat?.joint === undefined && keepsByFirm(spec) ? "sums" : null;
    case "timeseries":
      return !own(data.series) && keepsByFirm(spec) ? "sums" : null;
    case "breakdown":
      return keepsByFirm(spec) && !oneFirm ? "sums" : null;
    default:
      return null;
  }
}

/** The estimated figure by its name on screen; none where every sum of the answer is one. */
const ESTIMATED_LABEL: Record<EstimatedPart, string | null> = { band: "Totalul categoriei", seat: "Firme din județ", share: "Cota firmei", sums: null };

/** The line of „Cum am calculat”: the shared explanation of the estimate (lib/consortium.ts), after the figure's name (`named`: as the screen spells it, „Cota firmelor”). */
export function estimateNote(part: EstimatedPart, named?: string): string {
  const label = named ?? ESTIMATED_LABEL[part], text = ESTIMATED_SHARES_TIP.text;
  return label ? `„${label}” ${text.charAt(0).toLocaleLowerCase("ro-RO")}${text.slice(1)}` : text;
}
