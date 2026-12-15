/**
 * Plain-language words for contracts with several winners (client-safe, no server imports).
 *
 * Such a contract appears once per winner in marts.contract_transactions. The source publishes neither each winner's
 * part nor whether they tendered together, so:
 *   - a record (one contract, wherever it is listed) shows the contract's whole value and names the other winners:
 *     coWinnerParts, coWinnersText, jointRecordTip;
 *   - a firm's own total is what it won alone plus the whole value of the contracts won with other winners:
 *     WITH_OTHERS, WITH_OTHERS_TIP;
 *   - a breakdown whose parts must add up (an institution's money by firm) keeps the equal split, marked as an
 *     estimate: ESTIMATED_SHARES, ESTIMATED_SHARES_TIP.
 * These helpers only describe; they never change a number.
 */

import { roCount } from "./ro-count";

export function isConsortium(nWinners: number | null | undefined): nWinners is number {
  return typeof nWinners === "number" && Number.isInteger(nWinners) && nWinners > 1;
}

const BY_NAME = new Intl.Collator("ro", { sensitivity: "base", numeric: true });
// A registration number SEAP sometimes writes before the name is not part of it (lib/format.ts cleanName).
const nameKey = (name: string): string => name.replace(/^(RO)?\d{2,10}\s+/i, "").trim();

/**
 * The other winners of a contract as one short line names them (owner, 15 December 2026): „cu Y”, „cu Y și Z”,
 * „cu Y și încă 3”. One or two others are all named; from three, the first and how many more. `others` are the
 * winners we have a name for; `nWinners` is the published count, so a winner without a name is still counted, never
 * invented. `named` are the given objects, so a page can link each one. They are ordered by name here, whatever
 * order a query listed them in, so every page names the same winner first for the same contract.
 */
export function coWinnerParts<T extends { name: string }>(others: readonly T[], nWinners: number | null | undefined): { named: T[]; more: number } | null {
  if (!isConsortium(nWinners)) return null;
  const nOthers = nWinners - 1;
  const known = others.filter((m) => m.name.trim().length > 0)
    .map((m, i) => ({ m, i })).sort((a, b) => BY_NAME.compare(nameKey(a.m.name), nameKey(b.m.name)) || a.i - b.i)
    .map((x) => x.m).slice(0, nOthers);
  const named = nOthers <= 2 && known.length === nOthers ? known : known.slice(0, 1);
  return { named, more: nOthers - named.length };
}

/** The same line as text: „cu Y și încă 3”; „cu încă un câștigător” when no name is known. */
export function coWinnersText(others: readonly string[], nWinners: number | null | undefined): string | null {
  const parts = coWinnerParts(others.map((name) => ({ name })), nWinners);
  if (!parts) return null;
  const names = parts.named.map((m) => m.name);
  if (names.length === 0) return `cu ${coWinnersMore(parts.more, false)}`;
  return parts.more > 0 ? `cu ${names[0]} și ${coWinnersMore(parts.more, true)}` : `cu ${names.join(" și ")}`;
}

/** The winners the line does not name: „încă 3” after a name, „încă 3 câștigători” on its own. */
export function coWinnersMore(more: number, afterName: boolean): string {
  return afterName ? `încă ${more}` : `încă ${roCount(more, "un câștigător", "câștigători")}`;
}

/**
 * What a record with several winners says once, in its row: whose the value is. `names`: the winners the row may cut
 * short or only count, listed whole on a line of their own: all of them on an institution's row, the others on a
 * firm's.
 */
export function jointRecordTip(nWinners: number, names: readonly string[] = [], whose: "all" | "others" = "others"): { title: string; text: string } {
  const listed = names.filter((n) => n.trim().length > 0);
  return {
    title: `Contract cu ${roCount(nWinners, "un câștigător", "câștigători")}`,
    text: `SEAP nu publică partea fiecăruia; valoarea e a contractului întreg.${listed.length > 0 ? `\n${whose === "all" ? "Câștigători" : "Ceilalți câștigători"}: ${listed.join(", ")}` : ""}`,
  };
}

/**
 * A firm's own total names two facts (owner, 15 December 2026): what it won „singură” and what it won „cu alți
 * câștigători”, the latter at the contracts' whole value. The one explanation of the second, wherever it is shown.
 */
export const WITH_OTHERS = "cu alți câștigători";
export const WITH_OTHERS_TIP = {
  title: "Cu alți câștigători",
  text: "Valoarea întreagă a contractelor câștigate cu alți câștigători. SEAP nu publică partea fiecăruia.",
} as const;

/**
 * The mark of a row in a breakdown (how an institution's money divides between firms) whose value includes equal
 * shares of contracts with several winners: an estimate, said as one.
 */
export const ESTIMATED_SHARES = "estimat";
export const ESTIMATED_SHARES_TIP = {
  title: "Include părți estimate",
  text: "Include părți estimate din contracte cu mai mulți câștigători: SEAP nu publică partea fiecăruia, așa că valoarea e împărțită egal.",
} as const;

/**
 * The site footer's note on contracts with several winners, on an entity's page (owner, 15 December 2026): each role
 * has its rule. `words` end with `last`, which keeps the "?" on its line. As short as the site-wide note they take
 * the place of („Consorții: cote egale”), so the footer is no taller on a phone; the rule itself is in the "?".
 */
export const JOINT_FOOTNOTE = {
  supplier: {
    words: "Cu alții: contract", last: "întreg",
    title: "Contracte câștigate cu alți câștigători",
    text: "La o firmă, înregistrările și totalurile arată valoarea întreagă a contractului. SEAP nu publică partea fiecăruia.",
  },
  authority: {
    words: "Între firme:", last: "estimare",
    title: "Contracte cu mai mulți câștigători",
    text: "Înregistrările arată valoarea întreagă a contractului. Între firmele instituției, valoarea e împărțită egal: o estimare, fiindcă SEAP nu publică partea fiecăruia.",
  },
} as const;
