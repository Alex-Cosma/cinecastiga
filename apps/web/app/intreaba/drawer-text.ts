import { countWords } from "../../lib/ask/answer-text";
import type { DrillResult, DrillRow, DrillSort } from "../../lib/ask/compile";
import { formatEvidenceAmount, type EvidenceFilters, type EvidenceScope, type EvidenceStatus } from "../../lib/ask/evidence";
import type { AskSpec } from "../../lib/ask/spec";
import { leiRounded } from "../../lib/lei";

/*
 * The records drawer's words that depend on its figures (owner, 2 November 2026): on a phone the record comes
 * first, so the title is the part opened with its records counted and the selection's card is one line, with the
 * figures and formatters the desktop card shows. A record's exact value appears only where it says more than the
 * amount listed.
 */

export const records = (n: number) => countWords(n, "înregistrare", "înregistrări");
export const drawerDate = (value: string | null) => value ? value.split("-").reverse().join(".") : "Dată neprecizată";

/**
 * A scope label's name and its „ · înregistrările …” tail („NICOLASEB S.R.L.”, „ · înregistrările din clasament”).
 * The desktop says both; the phone's title puts the count in the tail's place („NICOLASEB S.R.L. · 28 de înregistrări”).
 */
export function splitScopeLabel(label: string): [name: string, tail: string] {
  const match = /^(.+?)( · înregistrările(?: .*)?)$/.exec(label);
  return match ? [match[1]!, match[2]!] : [label, ""];
}

/** The selection's dates, the year said once when both fall in it: „05.01–30.12.2024”. */
export function dateSpan(from: string | null, to: string | null): string | null {
  if (!from) return null;
  if (to === from) return drawerDate(from);
  if (to && from.slice(0, 4) === to.slice(0, 4)) return `${drawerDate(from).slice(0, 5)}–${drawerDate(to)}`;
  return `${drawerDate(from)}–${drawerDate(to)}`;
}

/**
 * The selection's one-line card at every width (UX audit Z3-03): „28 de înregistrări”, „235.150 lei” (to the leu,
 * Decision A, 20 November 2026; the exact sum is under „Cum ajungem la acest rezultat”),
 * „05.01–30.12.2024”, shown joined by „ · ”. A phone leaves the count out: its title already says it.
 */
export function summaryParts(total: number, value: string, from: string | null, to: string | null): string[] {
  const dates = dateSpan(from, to);
  return [records(total), leiRounded(value) ?? "—", ...(dates ? [dates] : [])];
}

/**
 * Beside the selection's sum, on a list that something of the firm selects (a seat, a size, a group of firms) when a
 * listed contract has winners outside the selection: the list adds the contracts whole, while the answer above it
 * adds only the selected firms' estimated equal shares (DrillResult.shareValue). The words before that figure, and
 * the figure to the leu; null on every other list, where the two are one sum and the line says nothing more.
 */
export const SELECTION_SHARE = "din care partea firmelor din selecție:";
export function selectionShare(result: Pick<DrillResult, "shareValue" | "sourceValue">): string | null {
  if (result.shareValue === undefined || Number(result.shareValue) === Number(result.sourceValue)) return null;
  return leiRounded(result.shareValue) ?? null;
}

/** A record's domain line only says something when it is not its title again (Z3-03: „Servicii de cadastru” twice). */
export function cpvRepeatsTitle(title: string | null | undefined, cpv: string | null | undefined): boolean {
  const norm = (text: string | null | undefined) => (text ?? "").trim().toLocaleLowerCase("ro-RO");
  return Boolean(norm(cpv)) && norm(title) === norm(cpv);
}

/**
 * The question (or the part opened) fixes the buyers' county: a county, a locality, one institution. Its rows then
 * leave „Județul instituției” out, the same on every one (Z3-03). Two institutions compared may be in two counties.
 */
export function countyFixed(spec: Pick<AskSpec, "filters">, scope?: Pick<EvidenceScope, "county" | "counties" | "entityIds" | "role"> | undefined): boolean {
  const f = spec.filters;
  if (f.compareWithId || f.compareWith) return Boolean(scope?.county || (scope?.role === "authority" && scope.entityIds?.length === 1));
  return Boolean(f.county || f.uatSiruta || f.authorityId || scope?.county || scope?.counties?.length === 1
    || (scope?.role === "authority" && scope.entityIds?.length === 1));
}

