import type { DbSql } from "@seap/db";
import { divisionKind, VALUE_RANGES, type PurchaseKind } from "./purchase";

/*
 * Contracts with several winners in Întreabă (owner, 15 December 2026; lib/consortium.ts, BUILD-BRIEF of the change).
 *
 * marts.contract_transactions holds such a contract once per winner, with that winner's estimated equal share
 * (closing_value), the contract's value (contract_value_full) and how many winners it has (n_winners). Three rules
 * follow, and this file holds what the engine needs for each:
 *
 * - A record is the contract: one row in a list, at the contract's whole value, the other winners named
 *   (onePerContract, otherWinnersSql). A list selected by something of the firm (its seat, its size, a group of
 *   firms) keeps a contract once when at least one of its winners is selected.
 * - A count of records on the side of the institutions, of a territory or of the country counts a contract once
 *   (jointExtra: the per-winner rows beyond one per contract, taken out of a count of rows). A firm's own count is
 *   its rows: it is one winner of each of its contracts.
 * - A firm's own total is what it won alone plus the whole value of the contracts it won with other winners
 *   (adjusted.ts wholeValue; the rollups' v - vj_part + vj_full). Sums that must add up over firms stay on the shares.
 *
 * Nothing here reads or changes a signal or the score.
 */
type Fragment = ReturnType<DbSql>;

/**
 * Tests only. The parity tests of the rollups compare each rollup function's rows with the live grouping it replaces
 * (rollups.integration.test.ts): both are sums and counts of per-winner rows. With this on, the engine answers as
 * those functions do (a contract counted once per winner, a firm's row the sum of its shares, a list of one row per
 * winner), so that comparison stays like with like; the reading of contracts with several winners has its own tests.
 */
let perWinnerReading = false;
export function perWinnerReadingForTests(on: boolean): void { perWinnerReading = on; }
export const readsPerWinner = (): boolean => perWinnerReading;

/**
 * The rows of contracts with several winners under the names the record conditions read on `d` (predicates.ts
 * rowPredicates, written for either mart or their union): 113 thousand of the million contract rows on the local copy
 * of 15 December 2026, so a pass over them costs a fraction of the selection's own. The source's value in both
 * readings (closing_value_src): which records are counted never depends on the prices' year (adjusted.ts).
 */
export function jointRows(sql: DbSql): Fragment {
  return sql`(
    select c.authority_id, c.supplier_id, c.county, c.cpv_code, c.closing_value, c.closing_value as closing_value_src, c.contract_value_full,
           c.finalization_date, c.is_single_bidder, c.procedure_type, c.n_winners, c.contract_id, 'contracts'::text as src
    from marts.contract_transactions c where c.n_winners > 1
  )`;
}

/**
 * How many rows a count of the selection's rows holds beyond one per contract, by `key` (a column of `d`, or an
 * expression over it): `where` is the selection, as its aggregate reads it. A contract with three winners selected
 * adds two. Zero on direct acquisitions, which have one supplier: a caller on that channel alone does not ask.
 */
export function jointExtraSql(sql: DbSql, where: Fragment, key: Fragment): Fragment {
  return sql`select ${key} k, (count(*) - count(distinct d.contract_id))::bigint x from ${jointRows(sql)} d where ${where} group by 1`;
}

/** jointExtraSql read into a lookup by key (null for the rows without one); `total`: all of them. */
export async function jointExtraBy(sql: DbSql, where: Fragment, key: Fragment): Promise<Extras> {
  const rows = (await sql`${jointExtraSql(sql, where, key)}`) as unknown as { k: string | number | null; x: string }[];
  const by = new Map(rows.map((r) => [r.k === null ? null : String(r.k), Number(r.x)]));
  return { of: (k) => by.get(k === undefined || k === null ? null : String(k)) ?? 0, total: rows.reduce((sum, r) => sum + Number(r.x), 0), entries: [...by.entries()] };
}

