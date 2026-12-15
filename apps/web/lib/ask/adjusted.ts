import { AsyncLocalStorage } from "node:async_hooks";
import type { DbSql } from "@seap/db";
import { priceBaseCurrent, priceFactorSql } from "../price-index";

/*
 * The adjusted reading of an answer (owner, 10 December 2026; lib/price-index.ts, lib/sum-mode.ts): the same question
 * run once more with every sum at the base year's prices. One mechanism for every block: inside `withAdjusted`, each
 * relation the engine sums (the transaction marts, the rollups that keep the year) is read through a twin relation
 * with the same columns, whose value columns are multiplied by the factor of the row's own year. Every aggregate,
 * ranking and share the engine already computes then follows, with no second set of queries to keep in step.
 *
 * What does not follow, by rule: which records are counted. A threshold on a record's value (the plausibility bound,
 * a size typed by the reader, „valoare ≥ X”) reads the value as the source states it (`recordValue`, the twin's
 * `closing_value_src`), so the adjusted answer counts exactly the records of the nominal one; the route checks it.
 * The marts that do not keep the year (agg_national, agg_top_entities, agg_map_county) are rebuilt on the fly from
 * the ones that do. Lists of records (the sources, the exports) never run adjusted.
 */
type Fragment = ReturnType<DbSql>;

interface Store { columns: ReadonlyMap<string, readonly string[]>; storedCurrent: boolean }
// One store per process, whatever copy of this module a caller holds (the dev server reloads modules one by one: two
// copies with a store each would have the conditions read one reading and the relations the other).
const held = globalThis as unknown as { __seapAdjustedRun?: AsyncLocalStorage<Store> };
const store = (held.__seapAdjustedRun ??= new AsyncLocalStorage<Store>());

/** Inside an adjusted run. */
export const adjusting = (): boolean => store.getStore() !== undefined;
/** A suffix for the key of anything kept between requests, so the two readings never share an entry. */
export const readingKey = (): string => (adjusting() ? "|lei-ajustati" : "");

/**
 * The value columns of the rollups that hold contracts with several winners apart (packages/db/src/joint-contracts.ts):
 * the sum of shares, the part of it that is such shares and those contracts' whole value. The twin adjusts the columns
 * a table has, so a rollup of a build before them is read as it was.
 */
const JOINT_VALUES = ["v", "vj_part", "vj_full"] as const;
/** The relations whose sums are adjusted row by row: their year, as text, and their value columns. */
const BY_YEAR = {
  da_transactions: { tx: true, values: ["closing_value"] },
  contract_transactions: { tx: true, values: ["closing_value"] },
  agg_years: { tx: false, values: ["v_plaf", "v_all"] },
  agg_entity_year: { tx: false, values: JOINT_VALUES },
  agg_entity_month: { tx: false, values: JOINT_VALUES },
  agg_entity_kind_year: { tx: false, values: JOINT_VALUES },
  agg_entity_kind_month: { tx: false, values: JOINT_VALUES },
  agg_county_month: { tx: false, values: ["v"] },
  agg_pair_year: { tx: false, values: JOINT_VALUES },
  agg_pair_kind_year: { tx: false, values: JOINT_VALUES },
  agg_cpv_year: { tx: false, values: ["v"] },
  agg_national_mix: { tx: false, values: ["v"] },
  agg_mix_employees: { tx: false, values: ["v"] },
  agg_months: { tx: false, values: ["v", "mx"] },
  agg_map_year: { tx: false, values: ["v", "mx"] },
} as const satisfies Record<string, { tx: boolean; values: readonly string[] }>;
/** The marts without a year, rebuilt in an adjusted run from one that keeps it; entity_profile keeps its columns, with each entity's total adjusted. */
const REBUILT = ["agg_national", "agg_top_entities", "agg_map_county", "entity_profile"] as const;
/**
 * The risk profiles (entity_flags) keep no year either, and cannot be rebuilt here: processing stores their sums at the
 * base year's prices beside them (`total_ron_real`, `log_total_ron_real`), with the base year they were computed for
 * (`price_base_year`). Their twin takes those columns, only while every profile's base year is the code's own
 * (priceBaseCurrent); otherwise the adjusted run fails and the answer says „neajustat”. The score, the patterns and
 * their counts are the same columns in both readings.
 */
