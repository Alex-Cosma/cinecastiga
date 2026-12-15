import type { DbSql } from "@seap/db";
import { PRICE_BASE_YEAR, PRICE_FACTORS, PRICE_FACTOR_SQL_SCALE, priceFactorSql } from "@seap/domain";
import { COVERAGE_REAL_SUMS } from "../normalize/coverage.js";
import { realRoundSql } from "../normalize/price-real.js";
import type { SnapshotCheck } from "./validate.js";

/**
 * The publication checks of the sums stored at the base year's prices (the `*_real` twins of price-real.ts; owner,
 * 10 December 2026). SELECT only; the caller holds the validation's read-only snapshot.
 *
 * A twin is checked against another path than the one that built it: the builders multiply every record by the factor
 * of its year, while the check takes the year-grain rollup of the transactions stage (agg_pair_year: the same
 * records, already summed by pair and year) and multiplies each year's sum. numeric arithmetic is exact, so the two
 * agree to the ban or one of them is wrong. Only stored twins are judged: a mart's population has its own checks.
 *
 * - supplier_dependency (rebuilt by every run): every row, exactly. v_here_real, da_here_real, v_total_real and
 *   v_da_real equal the rounded sums by year; v_all_real is its two parts; c_frame_real + c_plain_real, two rounded
 *   parts of one sum the rollup cannot split (it has no framework mark), agree with it within 0.01 leu (where
 *   c_frame + c_plain is not the rollup's window sum, which no twin can cause, only the factor bounds are asked).
 *   The firm's portfolio in contracts with several winners (v_total_joint_part, v_total_joint_full; owner,
 *   15 December 2026) and its two twins are checked in the same pass, exactly, against the rollup's vj_part and vj_full.
 * - entity_flags (rebuilt by full runs only): exactly, when this run rebuilt it. A daily run keeps the profiles of
 *   the last full run while the acquisitions move on, so there the check is what still holds: one base year on every
 *   row and each twin between its sum times the smallest and the largest factor. A base year other than the code's
 *   (the index gained a year since the last full run, or the twins were never built) passes and is reported: the
 *   site says „neajustat” there until the next full run.
 * - data_coverage (rebuilt by every run): the inventory's sums are few and each takes a pass over the contracts, so
 *   they are not computed twice. Checked: the base year, a twin beside every sum, each twin within the factor bounds.
 */
export interface PriceTwinOptions {
  /** This run rebuilt entity_flags (a full, coordinated refresh): its twins must match this run's acquisitions. */
  flagMartsRebuilt: boolean;
}

const SQL_FACTORS = PRICE_FACTORS.map(([, factor]) => Number(factor.toFixed(PRICE_FACTOR_SQL_SCALE)));
/** The smallest and the largest factor a query applies (1 included: the base year, the year in progress, no date). */
export const PRICE_FACTOR_BOUNDS = { min: Math.min(1, ...SQL_FACTORS), max: Math.max(1, ...SQL_FACTORS) } as const;
/** Half a ban of rounding on each side, as a whole ban. */
const ROUNDING = 0.01;

/** Whether `real` can be `nominal` at the base year's prices: between the smallest and the largest factor, to the ban. */
export function withinFactorBounds(nominal: number, real: number): boolean {
  if (!Number.isFinite(nominal) || !Number.isFinite(real)) return false;
  // Sums of the inventory reach 10^12 lei: leave the last digits of a double out of the comparison.
  const slack = ROUNDING + Math.abs(nominal) * 1e-12;
  const low = Math.min(nominal * PRICE_FACTOR_BOUNDS.min, nominal * PRICE_FACTOR_BOUNDS.max);
  const high = Math.max(nominal * PRICE_FACTOR_BOUNDS.min, nominal * PRICE_FACTOR_BOUNDS.max);
  return real >= low - slack && real <= high + slack;
}

