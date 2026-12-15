import { formatRon } from "./format";
import { titleName } from "./tidy-name";
import type { GlossaryId } from "./glossary";
import { roCount } from "./ro-count";

/**
 * "Pe scurt" on an entity page: one to three plain sentences and two short bar
 * lists, composed only from numbers the page already shows (the KPI total and
 * counts, the partner list) plus the same selection grouped by CPV division.
 * Pure and client-safe; the page supplies the data.
 */

export interface SummaryDivision { code: string | null; name: string | null; valueExact: string; n: number }
export interface SummaryPartner { partnerId: string; partnerName: string | null; totalRon: number; pct: number; nConsortium: number }

/** The words that follow a firm's total when it holds the whole value of contracts won with other winners. */
export const ALONE_OR_WITH_OTHERS = "singură sau cu alți câștigători";

export interface SummaryInput {
  role: "authority" | "supplier";
  /**
   * Same exact total as the "Valoare înregistrată" KPI: an institution's total, or a firm's own total (what it won
   * alone plus the whole value of the contracts won with other winners).
   */
  totalExact: string;
  /** A firm whose total holds contracts won with other winners (owner, 15 December 2026): the total is said as such. */
  withOthers?: boolean;
  nDa: number;
  /** Distinct procedure contracts, as in the KPI. */
  nContracts: number;
  dateFrom: string | null;
  dateTo: string | null;
  divisions: readonly SummaryDivision[];
  /** Distinct contracts with several winners in the selection. */
  nConsortium: number;
  /** First page of the partner list, largest first. */
  partners: readonly SummaryPartner[];
  /**
   * Contracts the value review holds out of the total (above 1 mld. lei and not admitted, or excluded by an
   * administrator as a probable error: owner, 26 November 2026), largest first. The page's table lists them, marked.
   */
  /**
   * Goods written in SEAP as packages (owner, 3 December 2026; lib/entity-packages.ts): given only when their share of
   * the goods bought or sold directly in those years is worth a line. `href` opens the table of records with them.
   */
  packages?: { from: number; to: number; goodsValue: number; packageN: number; packageValue: number; href: string } | null | undefined;
  aboveCap?: { count: number; totalExact: string; rows: readonly { natId: string; title: string | null; contractNo: string | null; valueRonExact: string }[] } | undefined;
}

/** Where the page lists the contracts held out of the total: its table of records, where each one is marked. */
export const ABOVE_CAP_ANCHOR = "#achizitii";