/** The same for the whole selection. */
export async function jointExtra(sql: DbSql, where: Fragment): Promise<number> {
  const [row] = (await sql`select (count(*) - count(distinct d.contract_id))::bigint x from ${jointRows(sql)} d where ${where}`) as unknown as { x: string }[];
  return Number(row?.x ?? 0);
}

/** What a count is grouped by, for the rows beyond one per contract: the answer's own grouping, in its own words. */
export type ExtraKey =
  | { by: "total" | "year" | "month" | "county" | "division"; /** A bar's part: the channel or the CPV division. */ part?: "channel" | "domain" }
  /** The builder's windows: the procedure as SEAP declares it, and the size range of the whole purchase (sizeRangeSql). */
  | { by: "procedure" | "size"; part?: undefined }
  /** Any other grouping: a column of `d` or an expression over it, read live. */
  | { by: "sql"; key: Fragment };
export interface Extras { of: (k: string | null | undefined) => number; total: number; /** Every key that has any, with its figure. */ entries: [string | null, number][] }
export const NO_EXTRAS: Extras = { of: () => 0, total: 0, entries: [] };

/** The size range of a purchase's whole value (purchase.ts VALUE_RANGES, [min, max)), its index as text: one for all the winners of a contract. */
const sizeRangeSql = (sql: DbSql, row: Fragment): Fragment =>
  sql`width_bucket(coalesce(${row}.contract_value_full, ${row}.closing_value), ${sql.array(VALUE_RANGES.flatMap((r) => r.purchaseValueMin ?? []))}::numeric[])::text`;

/** An ExtraKey on the rows (`d`): the bar or group as the live grouping writes it; with a part, `key|part`. */
export function extraKeySql(sql: DbSql, key: ExtraKey): Fragment {
  if (key.by === "sql") return key.key;
  if (key.by === "procedure") return sql`d.procedure_type`;
  if (key.by === "size") return sizeRangeSql(sql, sql`d`);
  const main: Fragment = key.by === "total" ? sql`null::text` : key.by === "year" ? sql`substr(d.finalization_date, 1, 4)`
    : key.by === "month" ? sql`substr(d.finalization_date, 1, 7)` : key.by === "county" ? sql`nullif(d.county, '')` : sql`substr(d.cpv_code, 1, 2)`;
  if (!key.part) return main;
  return sql`${main} || '|' || coalesce(${key.part === "channel" ? sql`d.src` : sql`substr(d.cpv_code, 1, 2)`}, '')`;
}

/**
 * The rows beyond one per contract by month, buyer county and CPV division, for the whole archive: a contract has
 * one of each, so any sum over these groups is the figure of a selection made only of a channel, a period, a buyer
 * county and a kind of purchase (the grain of agg_months), which is what the national answers and their windows ask.
 * Read once per build of the contracts' mart and process (about 0.1 s; the national total, each year's bar and each
 * county of the map then cost nothing), where a pass over the mart for each of them cost that every time.
 */
