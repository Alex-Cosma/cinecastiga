import { ASK_JOINT_TABLES, type AskRollupTable, type DbSql } from "@seap/db";
import { TOP_ENTITIES_KEPT } from "../normalize/agg-top-entities.js";
import { TOP_ENTITIES_LIMIT } from "../normalize/marts.js";
import type { SnapshotCheck } from "./validate.js";

/**
 * The publication checks of the sums kept for contracts with several winners (owner, 15 December 2026;
 * packages/db/src/joint-contracts.ts). SELECT only; the caller holds the validation's read-only snapshot.
 *
 * Every stored number is recomputed on another path than the one that built it: the builders sum inputs row by row
 * through several grains, the checks group marts.contract_transactions once per entity and compare.
 *
 * - joint_values_rollups: each pair and entity rollup, per entity and role, on its contract rows. The split is what it
 *   would be without the new columns (v and n equal the contract allocations' own sum and count; the direct
 *   acquisitions' v and n equal agg_national's); a firm's `v - vj_part` equals the sum over its contracts with one
 *   winner; vj_part, vj_full and nj equal the shares, the whole values and the number of its rows of contracts with
 *   several winners; on an institution `nc` equals its number of distinct contracts. Row by row: vj_full >= vj_part,
 *   0 <= vj_part <= v, nj <= n, a direct acquisition row carries no joint value and nc = n, an institution row's nc is
 *   a whole number.
 * - joint_values_profiles: entity_profile's three columns per entity and role; top_entities repeats them, ranks firms
 *   by their own total and leaves no firm with a larger one outside; entity_top_partners' two columns per pair.
 * - joint_values_rankings: every agg_top_entities row equals its entity's rows in agg_entity_year, and the first
 *   firms by their own total are all in it.
 * - joint_values_largest_record: the largest record of agg_months and agg_map_year, per year and buyer county, is the
 *   largest contract's whole value.
 *
 * supplier_dependency's joint columns and their twins are checked with its other twins (price-twins.ts).
 */

const text = (value: unknown): string => String(value ?? "");

/**
 * A check's verdict from its counters: passed only when every counter named in `mustBeZero` is the string "0" (a
 * missing or null counter fails: a query that compared nothing must not pass) and, when given, `checked` is not "0".
 */
export function jointVerdict(check: string, scope: string, details: Record<string, unknown> | undefined, mustBeZero: readonly string[], nonEmpty?: string): SnapshotCheck {
  const passed = Boolean(details) && mustBeZero.every(key => text(details![key]) === "0") && (nonEmpty === undefined || !["", "0"].includes(text(details![nonEmpty])));
  return { check, passed, scope, details: details ?? { missing: "no result" } };
}

/** The rollups by what their rows are keyed on. */
const ENTITY_GRAIN: readonly AskRollupTable[] = ["agg_entity_year", "agg_entity_month", "agg_entity_kind_year", "agg_entity_kind_month"];

/**
 * Each table by its whole qualified name in the SQL text, never as `marts.` followed by an identifier parameter: the
 * shadow build's connection redirects the schemas it finds in the text (packages/db/src/shadow.ts), and a name cut
 * in two by a parameter would be read from the live schema, which the build role may not touch.
 */
const TABLE: Record<(typeof ASK_JOINT_TABLES)[number] | "agg_months" | "agg_map_year", (q: DbSql) => ReturnType<DbSql>> = {
  agg_pair_year: q => q`marts.agg_pair_year`,
  agg_entity_month: q => q`marts.agg_entity_month`,
  agg_entity_year: q => q`marts.agg_entity_year`,
  agg_entity_kind_year: q => q`marts.agg_entity_kind_year`,
  agg_entity_kind_month: q => q`marts.agg_entity_kind_month`,
  agg_pair_kind_year: q => q`marts.agg_pair_kind_year`,
  agg_months: q => q`marts.agg_months`,
  agg_map_year: q => q`marts.agg_map_year`,
};