/** A long official title cut at a word, for a sentence: "Proiectare și execuție Magistrala I…". */
export function shortTitle(title: string, max = 70): string {
  // The sentence adds its own quotes: drop the title's ("Contract\"Proiectare…", "„Drum…”").
  const t = title.replace(/^\s*contract\s*(?=["„“])/i, "").replace(/["„”“]/g, "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.–-]+$/, "")}…`;
}

/**
 * One short line under the top (UX audit Z5-04, 16 November 2026; reworded 26 November 2026, when a contract of any
 * size can be held): „2 contracte cu valoare probabil greșită (13,8 mld.) sunt în afara totalului · Vezi în tabel ↓”.
 * The table of records lists them, marked. Null without such contracts.
 */
export function aboveCapSentence(aboveCap: SummaryInput["aboveCap"]): Segment[] | null {
  if (!aboveCap || aboveCap.count <= 0) return null;
  const n = aboveCap.count;
  const value = formatRon(aboveCap.totalExact).replace(/ lei$/, "");
  return [
    n === 1 ? `Un contract cu valoare probabil greșită (${value}) e în afara totalului · ` : `${roCount(n, "un contract", "contracte")} cu valoare probabil greșită (${value}) sunt în afara totalului · `,
    { text: "Vezi în tabel ↓", href: ABOVE_CAP_ANCHOR },
  ];
}

/** `tip`: the words open that glossary explanation (a "(?)" on the page). */
export type Segment = string | { text: string; href?: string; strong?: boolean; tip?: GlossaryId };

export interface SummaryBar {
  key: string;
  label: string;
  href?: string;
  valueLabel: string;
  /** 0–1 share of the entity total (bar width). */
  share: number;
  shareLabel: string;
  /** A part of an institution's total that includes estimated equal shares of contracts with several winners. */
  estimated?: true;
}

export interface EntitySummary {
  sentences: Segment[][];
  /**
   * What the top strip's figures leave out or split, said right under it (owner, 2 November 2026: „Pe scurt” keeps
   * only the domains): the contracts held out of the total, the goods written as packages.
   */
  notes: Segment[][];
  subjectsTitle: string;
  subjects: SummaryBar[];
  partnersTitle: string;
  partners: SummaryBar[];
}

/** Official CPV names use cedilla letters (ş, ţ); show the Romanian comma forms. */
export function readableCpvName(name: string): string {
  return name.replace(/ş/g, "ș").replace(/Ş/g, "Ș").replace(/ţ/g, "ț").replace(/Ţ/g, "Ț").trim();
}

function lowerFirst(s: string): string {
  return s.length > 0 ? s[0]!.toLocaleLowerCase("ro-RO") + s.slice(1) : s;
}

/** "21%"; "<1%" / ">99%" when rounding would hide that a part is missing or present. */
export function shareLabel(share: number): string {
  if (!Number.isFinite(share) || share <= 0) return "0%";
  const pct = Math.round(share * 100);
  if (pct === 0) return "<1%";
  if (pct >= 100 && share < 1) return ">99%";
  return `${Math.min(pct, 100)}%`;
}

export function divisionLabel(d: SummaryDivision): string {
  if (d.code == null) return "Fără cod CPV";
  return d.name ? readableCpvName(d.name) : `Diviziunea CPV ${d.code}`;
}

function yearsPhrase(from: string | null, to: string | null): string | null {
  const y0 = from?.slice(0, 4), y1 = to?.slice(0, 4);
  if (!y0 || !y1 || !/^\d{4}$/.test(y0) || !/^\d{4}$/.test(y1)) return null;
  return y0 === y1 ? `în ${y0}` : `între ${y0} și ${y1}`;
}

function channelsPhrase(nDa: number, nContracts: number): string {
  const da = roCount(nDa, "o achiziție directă", "achiziții directe");
  const ct = roCount(nContracts, "un contract prin procedură", "contracte prin proceduri");
  if (nDa > 0 && nContracts > 0) return `${da} și ${ct}`;
  return nDa > 0 ? da : ct;
}

/** "prin un" stays, but "din un contract" becomes "dintr-un contract". */
function withPreposition(prep: "prin" | "din", phrase: string): string {
  return prep === "din" && /^(un|o) /.test(phrase) ? `dintr-${phrase}` : `${prep} ${phrase}`;
}

/**
 * One line under the top: „24% din valoarea produselor cumpărate direct în 2025–2026 e în pachete fără detalii ·
 * 211 achiziții, 1,94 mil. lei · Vezi în tabel ↓”. A description of the records, not a signal.
 */
export function packagesSentence(role: SummaryInput["role"], p: SummaryInput["packages"]): Segment[] | null {
  if (!p || !(p.goodsValue > 0) || p.packageN <= 0) return null;
  return [
    { text: shareLabel(p.packageValue / p.goodsValue), strong: true },
    ` din valoarea produselor ${role === "authority" ? "cumpărate" : "vândute"} direct în ${p.from}–${p.to} e în `,
    { text: "pachete fără detalii", tip: "pachet-fara-detalii" },
    ` · ${roCount(p.packageN, "o achiziție", "achiziții")}, ${formatRon(String(p.packageValue))} · `,
    { text: "Vezi în tabel ↓", href: p.href },
  ];
}

export function composeEntitySummary(input: SummaryInput): EntitySummary | null {
  const total = Number(input.totalExact);
  if (!Number.isFinite(total) || total <= 0 || input.nDa + input.nContracts === 0) return null;
  const isAuth = input.role === "authority";
  const sentences: Segment[][] = [];

  const years = yearsPhrase(input.dateFrom, input.dateTo);
  sentences.push([
    isAuth ? "A atribuit " : "A câștigat ",
    // "Valoare înregistrată, nu plăți" is the amount's hover tip (owner, 1 November 2026), not words in the sentence.
    { text: formatRon(input.totalExact), strong: true, tip: "valoare-inregistrata" },
    // A firm's total with the whole value of contracts won with other winners is said as both facts together.
    !isAuth && input.withOthers ? `, ${ALONE_OR_WITH_OTHERS}, ` : " ",
    withPreposition(isAuth ? "prin" : "din", channelsPhrase(input.nDa, input.nContracts)),
    years ? `, ${years}.` : ".",
  ]);
  // Right after the total: the contracts above the cap that it leaves out (Cluj-Napoca's metro line).
  const capped = aboveCapSentence(input.aboveCap);
  if (capped) sentences.push(capped);
  const notes: Segment[][] = capped ? [capped] : [];

  const top = input.partners[0];
  const topDivision = input.divisions.find((d) => d.code != null);
  const second: Segment[] = [];
  // Short labels, so that the line fits the card (owner, 1 November 2026): the share says whether it is a majority.
  if (top && top.partnerId !== "0" && top.totalRon > 0) {
    // A part of a whole is said only where the parts are shares that add up: an institution's firms (an estimate
    // where a contract has several winners) and the institutions of a firm that always won alone. A firm's total
    // with whole contracts in it is not set against shares in one sentence.
    const part = !isAuth && input.withOthers ? "" : ` (${shareLabel(top.pct)}${isAuth && top.nConsortium > 0 ? ", cu părți estimate" : ""})`;
    second.push(isAuth ? "Cel mai mare furnizor: " : "Cel mai mare client: ",
      { text: titleName(top.partnerName), href: `/entitati/${top.partnerId}` }, `${part}.`);
  }
  if (topDivision) {
    const share = Number(topDivision.valueExact) / total;
    second.push(`${second.length > 0 ? " " : ""}Domeniu principal: ${lowerFirst(divisionLabel(topDivision))} (${shareLabel(share)}).`);
  }
  if (second.length > 0) sentences.push(second);

  // An institution's contracts with several winners; a firm's are said with its total, above.
  if (isAuth && input.nConsortium > 0) sentences.push([`${roCount(input.nConsortium, "Un contract are", "contracte au")} mai mulți câștigători.`]);

  const packages = packagesSentence(input.role, input.packages);
  if (packages) notes.push(packages);

  const subjects: SummaryBar[] = input.divisions.slice(0, 3).map((d) => {
    const share = Number(d.valueExact) / total;
    return { key: d.code ?? "none", label: divisionLabel(d), valueLabel: formatRon(d.valueExact), share, shareLabel: shareLabel(share) };
  });
  const partners: SummaryBar[] = input.partners.slice(0, 3).map((p) => ({
    key: p.partnerId,
    label: p.partnerId === "0" ? "Partener neidentificat" : p.partnerName ? titleName(p.partnerName) : `Entitate #${p.partnerId}`,
    ...(p.partnerId !== "0" ? { href: `/entitati/${p.partnerId}` } : {}),
    valueLabel: formatRon(p.totalRon),
    share: p.pct,
    shareLabel: shareLabel(p.pct),
    ...(isAuth && p.nConsortium > 0 ? { estimated: true as const } : {}),
  }));

  return {
    sentences,
    notes,
    subjectsTitle: isAuth ? "Ce a atribuit" : "Ce a câștigat",
    subjects,
    partnersTitle: isAuth ? "Cui a atribuit" : "Cine i-a atribuit",
    partners,
  };
}
