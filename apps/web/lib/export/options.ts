/*
 * The entity export's choices (owner, 6 December 2026: a journalist asked for an institution's suppliers, all years,
 * largest first, as a PDF with the site's logo). Read from the address of the export, so a link can be kept; anything
 * unknown falls back to the default, never to an error.
 */

export const EXPORT_SECTIONS = ["rezumat", "parteneri", "inregistrari", "afara", "semnale"] as const;
export type ExportSection = typeof EXPORT_SECTIONS[number];

/** What the first press exports: the summary and the partners' ranking. Signals are the reader's choice (owner). */
export const DEFAULT_SECTIONS: readonly ExportSection[] = ["rezumat", "parteneri"];

export const EXPORT_ROWS = [10, 25, 50, "toate"] as const;
export type ExportRows = typeof EXPORT_ROWS[number];
export const DEFAULT_ROWS: ExportRows = 25;
/** „Toate” stops here: past it the PDF says how many are missing and names the CSV. */
export const EXPORT_ROWS_CAP = 1000;

export type ExportOrder = "valoare" | "data";

/** The first year the archive holds and the last a period may name. */
export const EXPORT_FIRST_YEAR = 2007;

export interface ExportOptions {
  sections: ExportSection[];
  /** Rows of each list. */
  rows: number;
  /** The reader asked for all of them (the cap applies). */
  allRows: boolean;
  /** Inclusive years; null on either side is open. */
  from: number | null;
  to: number | null;
  /** The records' order; partners are always by value. */
  order: ExportOrder;
}

const year = (value: string | null | undefined, now: number): number | null => {
  if (!value || !/^\d{4}$/.test(value)) return null;
  const y = Number(value);
  return y >= EXPORT_FIRST_YEAR && y <= now ? y : null;
};

export function readExportOptions(get: (key: string) => string | null | undefined, now: Date = new Date()): ExportOptions {
  const asked = (get("cu") ?? "").split(",").map((s) => s.trim()).filter((s): s is ExportSection => (EXPORT_SECTIONS as readonly string[]).includes(s));
  const sections = EXPORT_SECTIONS.filter((s) => (asked.length ? asked : DEFAULT_SECTIONS).includes(s));
  const rowsRaw = get("randuri");
  const allRows = rowsRaw === "toate";
  const rows = allRows ? EXPORT_ROWS_CAP : ([10, 25, 50] as number[]).includes(Number(rowsRaw)) ? Number(rowsRaw) : DEFAULT_ROWS as number;
  let from = year(get("din"), now.getFullYear()), to = year(get("pana"), now.getFullYear());
  if (from !== null && to !== null && from > to) [from, to] = [to, from];
  return { sections, rows, allRows, from, to, order: get("ordine") === "data" ? "data" : "valoare" };
}

/** The export's address for these choices (defaults left out). */
export function exportHref(id: string, role: "furnizor" | "autoritate", o: { sections: readonly ExportSection[]; rows: ExportRows; from: number | null; to: number | null; order: ExportOrder }): string {
  const p = new URLSearchParams({ id, rol: role });
  const sections = EXPORT_SECTIONS.filter((s) => o.sections.includes(s));
  if (sections.join(",") !== DEFAULT_SECTIONS.join(",")) p.set("cu", sections.join(","));
  if (o.rows !== DEFAULT_ROWS) p.set("randuri", String(o.rows));
  if (o.from !== null) p.set("din", String(o.from));
  if (o.to !== null) p.set("pana", String(o.to));
  if (o.order !== "valoare") p.set("ordine", o.order);
  return `/api/entity-export?${p.toString().replaceAll("%2C", ",")}`;
}

/** „toți anii”, „2025”, „2021–2025”, „din 2021”, „până în 2025”. */
export function periodLabel(from: number | null, to: number | null): string {
  if (from === null && to === null) return "toți anii";
  if (from !== null && to !== null) return from === to ? String(from) : `${from}–${to}`;
  return from !== null ? `din ${from}` : `până în ${to}`;
}

/** The file's name: the entity's name in plain letters, the period, never more than a filename can hold. */
export function exportFilename(name: string, from: number | null, to: number | null): string {
  const plain = name.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase().slice(0, 60) || "entitate";
  const period = from === null && to === null ? "" : `-${periodLabel(from, to).replace(/[^0-9]+/g, "-").replace(/^-+|-+$/g, "")}`;
  return `cinecastiga-${plain}${period}.pdf`;
}