/** What is wrong with the twins of one inventory observation; empty when nothing is. Pure. */
export function coverageTwinProblems(dataset: keyof typeof COVERAGE_REAL_SUMS, observation: unknown, baseYear: number = PRICE_BASE_YEAR): string[] {
  if (!observation || typeof observation !== "object" || Array.isArray(observation)) return [`${dataset}: no observation`];
  const o = observation as Record<string, unknown>;
  const problems: string[] = [];
  if (String(o["price_base_year"] ?? "") !== String(baseYear)) problems.push(`${dataset}: price_base_year is ${JSON.stringify(o["price_base_year"] ?? null)}, expected "${baseYear}"`);
  for (const key of COVERAGE_REAL_SUMS[dataset]) {
    const nominal = o[key], real = o[`${key}_real`];
    if (nominal === undefined && real === undefined) continue;
    if (typeof nominal !== "string" || !/^-?\d+(\.\d+)?$/.test(nominal)) { problems.push(`${dataset}: ${key}_real has no sum beside it`); continue; }
    if (typeof real !== "string" || !/^-?\d+(\.\d{1,2})?$/.test(real)) { problems.push(`${dataset}: ${key}_real is ${JSON.stringify(real ?? null)}, not a sum of at most 2 decimals`); continue; }
    if (!withinFactorBounds(Number(nominal), Number(real))) problems.push(`${dataset}: ${key}_real ${real} is not ${key} ${nominal} at any year's factor`);
  }
  return problems;
}

async function tablesPresent(q: DbSql): Promise<Record<"dependency" | "pairs" | "rollup" | "flags" | "coverage", boolean>> {
  // Probed first: a missing table must fail its check, not abort the validation's transaction.
  const [row] = await q`select
    (select count(*) = 2 from pg_attribute where attrelid = to_regclass('marts.supplier_dependency') and attname in ('price_base_year', 'v_total_joint_full_real') and not attisdropped) dependency,
    exists (select 1 from pg_attribute where attrelid = to_regclass('marts.agg_pair_year') and attname = 'vj_full' and not attisdropped) pairs,
    to_regclass('marts.agg_pair_year') is not null rollup,
    exists (select 1 from pg_attribute where attrelid = to_regclass('marts.entity_flags') and attname = 'price_base_year' and not attisdropped) flags,
    to_regclass('marts.data_coverage') is not null coverage`;
  return row as unknown as Record<"dependency" | "pairs" | "rollup" | "flags" | "coverage", boolean>;
}