interface CalendarRow {
  y: string | null; m: string | null; county: string | null; cpv2: string | null; x: number;
  /** For the windows that count by them: the procedure as declared and the size range (a contract has one of each too). */
  pt?: string | null; sz?: string | null;
}
const calendars = new Map<string, { rows: Promise<CalendarRow[]>; at: number }>();
const CALENDAR_TTL_MS = 30 * 60_000;
export async function jointCalendar(sql: DbSql): Promise<CalendarRow[]> {
  // The build's stamp is the mart's file: a build swaps a new table in. A transaction that has written (a test's
  // fixture, loaded and rolled back in one) reads rows no other session sees, under the same file: never kept.
  const [stamp] = (await sql`
    select current_database() || ':' || pg_relation_filenode(to_regclass('marts.contract_transactions'))::text k, pg_current_xact_id_if_assigned() is not null writing
  `) as unknown as { k: string | null; writing: boolean }[];
  const key = stamp?.k ?? "";
  const kept = !stamp?.writing && key !== "";
  const hit = kept ? calendars.get(key) : undefined;
  if (hit && Date.now() - hit.at < CALENDAR_TTL_MS) return await hit.rows;
  const rows = (async () => ((await sql`
    select substr(c.finalization_date, 1, 4) y, substr(c.finalization_date, 6, 2) m, nullif(c.county, '') county, substr(c.cpv_code, 1, 2) cpv2,
           c.procedure_type pt, ${sizeRangeSql(sql, sql`c`)} sz, (count(*) - count(distinct c.contract_id))::int x
    from marts.contract_transactions c where c.n_winners > 1 and c.closing_value > 0
    group by 1, 2, 3, 4, 5, 6 having count(*) > count(distinct c.contract_id)
  `) as unknown as CalendarRow[]).map((r) => ({ ...r, x: Number(r.x) })))();
  if (!kept) return await rows;
  calendars.clear();
  calendars.set(key, { rows, at: Date.now() });
  try { return await rows; } catch (e) { calendars.delete(key); throw e; }
}
/** Tests: read the calendar again. */
export function forgetJointCalendar(): void { calendars.clear(); }

/** The conditions jointCalendar answers: the keys of agg_months (series-rollups.ts MONTHS_KEYS), and nothing else. */
const CALENDAR_KEYS = new Set(["sql", "plafond", "county", "purchaseKind", "yearFrom", "yearTo", "monthFrom", "monthTo", "seriesMonths", "seatColumn", "buyerIds"]);
const holdsCondition = (value: unknown) => value !== null && value !== undefined && value !== false && !(Array.isArray(value) && value.length === 0);
export interface CalendarCtx {
  county: string | null; purchaseKind: PurchaseKind | null; yearFrom: number | null; yearTo: number | null; monthFrom: number | null; monthTo: number | null;
  seriesMonths: readonly [number, number] | null;
}
/**
 * The selection as a test of a calendar row, or null when it holds any other condition (then the rows are read live,
 * with the selection's own conditions). Fails closed, as the rollups' planners: a key not named here refuses.
 */
export function calendarSelection(ctx: CalendarCtx & Record<string, unknown>): ((row: CalendarRow) => boolean) | null {
  for (const [key, value] of Object.entries(ctx)) if (!CALENDAR_KEYS.has(key) && holdsCondition(value)) return null;
  const month = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;
  const from = ctx.yearFrom === null ? null : ctx.monthFrom !== null ? month(ctx.yearFrom, ctx.monthFrom) : String(ctx.yearFrom);
  const to = ctx.yearTo === null ? null : ctx.monthTo !== null ? month(ctx.yearTo, ctx.monthTo) : String(ctx.yearTo);
  const window = ctx.seriesMonths ? [String(ctx.seriesMonths[0]).padStart(2, "0"), String(ctx.seriesMonths[1]).padStart(2, "0")] as const : null;
  return (row) => {
    if (ctx.county && row.county !== ctx.county) return false;
    if (ctx.purchaseKind && (row.cpv2 === null || divisionKind(row.cpv2) !== ctx.purchaseKind)) return false;
    // The period as rowPredicates reads it: whole years, or from and to a month; a row without a date is in neither.
    if (from !== null && !(row.y !== null && (from.length === 4 ? row.y >= from : `${row.y}-${row.m}` >= from))) return false;
    if (to !== null && !(row.y !== null && (to.length === 4 ? row.y <= to : `${row.y}-${row.m}` <= to))) return false;
    if (window && !(row.m !== null && row.m >= window[0] && row.m <= window[1])) return false;
    return true;
  };
}

