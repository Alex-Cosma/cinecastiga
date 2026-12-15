import type { DbSql } from "./client.js";

type Query = DbSql | Parameters<Parameters<DbSql["begin"]>[1]>[0];
type Fragment = ReturnType<DbSql>;

/**
 * Contracts with several winners in the sums the site reads (owner, 15 December 2026).
 *
 * marts.contract_transactions holds such a contract once per winner: `closing_value` is that winner's estimated equal
 * share (SEAP publishes no part per winner), `contract_value_full` the contract's value, `n_winners` how many winners.
 * Every sum of the site adds the shares, so parts add up to their whole. A firm's own total needs two more facts, and a
 * count of an institution's records needs the contract counted once, so each rollup that sums rows per entity or per
 * pair carries, beside `v` (the sum of shares, unchanged) and `n` (the number of rows, unchanged):
 *
 * - `vj_part`: the part of `v` that is shares of contracts with several winners;
 * - `vj_full`: the whole value of those contracts, once per row. On a firm's row it is what the firm won with other
 *   winners; on an institution's row a contract is added once per winner, so it means nothing there;
 * - `nj`: the number of those rows (per firm, the number of those contracts);
 * - `nc`: every row weighted by 1 / n_winners (a direct acquisition and a contract with one winner weigh 1). The
 *   weights of one contract add up to exactly 1 (its last winner by id takes the rounding remainder, as the split of
 *   the value does), so on an institution's row, or on any group that holds whole contracts, `nc` is the number of
 *   contracts and direct acquisitions. On a firm's row it is a fraction and means nothing.
 *
 * So for a firm: won alone = `v - vj_part`, won with other winners = `vj_full`, both together = `v - vj_part + vj_full`.
 * A firm's numbers are not additive across firms: the whole value of one contract is in the row of each winner.
 * Nothing here changes `closing_value`, a signal or the score.
 */
export const JOINT_ROLLUP_COLUMNS = ["vj_part", "vj_full", "nj", "nc"] as const;

/** Decimals of one winner's weight in `nc`; the last winner's weight makes the contract's weights add up to 1. */
export const JOINT_WEIGHT_SCALE = 6;

/**
 * The contract allocations as a FROM item for the inputs below: `ct`, with the last winner by id of each contract of
 * several winners beside it (`jl`). A join, not a window over the contract's rows: a window function keeps the whole
 * statement from running in parallel, and the passes that read this also read the 20 million direct acquisitions
 * (measured on the local copy, 15 December 2026: the pair-month pass 27 s without the columns, 72 s with a window).
 * The caller filters `ct.closing_value > 0`, the population of every Ask aggregate.
 */
export function jointContractRows(q: Query): Fragment {
  return q`marts.contract_transactions ct
           left join (
             select contract_id, max(supplier_id) last_supplier
             from marts.contract_transactions where n_winners > 1 and closing_value > 0 group by contract_id
           ) jl on jl.contract_id = ct.contract_id`;
}

/**
 * The three inputs of the columns above on a row of jointContractRows: `jp` the share, `jf` the whole value, `jw` the
 * weight; null on a contract with one winner, which the sums then skip.
 */
export function jointContractInputs(q: Query): Fragment {
  return q`case when ct.n_winners > 1 then ct.closing_value end jp,
           case when ct.n_winners > 1 then ct.contract_value_full end jf,
           case when ct.n_winners > 1 then
             case when ct.supplier_id = jl.last_supplier
               then 1 - (ct.n_winners - 1) * round(1::numeric / ct.n_winners, ${JOINT_WEIGHT_SCALE}::int)
               else round(1::numeric / ct.n_winners, ${JOINT_WEIGHT_SCALE}::int) end end jw`;
}

/** The same three inputs on a direct acquisition: it has one supplier. */
export function jointDirectInputs(q: Query): Fragment {
  return q`null::numeric jp, null::numeric jf, null::numeric jw`;
}

/**
 * The inputs summed over rows that carry them (`row`: the rows' alias), for a grouping that is grouped again: `jp`,
 * `jf` and `jw` stay null where the group holds no contract with several winners (nearly every group: the sums of the
 * next level then skip them, which keeps the passes over millions of groups as fast as they were), `nj` is their count.
 */
export function jointSums(q: Query, row: Fragment): Fragment {
  return q`sum(${row}.jp) jp, sum(${row}.jf) jf, count(${row}.jp) nj, sum(${row}.jw) jw`;
}

/**
 * The four columns of a rollup from groups that carry jointSums and their number of rows `n` (`row`: their alias).
 * Every row that is not of a contract with several winners weighs 1, hence `nc` = rows - those rows + their weights.
 */
export function jointColumns(q: Query, row: Fragment): Fragment {
  return q`coalesce(sum(${row}.jp), 0) vj_part, coalesce(sum(${row}.jf), 0) vj_full, sum(${row}.nj)::bigint nj,
           sum(${row}.n) - sum(${row}.nj) + coalesce(sum(${row}.jw), 0) nc`;
}

/**
 * The four columns of a rollup grouped from another rollup that has them (`row`: its alias): the same sums, reading
 * the numeric columns only on the rows that hold such a contract.
 */
export function jointColumnsAgain(q: Query, row: Fragment): Fragment {
  return q`coalesce(sum(${row}.vj_part) filter (where ${row}.nj > 0), 0) vj_part,
           coalesce(sum(${row}.vj_full) filter (where ${row}.nj > 0), 0) vj_full, sum(${row}.nj)::bigint nj,
           sum(${row}.n) - sum(${row}.nj) + coalesce(sum(${row}.nc - ${row}.n + ${row}.nj) filter (where ${row}.nj > 0), 0) nc`;
}

/** What each column says in the database, for anyone reading the tables directly. */
export const JOINT_COLUMN_COMMENTS: Record<(typeof JOINT_ROLLUP_COLUMNS)[number], string> = {
  vj_part: "The part of v that is estimated equal shares of contracts with several winners (SEAP publishes no part per winner).",
  vj_full: "The whole value of the contracts with several winners among these rows, once per row: what a firm won with other winners. Not additive across firms; meaningless on an institution row.",
  nj: "The number of rows of contracts with several winners (per firm: the number of those contracts).",
  nc: "Rows weighted by 1 / n_winners, the weights of one contract adding up to exactly 1: on an institution row the number of contracts and direct acquisitions. Meaningless on a firm row.",
};

/** Writes the comments of the four columns on a rollup just created (`table`: its name in marts, a fixed literal). */
export async function commentJointColumns(q: Query, table: string, suffix = ""): Promise<void> {
  for (const column of JOINT_ROLLUP_COLUMNS)
    await q.unsafe(`comment on column marts.${table}.${column}${suffix} is '${JOINT_COLUMN_COMMENTS[column].replace(/'/g, "''")}'`);
}