async function checkSupplierDependency(q: DbSql): Promise<SnapshotCheck> {
  const scope = "every supplier_dependency row against the pair rollup by year (agg_pair_year); exact, the window's two parts within 0.01 leu; the firm's contracts with several winners (share and whole value) and their twins, exact";
  const real = q`v * ${priceFactorSql(q, q`y`)}`;
  const round = (sum: ReturnType<DbSql>) => realRoundSql(q, sum);
  // One pass over the rollup: the unrounded sums of every pair (a firm's contracts without a known authority
  // included, for its portfolio), from which the pair's and the firm's rounded sums both follow exactly.
  const compared = q`
    with build as (select min(win_from) win_from, max(win_to) win_to from marts.supplier_dependency),
    pair as (
      select authority_id a, supplier_id s,
        coalesce(sum(${real}) filter (where src = 'contracts'), 0) contracts_real,
        coalesce(sum(${real}) filter (where src = 'da'), 0) direct_real,
        coalesce(sum(v) filter (where src = 'contracts' and y::int between b.win_from and b.win_to), 0) window_sum,
        coalesce(sum(${real}) filter (where src = 'contracts' and y::int between b.win_from and b.win_to), 0) window_real,
        coalesce(sum(vj_part), 0) joint_part, coalesce(sum(vj_full), 0) joint_full,
        coalesce(sum(vj_part * ${priceFactorSql(q, q`y`)}), 0) joint_part_real, coalesce(sum(vj_full * ${priceFactorSql(q, q`y`)}), 0) joint_full_real
      from marts.agg_pair_year cross join build b
      where supplier_id is not null group by 1, 2
    ), firm as (
      -- The firm's whole recorded portfolio: its contracts with any authority, its direct acquisitions with a known one.
      select s, ${round(q`sum(contracts_real) + coalesce(sum(direct_real) filter (where a is not null), 0)`)} v_total_real,
        ${round(q`coalesce(sum(direct_real) filter (where a is not null), 0)`)} v_da_real,
        sum(joint_part) joint_part, sum(joint_full) joint_full,
        ${round(q`sum(joint_part_real)`)} joint_part_real, ${round(q`sum(joint_full_real)`)} joint_full_real
      from pair group by 1
    )
    select d.authority_id, d.supplier_id, d.v_all_real stored_v_all_real, ${round(q`p.contracts_real`)} + ${round(q`p.direct_real`)} expected_v_all_real,
      d.v_total_real stored_v_total_real, f.v_total_real expected_v_total_real,
      coalesce(d.price_base_year = ${PRICE_BASE_YEAR}
        and d.v_here_real = ${round(q`p.contracts_real`)} and d.da_here_real = ${round(q`p.direct_real`)}
        and d.v_all_real = d.v_here_real + d.da_here_real
        and d.v_total_real = f.v_total_real and d.v_da_real = f.v_da_real
        and d.v_total_joint_part = f.joint_part and d.v_total_joint_full = f.joint_full
        and d.v_total_joint_part_real = f.joint_part_real and d.v_total_joint_full_real = f.joint_full_real
        and d.v_total_joint_full >= d.v_total_joint_part and d.v_total_joint_part <= d.v_total
        -- The two parts of the window are judged against the rollup where their sums add up to the rollup window;
        -- a pair where they do not (the parts, not the twins, are then in question) keeps the factor bounds.
        and case when d.c_frame + d.c_plain = p.window_sum
          then abs(d.c_frame_real + d.c_plain_real - p.window_real) <= ${ROUNDING}::numeric
          else d.c_frame_real + d.c_plain_real between (d.c_frame + d.c_plain) * ${String(PRICE_FACTOR_BOUNDS.min)}::numeric - ${ROUNDING}::numeric
            and (d.c_frame + d.c_plain) * ${String(PRICE_FACTOR_BOUNDS.max)}::numeric + ${ROUNDING}::numeric end, false) matches,
      d.c_frame + d.c_plain is distinct from p.window_sum window_apart
    from marts.supplier_dependency d
    left join pair p on p.a = d.authority_id and p.s = d.supplier_id
    left join firm f on f.s = d.supplier_id`;
  const [counts] = await q`select count(*)::text checked, count(*) filter (where not matches)::text mismatches,
    ${String(PRICE_BASE_YEAR)}::text base_year, count(*) filter (where window_apart)::text window_by_bounds_only
    from (${compared}) compared`;
  // Read again only for a failed check: ten rows to start from.
  const examples = counts?.["mismatches"] === "0" ? [] : await q`
    select authority_id::text authority_id, supplier_id::text supplier_id, stored_v_all_real::text stored_v_all_real,
      expected_v_all_real::text expected_v_all_real, stored_v_total_real::text stored_v_total_real, expected_v_total_real::text expected_v_total_real
    from (${compared}) compared where not matches order by 1, 2 limit 10`;
  return { check: "price_twins_supplier_dependency", passed: counts?.["mismatches"] === "0", scope, details: { ...counts, examples: [...examples] } };
}

