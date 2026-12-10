/**
 * Plain-language labels for consortium shares (client-safe, no server imports).
 *
 * A contract with several winners appears once per winner in
 * marts.contract_transactions. `closing_value` is that winner's estimated share:
 * the source does not publish member amounts, so the value is split equally and
 * the last member receives the rounding remainder (apps/ingestion normalize/marts).
 * These helpers only describe that existing split; they never change a number.
 */

import { roCount } from "./ro-count";

const FRACTIONS: Record<number, string> = { 2: "½", 3: "⅓", 4: "¼", 5: "⅕", 6: "⅙" };

/** "⅓" for small consortia, null when an exact glyph would be hard to read. */
export function consortiumFraction(nWinners: number): string | null {
  return FRACTIONS[nWinners] ?? null;
}

export function isConsortium(nWinners: number | null | undefined): nWinners is number {
  return typeof nWinners === "number" && Number.isInteger(nWinners) && nWinners > 1;
}

/**
 * "⅓ din 381.909.792 lei · consorțiu de 3", or for larger consortia
 * "parte egală din 1.234.567 lei · consorțiu de 8". Null for a single winner.
 * `fullValue` is the whole contract amount, already formatted by the caller.
 */
export function consortiumShareLabel(nWinners: number | null | undefined, fullValue: string | null): string | null {
  const parts = consortiumShareParts(nWinners, fullValue);
  return parts && `${parts[0]} · ${parts[1]}`.replace(/\u00a0/g, " ");
}

/**
 * The same label in its two pieces, for a narrow column that sets them on two lines (polish H3, 20 November 2026):
 * ["¼ din 9.059.483.352 lei", "consorțiu de 4"]. The amount keeps its "lei" (a no-break space) and the count its
 * words, so neither piece breaks inside itself.
 */
export function consortiumShareParts(nWinners: number | null | undefined, fullValue: string | null): [string, string] | null {
  if (!isConsortium(nWinners)) return null;
  const fraction = consortiumFraction(nWinners);
  const part = fraction ?? "parte egală";
  const of = fullValue ? `${part} din ${fullValue.replace(/ (?=lei$)/, "\u00a0")}` : fraction ? `${fraction} din contract` : "parte egală din contract";
  return [of, `consorțiu\u00a0de\u00a0${nWinners}`];
}

/**
 * The two lines under a member's share in a narrow value column (owner, 10 December 2026, variant A): the share of the
 * whole contract, then the consortium. The whole contract's sum comes written short by the caller („4,7 mld. lei”,
 * „473,9 mil. lei”; to the leu under a million), because the column cannot hold it to the leu: with it, the first
 * line never breaks (no-break spaces throughout), so there are always exactly two. A consortium too large for a
 * fraction glyph says „1/8”, which fits where „parte egală” would not. The exact sum is the explanation's
 * (consortiumExplanation). Null for a single winner.
 */
export function consortiumShareLines(nWinners: number | null | undefined, fullValueShort: string | null): [string, string] | null {
  if (!isConsortium(nWinners)) return null;
  const part = consortiumFraction(nWinners) ?? `1/${nWinners}`;
  return [`${part} din ${fullValueShort ?? "contract"}`.replace(/ /g, "\u00a0"), `consorțiu\u00a0de\u00a0${nWinners}`];
}

/**
 * "cu CONCELEX și Concelex Engineering", "cu A, B și încă 3" — the other members
 * of the consortium by name. `others` are the names we have; `nWinners` is the
 * published member count, so missing names are still counted, never invented.
 */
export function consortiumMembersLabel(others: readonly string[], nWinners: number, maxNames = 2): string | null {
  if (!isConsortium(nWinners)) return null;
  const nOthers = nWinners - 1;
  const names = others.filter((n) => n.trim().length > 0).slice(0, Math.min(maxNames, nOthers));
  if (names.length === 0) return null;
  const rest = nOthers - names.length;
  if (rest <= 0) {
    return names.length === 1 ? `cu ${names[0]}` : `cu ${names.slice(0, -1).join(", ")} și ${names[names.length - 1]}`;
  }
  return `cu ${names.join(", ")} și încă ${roCount(rest, "un membru", "membri")}`;
}

/**
 * consortiumPhrase in pieces, so a page can link each named member: the joining words as strings, the members as
 * they were given, in order. Joined by name, it reads exactly like consortiumPhrase.
 */
export function consortiumPhraseParts<T extends { name: string }>(others: readonly T[], nWinners: number): (string | T)[] {
  if (!isConsortium(nWinners)) return [];
  const named = others.filter((m) => m.name.trim().length > 0).slice(0, Math.min(2, nWinners - 1));
  if (named.length === 0) return ["contract în consorțiu"];
  const rest = nWinners - 1 - named.length;
  const parts: (string | T)[] = ["consorțiu cu "];
  named.forEach((m, i) => {
    if (i > 0) parts.push(rest > 0 || i < named.length - 1 ? ", " : " și ");
    parts.push(m);
  });
  if (rest > 0) parts.push(` și încă ${roCount(rest, "un membru", "membri")}`);
  return parts;
}

/** "consorțiu cu A și B", or "contract în consorțiu" when no member names are known. */
export function consortiumPhrase(others: readonly string[], nWinners: number): string {
  const members = consortiumMembersLabel(others, nWinners);
  return members ? `consorțiu ${members}` : "contract în consorțiu";
}

/**
 * Tooltip/explanation shared by the tables: why the amount is a share. `fullValue`: the whole contract's sum to the
 * leu, already formatted, said on a first line of its own where the row writes it short.
 */
export function consortiumExplanation(nWinners: number, fullValue: string | null = null): string {
  return `${fullValue ? `Contractul întreg: ${fullValue}.\n` : ""}Contractul are ${roCount(nWinners, "un câștigător", "câștigători")} în consorțiu. Sursa nu publică partea fiecăruia, așa că împărțim valoarea egal între membri (estimare). Suma nu a fost atribuită de ${nWinners} ori; valorile înregistrate nu sunt plăți.`;
}

/** Ranking marker: the partner's total includes consortium shares. */
export function consortiumRankingNote(nContracts: number): string {
  return nContracts === 1
    ? "Totalul include partea estimată dintr-un contract în consorțiu (împărțire egală între membri)."
    : `Totalul include părțile estimate din ${roCount(nContracts, "un contract", "contracte")} în consorțiu (împărțire egală între membri).`;
}