const STORED = { entity_flags: { total_ron: "total_ron_real", log_total_ron: "log_total_ron_real" } } as const;

export type AdjustedMart = keyof typeof BY_YEAR | (typeof REBUILT)[number] | keyof typeof STORED;

/** Each mart as the engine always named it: outside an adjusted run the statements are, to the letter, the ones they were. */
const PLAIN: Record<AdjustedMart, (sql: DbSql) => Fragment> = {
  da_transactions: (sql) => sql`marts.da_transactions`,
  contract_transactions: (sql) => sql`marts.contract_transactions`,
  agg_years: (sql) => sql`marts.agg_years`,
  agg_entity_year: (sql) => sql`marts.agg_entity_year`,
  agg_entity_month: (sql) => sql`marts.agg_entity_month`,
  agg_entity_kind_year: (sql) => sql`marts.agg_entity_kind_year`,
  agg_entity_kind_month: (sql) => sql`marts.agg_entity_kind_month`,
  agg_county_month: (sql) => sql`marts.agg_county_month`,
  agg_pair_year: (sql) => sql`marts.agg_pair_year`,
  agg_pair_kind_year: (sql) => sql`marts.agg_pair_kind_year`,
  agg_cpv_year: (sql) => sql`marts.agg_cpv_year`,
  agg_national_mix: (sql) => sql`marts.agg_national_mix`,
  agg_mix_employees: (sql) => sql`marts.agg_mix_employees`,
  agg_months: (sql) => sql`marts.agg_months`,
  agg_map_year: (sql) => sql`marts.agg_map_year`,
  agg_national: (sql) => sql`marts.agg_national`,
  agg_top_entities: (sql) => sql`marts.agg_top_entities`,
  agg_map_county: (sql) => sql`marts.agg_map_county`,
  entity_profile: (sql) => sql`marts.entity_profile`,
  entity_flags: (sql) => sql`marts.entity_flags`,
};

let probed: { columns: Map<string, string[]>; storedCurrent: boolean; at: number } | null = null;
async function martColumnNames(sql: DbSql): Promise<{ columns: Map<string, string[]>; storedCurrent: boolean }> {
  if (probed && Date.now() - probed.at < 600_000) return probed;
  // No parameter: this can be the first statement of a pool, before the driver knows the array types.
  const rows = (await sql`
    select table_name t, column_name c from information_schema.columns where table_schema = 'marts' order by table_name, ordinal_position
  `) as unknown as { t: string; c: string }[];
  const read = new Set<string>([...Object.keys(BY_YEAR), "entity_profile", ...Object.keys(STORED)]);
  const columns = new Map<string, string[]>();
  for (const row of rows) if (read.has(row.t)) columns.set(row.t, [...(columns.get(row.t) ?? []), row.c]);
  // The profiles' stored sums are trusted only when every one of them was computed for the code's base year.
  const flags = columns.get("entity_flags") ?? [];
  let storedCurrent = false;
  if (["price_base_year", ...Object.values(STORED.entity_flags)].every((c) => flags.includes(c))) {
    const [row] = (await sql`
      select min(price_base_year) lo, max(price_base_year) hi, count(*) filter (where price_base_year is null)::int nulls from marts.entity_flags
    `) as unknown as { lo: number | null; hi: number | null; nulls: number }[];
    storedCurrent = Boolean(row) && Number(row!.nulls) === 0 && priceBaseCurrent(row!.lo) && priceBaseCurrent(row!.hi);
  }
  probed = { columns, storedCurrent, at: Date.now() };
  return probed;
}
/** Tests only: forget the probe. */
export function forgetAdjustedColumns(): void { probed = null; }