/**
 * A record's value in its stored precision, when the amount's own tip (to the ban, components/Lei.tsx) does not already say it:
 * more decimals than shown. Null otherwise: the pair is left out. A contract with several winners is listed at its
 * whole value (owner, 15 December 2026), which is the source's own figure: no share to spell out.
 */
export function recordExactValue(row: Pick<DrillRow, "valueExact">): string | null {
  const exact = formatEvidenceAmount(row.valueExact, true);
  return exact !== formatEvidenceAmount(row.valueExact) ? exact : null;
}

/**
 * The contract's whole value for a row's details, only where it is another figure than the row's own value. A row is
 * the contract at its whole value since 15 December 2026, so the pair would say the same amount twice; it stays for a
 * row that still carries a winner's share (an answer of a server before the change).
 */
export function wholeContractValue(row: Pick<DrillRow, "valueExact" | "contractValueFull">): string | null {
  if (row.contractValueFull === null) return null;
  return Number(row.contractValueFull) === Number(row.valueExact) ? null : row.contractValueFull;
}

/**
 * One firm's own list (the question is about a firm, or the part opened is one firm): each row is one of its
 * contracts, so the row's note names the other winners. On any other list a row names all the contract's winners.
 * Two firms compared are not one firm's list until a side is opened.
 */
export function firmList(spec: Pick<AskSpec, "filters">, scope?: Pick<EvidenceScope, "entityIds" | "role"> | undefined): boolean {
  const f = spec.filters;
  if (scope?.role === "supplier" && scope.entityIds?.length === 1) return true;
  return Boolean(f.supplierId || f.supplierName) && !(f.compareWithId || f.compareWith);
}

/**
 * The order the list's control shows. `whole` (the contract's full value) was an order of its own while a row was a
 * winner's share; a row is the whole contract since 15 December 2026, so it is „Valoare”: one option, and a link
 * that names `whole` keeps working.
 */
export function drawerSort<T extends DrillSort | undefined>(sort: T): Exclude<T, "whole"> | "value" {
  return (sort === "whole" ? "value" : sort) as Exclude<T, "whole"> | "value";
}

/**
 * A row's key in the list. A record is a contract or a direct acquisition (its channel and source id), whoever won
 * it: never a winner's id, which once told apart the rows of one contract. Its place on the page keeps the keys
 * distinct whatever a server sends; the contracts held out of the totals are listed before the others, apart.
 */
export function recordKey(row: Pick<DrillRow, "src" | "refId" | "valueHeld">, index: number): string {
  return `${row.valueHeld ? "held:" : ""}${row.src}:${row.refId ?? "?"}:${index}`;
}

/**
 * A record's state, said only where its kind does not already say it (owner, 2 November 2026): a direct acquisition
 * listed is an accepted offer and a contract has no state, so neither repeats it. Any other or missing state is shown.
 */
export function stateNote(row: Pick<DrillRow, "state" | "src">): string | null {
  if (row.src === "da") return row.state === "Oferta acceptata" ? null : row.state ?? "Stare neprecizată";
  return row.state;
}

/*
 * „Ce fel de achiziții” is the drawer's only list filter besides the search (owner, 2 November 2026): every direct
 * acquisition it lists is an accepted offer and a contract has no state (compile.ts, daTx and contractTx), so the
 * former „Starea ofertei” split the list exactly as the kind does, and the two together could only empty it.
 */

/**
 * A saved filter's kind (a link, a clip, a watch made with „Starea ofertei”): its state read as the kind it meant.
 * Any other state, or one the saved kind contradicts, is kept as saved: a saved filter never broadens the list.
 */
export function savedKind(filters: EvidenceFilters | undefined): { stream: string; state: string } {
  const kind = filters?.state === "Oferta acceptata" ? "da" : filters?.state === "__unknown" ? "contracts" : null;
  return kind && (!filters?.stream || filters.stream === kind)
    ? { stream: kind, state: "" }
    : { stream: filters?.stream ?? "", state: filters?.state ?? "" };
}

/** Records per kind for its options, from the selection's records per state (the same reading). */
export function kindCounts(statuses: readonly Pick<EvidenceStatus, "state" | "count">[]): { da: number; contracts: number } {
  const of = (state: string | null) => statuses.filter((s) => s.state === state).reduce((n, s) => n + s.count, 0);
  return { da: of("Oferta acceptata"), contracts: of(null) };
}