/** The calendar's rows of a selection, added up by `key` (never the `sql` key, which is read live). */
export function calendarExtras(rows: readonly CalendarRow[], keep: (row: CalendarRow) => boolean, key: Exclude<ExtraKey, { by: "sql" }>): Extras {
  const by = new Map<string | null, number>();
  let total = 0;
  for (const row of rows) {
    if (!keep(row)) continue;
    const main = key.by === "total" ? null : key.by === "year" ? row.y : key.by === "month" ? (row.y === null ? null : `${row.y}-${row.m}`)
      : key.by === "county" ? row.county : key.by === "procedure" ? row.pt ?? null : key.by === "size" ? row.sz ?? null : row.cpv2;
    // As the live key: a bar without a date has no key, whatever its part.
    const k = !key.part ? main : main === null ? null : `${main}|${key.part === "channel" ? "contracts" : row.cpv2 ?? ""}`;
    by.set(k, (by.get(k) ?? 0) + row.x);
    total += row.x;
  }
  return { of: (k) => by.get(k === undefined || k === null ? null : String(k)) ?? 0, total, entries: [...by.entries()] };
}

/**
 * A list's condition that keeps one row of each contract (`d`: a row of `rows`, the list's relation, whose ref_id is
 * the contract's id and whose n_winners is null on a direct acquisition): the selected winner with the smallest id.
 * `where` is the list's whole condition, read again on the contract's other rows, so a contract of which only some
 * winners are selected (by their seat, their size, a search of a name) is kept once, on a row that is selected.
 */
export function onePerContract(sql: DbSql, rows: Fragment, where: Fragment): Fragment {
  return sql`(d.n_winners is null or d.n_winners = 1 or (d.ref_id, d.supplier_id) in (${firstWinners(sql, rows, where)}))`;
}
/**
 * The first selected winner of every contract with several winners among `rows` under `where` (ref_id, sid): read
 * once, over those contracts' rows alone. The rows are named `d` here too, which is how the list's condition reads
 * them; nothing of the outer row is read, so the statement computes it once and looks each row up in it. (A test per
 * row that read the conditions again on the contract's other rows ran the firms' seat or size once per row: a list of
 * firms by their seat, by value, 4 s instead of 0.5.)
 */
export function firstWinners(sql: DbSql, rows: Fragment, where: Fragment): Fragment {
  return sql`select d.ref_id, min(d.supplier_id) sid from ${rows} d where d.n_winners > 1 and ${where} group by d.ref_id`;
}
/** onePerContract against first winners a statement has named once (`with <name> as materialized (firstWinners …)`), where it reads them in several places. */
export function onePerContractOf(sql: DbSql, name: string): Fragment {
  return sql`(d.n_winners is null or d.n_winners = 1 or (d.ref_id, d.supplier_id) in (select ref_id, sid from ${sql(name)}))`;
}

/**
 * The other winners of a list row's contract (`d`), as a JSON list of {id, name} in the order of their names; null on
 * a direct acquisition and on a contract with one winner. `table`: the allocations the row comes from (the contracts
 * counted, or the ones held out of the totals).
 */
export function otherWinnersSql(sql: DbSql, table: "contract_transactions" | "contract_transactions_held" = "contract_transactions"): Fragment {
  const from: Fragment = table === "contract_transactions" ? sql`marts.contract_transactions` : sql`marts.contract_transactions_held`;
  return sql`case when d.src = 'contracts' and d.n_winners > 1 then (
    select jsonb_agg(jsonb_build_object('id', o.supplier_id::text, 'name', o.supplier_name) order by o.supplier_name, o.supplier_id)
    from ${from} o where o.contract_id = d.ref_id and o.supplier_id <> d.supplier_id) end`;
}

/** A list row's other winners as the page reads them. */
export interface OtherWinner { id: string | null; name: string }
export function otherWinners(value: unknown): OtherWinner[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): OtherWinner[] => {
    const row = item as { id?: unknown; name?: unknown } | null;
    return row && typeof row.name === "string" && row.name.trim() ? [{ id: typeof row.id === "string" ? row.id : null, name: row.name }] : [];
  });
}