/** Whether every table the checks read is there with its columns: a missing one must fail its check, not abort the snapshot. */
async function missingColumns(q: DbSql): Promise<string[]> {
  const needed: [string, string][] = [
    ...ASK_JOINT_TABLES.map((table): [string, string] => [table, "nc"]),
    ["agg_top_entities", "nc_plaf"], ["agg_months", "mx"], ["agg_map_year", "mx"], ["agg_national", "v_plaf"],
    ["entity_profile", "n_contracts_joint"], ["top_entities", "n_contracts_joint"], ["entity_top_partners", "joint_ron_full"],
  ];
  // to_regclass on the qualified name, as the other probes: the schema is then whatever the connection reads as marts.
  const rows = await q`select n.t, a.attname::text c from unnest(${q.array([...new Set(needed.map(([table]) => table))])}::text[]) n(t)
    join pg_attribute a on a.attrelid = to_regclass('marts.' || n.t) and not a.attisdropped and a.attnum > 0`;
  const present = new Set(rows.map(row => `${text(row["t"])}.${text(row["c"])}`));
  return needed.filter(([table, column]) => !present.has(`${table}.${column}`)).map(([table, column]) => `${table}.${column}`);
}

/** Per entity and role, from the contract allocations alone: what every rollup must add up to on its contract rows. */
function expectedSql(q: DbSql) {
  return q`
    select r.role, r.eid, sum(ct.closing_value) v, count(*) n,
      coalesce(sum(ct.closing_value) filter (where ct.n_winners = 1), 0) alone,
      coalesce(sum(ct.closing_value) filter (where ct.n_winners > 1), 0) vj_part,
      coalesce(sum(ct.contract_value_full) filter (where ct.n_winners > 1), 0) vj_full,
      count(*) filter (where ct.n_winners > 1) nj, count(distinct ct.contract_id) contracts,
      count(distinct ct.contract_id) filter (where ct.n_winners > 1) joint_contracts
    from marts.contract_transactions ct
    cross join lateral (values ('authority'::text, ct.authority_id), ('supplier'::text, ct.supplier_id)) r(role, eid)
    where ct.closing_value > 0 and r.eid is not null
    group by r.role, r.eid`;
}