async function checkEntityFlags(q: DbSql, rebuilt: boolean, rollup: boolean): Promise<SnapshotCheck> {
  const [state] = await q`select count(*)::text profiles, count(distinct price_base_year)::text base_years,
    count(*) filter (where price_base_year is null)::text without_base, min(price_base_year)::text base_year,
    count(*) filter (where (total_ron_real is null) <> (price_base_year is null))::text twin_without_base
    from marts.entity_flags`;
  const uniform = state?.["twin_without_base"] === "0" && (state?.["base_years"] === "0" || (state?.["base_years"] === "1" && state?.["without_base"] === "0"));
  const current = uniform && state?.["base_year"] === String(PRICE_BASE_YEAR);
  if (!rebuilt) {
    const scope = "retained risk profiles (not rebuilt by this run): one base year on every row and, when it is the code's, each twin within the factor bounds of its sum";
    if (!uniform) return { check: "price_twins_entity_flags", passed: false, scope, details: state };
    // Another base year, or twins never built: nothing to trust and nothing to compare; the site says „neajustat”.
    if (!current) return { check: "price_twins_entity_flags", passed: true, scope, details: { ...state, expected_base_year: String(PRICE_BASE_YEAR), trusted: false } };
    const [bounds] = await q`select count(*) filter (where not coalesce(
        total_ron_real >= least(total_ron * ${String(PRICE_FACTOR_BOUNDS.min)}::numeric, total_ron * ${String(PRICE_FACTOR_BOUNDS.max)}::numeric) - ${ROUNDING}::numeric
        and total_ron_real <= greatest(total_ron * ${String(PRICE_FACTOR_BOUNDS.min)}::numeric, total_ron * ${String(PRICE_FACTOR_BOUNDS.max)}::numeric) + ${ROUNDING}::numeric, false))::text out_of_bounds
      from marts.entity_flags`;
    return { check: "price_twins_entity_flags", passed: bounds?.["out_of_bounds"] === "0", scope, details: { ...state, ...bounds, trusted: true } };
  }
  const scope = "every risk profile rebuilt by this run against the pair rollup by year (agg_pair_year, direct acquisitions); exact";
  if (!current || !rollup) return { check: "price_twins_entity_flags", passed: false, scope, details: { ...state, expected_base_year: String(PRICE_BASE_YEAR), rollup } };
  // The profile's population (flags/marts.ts profileTotalsSql) in the rollup's terms: the rollup already holds only
  // accepted acquisitions of 0 < value <= 2 mil. lei, and no supplier id where the supplier is the authority itself;
  // a profile needs a known authority on either side.
  const real = realRoundSql(q, q`sum(v * ${priceFactorSql(q, q`y`)})`);
  const [details] = await q`
    with expected as (
      select 'authority'::text role, authority_id eid, ${real} total_real
      from marts.agg_pair_year where src = 'da' and authority_id is not null group by 2
      union all
      select 'supplier', supplier_id, ${real}
      from marts.agg_pair_year where src = 'da' and authority_id is not null and supplier_id is not null group by 2
    ), compared as (
      select f.entity_id::text entity_id, f.role, f.total_ron_real::text stored, e.total_real::text expected,
        coalesce(f.total_ron_real = e.total_real, false) matches
      from marts.entity_flags f left join expected e on e.eid = f.entity_id and e.role = f.role
    ) select count(*)::text checked, count(*) filter (where not matches)::text mismatches, ${String(PRICE_BASE_YEAR)}::text base_year,
      (select coalesce(jsonb_agg(to_jsonb(example)), '[]'::jsonb) from (
        select entity_id, role, stored, expected from compared where not matches order by role, entity_id limit 10
      ) example) examples from compared`;
  return { check: "price_twins_entity_flags", passed: details?.["mismatches"] === "0", scope, details };
}

async function checkCoverage(q: DbSql): Promise<SnapshotCheck> {
  const rows = await q`select dataset, observation from marts.data_coverage where dataset = any(${q.array(Object.keys(COVERAGE_REAL_SUMS))}::text[])`;
  const byDataset = new Map(rows.map(row => [String(row["dataset"]), row["observation"] as unknown]));
  const problems = (Object.keys(COVERAGE_REAL_SUMS) as (keyof typeof COVERAGE_REAL_SUMS)[]).flatMap(dataset => coverageTwinProblems(dataset, byDataset.get(dataset)));
  return { check: "price_twins_coverage", passed: problems.length === 0,
    scope: "the inventory's sums at the base year's prices: the base year, a twin beside every sum, each within the factor bounds; not recomputed",
    details: { base_year: String(PRICE_BASE_YEAR), problems } };
}

export async function validatePriceTwins(q: DbSql, options: PriceTwinOptions): Promise<SnapshotCheck[]> {
  const present = await tablesPresent(q);
  const missing = (check: string, what: string): SnapshotCheck => ({ check, passed: false, scope: "the tables the check reads", details: { missing: what } });
  return [
    present.dependency && present.pairs ? await checkSupplierDependency(q)
      : missing("price_twins_supplier_dependency", present.dependency ? "agg_pair_year with vj_full" : "supplier_dependency with price_base_year and v_total_joint_full_real"),
    present.flags ? await checkEntityFlags(q, options.flagMartsRebuilt, present.rollup)
      : missing("price_twins_entity_flags", "entity_flags with price_base_year"),
    present.coverage ? await checkCoverage(q) : missing("price_twins_coverage", "data_coverage"),
  ];
}