/** Runs `run` as an adjusted run. Probed with the pool, before any transaction. */
export async function withAdjusted<T>(sql: DbSql, run: () => Promise<T>): Promise<T> {
  const { columns, storedCurrent } = await martColumnNames(sql);
  return await store.run({ columns, storedCurrent }, run);
}

const list = (sql: DbSql, parts: readonly Fragment[]): Fragment => parts.reduce((all, one) => sql`${all}, ${one}`);

function twin(sql: DbSql, name: AdjustedMart, { columns, storedCurrent }: Store): Fragment {
  if (name === "agg_national") {
    const v: Fragment = sql`sum(v * ${priceFactorSql(sql, sql`y`)})`;
    return sql`(select src, ${v} v_plaf, sum(n) n_plaf, ${v} v_all, sum(n) n_all from marts.agg_national_mix group by src)`;
  }
  // Whether the entities' years hold the columns of contracts with several winners (a build since 15 December 2026).
  const joint = (columns.get("agg_entity_year") ?? []).includes("vj_full");
  if (name === "agg_top_entities") {
    const factor: Fragment = priceFactorSql(sql, sql`y`);
    const v: Fragment = sql`sum(v * ${factor})`;
    // The same columns as the stored ranking, so a firm's own total (v - vj_part + vj_full) is adjusted part by part.
    const jointColumns: Fragment = joint ? sql`, sum(vj_part * ${factor}) vj_part_plaf, sum(vj_full * ${factor}) vj_full_plaf, sum(nj) nj_plaf, sum(nc) nc_plaf,
      sum(vj_part * ${factor}) vj_part_all, sum(vj_full * ${factor}) vj_full_all, sum(nj) nj_all, sum(nc) nc_all` : sql``;
    return sql`(select role, eid, max(nm) nm, max(county) county, ${v} v_plaf, sum(n) n_plaf, ${v} v_all, sum(n) n_all${jointColumns} from marts.agg_entity_year group by role, eid)`;
  }
  if (name === "agg_map_county") {
    const v: Fragment = sql`sum(v * ${priceFactorSql(sql, sql`y`)})`;
    return sql`(select county, ${v} v_plaf, sum(n) n_plaf, ${v} v_all, sum(n) n_all from marts.agg_map_year where county is not null group by county)`;
  }
  const own = columns.get(name);
  if (!own?.length) throw new Error(`adjusted run: marts.${name} is not there`);
  if (name === "entity_flags") {
    if (!storedCurrent) throw new Error("adjusted run: the profiles' sums are not at this base year's prices");
    const stored: Record<string, string> = STORED.entity_flags;
    const cols = own.flatMap((c): Fragment[] => !(c in stored) ? [sql`t.${sql(c)}`]
      : c === "total_ron" ? [sql`t.${sql(stored[c]!)} as ${sql(c)}`, sql`t.${sql(c)} as ${sql(`${c}_src`)}`] : [sql`t.${sql(stored[c]!)} as ${sql(c)}`]);
    return sql`(select ${list(sql, cols)} from ${PLAIN[name](sql)} t)`;
  }
  if (name === "entity_profile") {
    // Each entity's total over its years (agg_entity_year adds up to the profile's total_ron_split to the leu).
    // So are the two parts of a firm's contracts with several winners, where both the profile and the years hold them.
    const factor: Fragment = priceFactorSql(sql, sql`y`);
    const cols = own.map((c): Fragment => c === "total_ron_split" ? sql`coalesce(x.v, 0) as total_ron_split`
      : joint && c === "joint_ron_part" ? sql`coalesce(x.vj_part, 0) as joint_ron_part`
      : joint && c === "joint_ron_full" ? sql`coalesce(x.vj_full, 0) as joint_ron_full` : sql`t.${sql(c)}`);
    return sql`(select ${list(sql, cols)} from marts.entity_profile t left join (
      select role, eid, sum(v * ${factor}) v${joint ? sql`, sum(vj_part * ${factor}) vj_part, sum(vj_full * ${factor}) vj_full` : sql``} from marts.agg_entity_year group by role, eid
    ) x on x.eid = t.entity_id and x.role = t.role)`;
  }
  const spec = BY_YEAR[name as keyof typeof BY_YEAR];
  const factor: Fragment = priceFactorSql(sql, spec.tx ? sql`left(t.finalization_date, 4)` : sql`t.y`);
  const values: readonly string[] = spec.values;
  const cols = own.flatMap((c): Fragment[] => values.includes(c)
    ? [sql`t.${sql(c)} * ${factor} as ${sql(c)}`, sql`t.${sql(c)} as ${sql(`${c}_src`)}`]
    : [sql`t.${sql(c)}`]);
  // A record's whole value at the base year's prices (wholeValue): contract_value_full itself stays as the source
  // states it, because the conditions on a purchase's size read it.
  if (spec.tx) cols.push(name === "contract_transactions"
    ? sql`coalesce(t.contract_value_full, t.closing_value) * ${factor} as whole_value` : sql`t.closing_value * ${factor} as whole_value`);
  return sql`(select ${list(sql, cols)} from ${PLAIN[name](sql)} t)`;
}