async function checkRollup(q: DbSql, table: (typeof ASK_JOINT_TABLES)[number]): Promise<Record<string, unknown>> {
  const name = TABLE[table](q);
  const entityGrain = ENTITY_GRAIN.includes(table);
  // What no row may be, whatever it sums. An institution's row holds whole contracts, so its nc is a whole number.
  const broken = q`(t.vj_full < t.vj_part or t.vj_part < 0 or t.vj_part > t.v or t.nj < 0 or t.nj > t.n or (t.nj = 0) <> (t.vj_full = 0)
    or (t.nj = 0) <> (t.vj_part = 0) or t.nc <= 0 or t.nc > t.n or (t.src = 'da' and (t.nj <> 0 or t.nc <> t.n))
    ${entityGrain ? q`or (t.role = 'authority' and t.nc <> trunc(t.nc))` : q``}) is not false`;
  const sums = q`coalesce(sum(t.v) filter (where t.src = 'contracts'), 0) v, coalesce(sum(t.n) filter (where t.src = 'contracts'), 0) n,
    coalesce(sum(t.vj_part), 0) vj_part, coalesce(sum(t.vj_full), 0) vj_full, coalesce(sum(t.nj), 0) nj,
    coalesce(sum(t.nc) filter (where t.src = 'contracts'), 0) nc`;
  // An entity rollup has a row per role; a pair rollup is read once from each side (an unknown side has no entity).
  const rolled = entityGrain
    ? q`select t.role, t.eid, ${sums} from ${name} t group by t.role, t.eid`
    : q`select 'authority'::text role, t.authority_id eid, ${sums} from ${name} t where t.authority_id is not null group by t.authority_id
        union all
        select 'supplier', t.supplier_id, ${sums} from ${name} t where t.supplier_id is not null group by t.supplier_id`;
  // The direct acquisitions, which no contract allocation can vouch for: a pair rollup holds every one of them once,
  // so its sum and count are the stage's own national ones (agg_national, which the snapshot ties to the sources);
  // an entity rollup holds, per role, those with that side known, as the yearly pairs do.
  const direct = entityGrain
    ? q`select (d.av is distinct from p.av or d.an is distinct from p.an or d.sv is distinct from p.sv or d.sn is distinct from p.sn)::int::text changed
        from (select coalesce(sum(t.v) filter (where t.role = 'authority'), 0) av, coalesce(sum(t.n) filter (where t.role = 'authority'), 0) an,
                coalesce(sum(t.v) filter (where t.role = 'supplier'), 0) sv, coalesce(sum(t.n) filter (where t.role = 'supplier'), 0) sn
              from ${name} t where t.src = 'da') d,
             (select coalesce(sum(v) filter (where authority_id is not null), 0) av, coalesce(sum(n) filter (where authority_id is not null), 0) an,
                coalesce(sum(v) filter (where supplier_id is not null), 0) sv, coalesce(sum(n) filter (where supplier_id is not null), 0) sn
              from marts.agg_pair_year where src = 'da') p`
    : q`select (d.v is distinct from coalesce(a.v_plaf, 0) or d.n is distinct from coalesce(a.n_plaf, 0))::int::text changed
        from (select coalesce(sum(t.v), 0) v, coalesce(sum(t.n), 0) n from ${name} t where t.src = 'da') d
        left join marts.agg_national a on a.src = 'da'`;
  const compared = q`
    select coalesce(r.role, e.role) role, coalesce(r.eid, e.eid) eid,
      r.v::text stored_v, e.v::text expected_v, (r.v - r.vj_part)::text stored_alone, e.alone::text expected_alone,
      r.vj_full::text stored_vj_full, e.vj_full::text expected_vj_full, r.nc::text stored_nc, e.contracts::text expected_contracts,
      coalesce(r.v = coalesce(e.v, 0) and r.n = coalesce(e.n, 0), false) split_same,
      coalesce(r.v - r.vj_part = coalesce(e.alone, 0), false) alone_same,
      coalesce(r.vj_part = coalesce(e.vj_part, 0) and r.vj_full = coalesce(e.vj_full, 0) and r.nj = coalesce(e.nj, 0), false) joint_same,
      coalesce(coalesce(r.role, e.role) <> 'authority' or r.nc = coalesce(e.contracts, 0), false) contracts_same
    from (${rolled}) r full join (${expectedSql(q)}) e on e.role = r.role and e.eid = r.eid`;
  const [counts] = await q`
    select ${table}::text rollup, count(*)::text checked,
      (select count(*) from ${name} t where ${broken})::text broken_rows,
      count(*) filter (where not split_same)::text split_changed, count(*) filter (where not alone_same)::text alone_mismatches,
      count(*) filter (where not joint_same)::text joint_mismatches, count(*) filter (where not contracts_same)::text contract_count_mismatches,
      (${direct}) direct_changed
    from (${compared}) compared`;
  // Read again only for a failed check: ten entities and five rows to start from.
  const failed = ["split_changed", "alone_mismatches", "joint_mismatches", "contract_count_mismatches"].some(key => text(counts?.[key]) !== "0");
  const examples = failed ? await q`
    select role, eid::text eid, stored_v, expected_v, stored_alone, expected_alone, stored_vj_full, expected_vj_full, stored_nc, expected_contracts
    from (${compared}) compared where not (split_same and alone_same and joint_same and contracts_same) order by role, eid limit 10` : [];
  const brokenExamples = text(counts?.["broken_rows"]) === "0" ? [] : await q`select to_jsonb(t) row_ from ${name} t where ${broken} limit 5`;
  return { ...counts, examples: [...examples], broken_examples: brokenExamples.map(row => row["row_"]) };
}

const ROLLUP_COUNTERS = ["broken_rows", "split_changed", "alone_mismatches", "joint_mismatches", "contract_count_mismatches", "direct_changed"] as const;