/**
 * A mart as the engine reads it: `marts.<name>`, or its twin in an adjusted run. The caller gives it an alias
 * (`from ${mart(sql, "agg_months")} p`); `martAs` is for the places that read it under its own name.
 */
export function mart(sql: DbSql, name: AdjustedMart): Fragment {
  const run = store.getStore();
  return run ? twin(sql, name, run) : PLAIN[name](sql);
}
export function martAs(sql: DbSql, name: AdjustedMart): Fragment {
  const run = store.getStore();
  return run ? sql`${twin(sql, name, run)} ${sql(name)}` : PLAIN[name](sql);
}

/**
 * A transaction mart for what decides WHICH entities or records are counted (the ranked winners, a minimum of
 * records): as the source states it in both readings, with the column the shared conditions read in an adjusted run.
 */
export function sourceMart(sql: DbSql, name: "da_transactions" | "contract_transactions"): Fragment {
  if (!adjusting()) return PLAIN[name](sql);
  const whole: Fragment = name === "contract_transactions" ? sql`coalesce(t.contract_value_full, t.closing_value)` : sql`t.closing_value`;
  return sql`(select t.*, t.closing_value as closing_value_src, ${whole} as whole_value from ${PLAIN[name](sql)} t)`;
}
export function sourceMartAs(sql: DbSql, name: "da_transactions" | "contract_transactions"): Fragment {
  return adjusting() ? sql`${sourceMart(sql, name)} ${sql(name)}` : PLAIN[name](sql);
}

/**
 * A record's value as the source states it, for a condition on it (alias `d` of a transaction mart or of the union):
 * `d.closing_value`, or the twin's untouched copy in an adjusted run.
 */
export function recordValue(sql: DbSql): Fragment {
  return adjusting() ? sql`d.closing_value_src` : sql`d.closing_value`;
}
/**
 * For a select list that names its columns over `mart(sql, …)` (the unions of the two channels): the source's value
 * beside the adjusted one, so the conditions above can read it. Nothing outside an adjusted run.
 */
export function sourceValueColumn(sql: DbSql): Fragment {
  return adjusting() ? sql`, closing_value_src, whole_value` : sql``;
}

/**
 * A record's whole value for a SUM (alias `d`): a contract's value, whoever else won it (owner, 15 December 2026: a
 * firm's own total adds the whole value of the contracts it won with other winners), a direct acquisition's own.
 * `full`: the rows carry contract_value_full (a mart of contracts, or a union asked for it); without it the rows are
 * direct acquisitions. In an adjusted run the twins and the unions carry it at the base year's prices (whole_value).
 * A condition on a record's size reads the source's value instead (purchaseValueConds).
 */
export function wholeValue(sql: DbSql, full: boolean): Fragment {
  if (adjusting()) return sql`d.whole_value`;
  return full ? sql`coalesce(d.contract_value_full, d.closing_value)` : sql`d.closing_value`;
}