async function checkRollups(q: DbSql): Promise<SnapshotCheck> {
  const scope = "every pair and entity rollup against the contract allocations, per entity and role: the split unchanged, a firm's v - vj_part = its contracts with one winner, the joint sums, an institution's nc = its distinct contracts; every row's bounds";
  const tables: Record<string, unknown>[] = [];
  for (const table of ASK_JOINT_TABLES) tables.push(await checkRollup(q, table));
  const total = (key: string) => String(tables.reduce((sum, row) => sum + (/^\d+$/.test(text(row[key])) ? Number(row[key]) : 1), 0));
  const details = { ...Object.fromEntries(ROLLUP_COUNTERS.map(key => [key, total(key)])), checked: total("checked"), tables };
  return jointVerdict("joint_values_rollups", scope, details, ROLLUP_COUNTERS, "checked");
}

async function checkProfiles(q: DbSql): Promise<SnapshotCheck> {
  const scope = "entity_profile's joint columns per entity and role against the contract allocations; top_entities repeats them and ranks firms by their own total; entity_top_partners' joint columns per pair";
  const own = q`p.total_ron_full - p.joint_ron_part + p.joint_ron_full`;
  const [details] = await q`
    with profiles as (
      select count(*)::text checked,
        count(*) filter (where not coalesce(p.joint_ron_part = coalesce(e.vj_part, 0) and p.joint_ron_full = coalesce(e.vj_full, 0)
          and p.n_contracts_joint = coalesce(e.joint_contracts, 0) and p.joint_ron_full >= p.joint_ron_part and p.joint_ron_part <= p.total_ron_split
          -- won alone: the direct acquisitions (the profile's sum less its contracts) and the contracts with one winner
          and p.total_ron_split - p.joint_ron_part = p.total_ron_split - coalesce(e.v, 0) + coalesce(e.alone, 0), false))::text profile_mismatches
      from marts.entity_profile p full join (${expectedSql(q)}) e on e.role = p.role and e.eid = p.entity_id
    ), ranked as (
      select count(*) filter (where not coalesce(t.total_ron_full is not distinct from p.total_ron_full and t.n_contracts = p.n_contracts
          and t.joint_ron_part = p.joint_ron_part and t.joint_ron_full = p.joint_ron_full and t.n_contracts_joint = p.n_contracts_joint, false))::text top_mismatches,
        -- Firms in the order of their own total: no rank above a larger total, and no firm outside with a larger one.
        (select count(*) from (
           select ${own} total, lag(${own}) over (order by t.rank) previous
           from marts.top_entities t join marts.entity_profile p on p.entity_id = t.entity_id and p.role = t.role where t.role = 'supplier'
         ) o where o.total > o.previous)::text top_out_of_order,
        (select count(*) from marts.entity_profile p
          where p.role = 'supplier' and not exists (select 1 from marts.top_entities t where t.role = 'supplier' and t.entity_id = p.entity_id)
            and (select count(*) from marts.top_entities t where t.role = 'supplier') >= ${TOP_ENTITIES_LIMIT}::int
            and ${own} > (select min(x.total_ron_full - x.joint_ron_part + x.joint_ron_full) from marts.top_entities x where x.role = 'supplier'))::text top_left_out
      from marts.top_entities t left join marts.entity_profile p on p.entity_id = t.entity_id and p.role = t.role
    ), partners as (
      select count(*) filter (where not coalesce(t.joint_ron_part = coalesce(e.vj_part, 0) and t.joint_ron_full = coalesce(e.vj_full, 0)
        and t.joint_ron_full >= t.joint_ron_part and t.joint_ron_part <= t.total_ron, false))::text partner_mismatches
      from marts.entity_top_partners t left join (
        select supplier_id, authority_id, sum(closing_value) filter (where n_winners > 1) vj_part, sum(contract_value_full) filter (where n_winners > 1) vj_full
        from marts.contract_transactions where closing_value > 0 group by 1, 2
      ) e on e.supplier_id = case when t.role = 'supplier' then t.entity_id else t.partner_entity_id end
         and e.authority_id = case when t.role = 'supplier' then t.partner_entity_id else t.entity_id end
    ) select * from profiles, ranked, partners`;
  return jointVerdict("joint_values_profiles", scope, details, ["profile_mismatches", "top_mismatches", "top_out_of_order", "top_left_out", "partner_mismatches"], "checked");
}

async function checkRankings(q: DbSql): Promise<SnapshotCheck> {
  const scope = `every agg_top_entities row against its entity's rows in agg_entity_year; the first ${TOP_ENTITIES_KEPT} firms by their own total are in it`;
  const [details] = await q`
    with entity as (
      select role, eid, sum(v) v, sum(n) n, sum(vj_part) vj_part, sum(vj_full) vj_full, sum(nj) nj, sum(nc) nc
      from marts.agg_entity_year group by role, eid
    ), firms as (
      select eid, row_number() over (order by v - vj_part + vj_full desc, eid) position from entity where role = 'supplier'
    )
    select count(*)::text checked,
      -- An entity whose every row is a direct acquisition above the analysis ceiling has no row in the yearly rollup.
      count(*) filter (where not coalesce(t.v_plaf = coalesce(e.v, 0) and t.n_plaf = coalesce(e.n, 0) and t.vj_part_plaf = coalesce(e.vj_part, 0)
        and t.vj_full_plaf = coalesce(e.vj_full, 0) and t.nj_plaf = coalesce(e.nj, 0) and t.nc_plaf = coalesce(e.nc, 0) and t.vj_part_all = t.vj_part_plaf and t.vj_full_all = t.vj_full_plaf and t.nj_all = t.nj_plaf
        and t.nc_all - t.nc_plaf = t.n_all - t.n_plaf and t.v_all >= t.v_plaf, false))::text mismatches,
      (select count(*) from firms f where f.position <= ${TOP_ENTITIES_KEPT}::int
        and not exists (select 1 from marts.agg_top_entities t where t.role = 'supplier' and t.eid = f.eid))::text firms_left_out
    from marts.agg_top_entities t left join entity e on e.role = t.role and e.eid = t.eid`;
  return jointVerdict("joint_values_rankings", scope, details, ["mismatches", "firms_left_out"], "checked");
}

async function checkLargestRecord(q: DbSql): Promise<SnapshotCheck> {
  const scope = "the largest record of agg_months and agg_map_year, per year and buyer county, against the largest contract's whole value";
  // Keys folded to '' on both sides before the join: a full join needs plain equality, and undated rows have no year.
  const largest = (table: "agg_months" | "agg_map_year") => q`
    select count(*) filter (where s.mx is distinct from e.mx)::text mismatches, count(*)::text checked
    from (select coalesce(y, '') y, coalesce(county, '') county, max(mx) mx from ${TABLE[table](q)} where src = 'contracts' group by 1, 2) s
    full join (
      select coalesce(substr(finalization_date, 1, 4), '') y, coalesce(county, '') county, max(coalesce(contract_value_full, closing_value)) mx
      from marts.contract_transactions where closing_value > 0 group by 1, 2
    ) e on e.y = s.y and e.county = s.county`;
  const [months] = await largest("agg_months");
  const [map] = await largest("agg_map_year");
  const details = { months_mismatches: text(months?.["mismatches"]), map_mismatches: text(map?.["mismatches"]), checked: text(months?.["checked"]) };
  return jointVerdict("joint_values_largest_record", scope, details, ["months_mismatches", "map_mismatches"]);
}

export const JOINT_VALUE_CHECKS = ["joint_values_rollups", "joint_values_profiles", "joint_values_rankings", "joint_values_largest_record"] as const;

export async function validateJointValues(q: DbSql): Promise<SnapshotCheck[]> {
  const missing = await missingColumns(q);
  if (missing.length) return JOINT_VALUE_CHECKS.map(check => ({ check, passed: false, scope: "the tables and columns the check reads", details: { missing } }));
  return [await checkRollups(q), await checkProfiles(q), await checkRankings(q), await checkLargestRecord(q)];
}
