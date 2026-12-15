import type { DbSql } from "@seap/db";

/*
 * A firm's own totals as a saved item keeps them (owner, 15 December 2026): what it won alone, the whole value of the
 * contracts it won with other winners, and their sum, the headline of its page. Read from the counted records
 * themselves, on the populations of the entity's page (accepted direct acquisitions above 0 and at most 2 million lei,
 * contracts with a positive value), so the numbers are right before the first run that writes the profile's columns.
 * Exact decimal text. Not additive across firms.
 */
export interface FirmOwnTotals {
  /** Direct acquisitions and contracts with one winner. */
  aloneRon: string;
  /** The whole value of the contracts won with other winners; SEAP does not publish each winner's part. */
  withOthersRon: string;
  /** `aloneRon + withOthersRon`. */
  ownTotalRon: string;
  /** How many contracts were won with other winners. */
  nWithOthers: number;
}

export async function firmOwnTotals(q: DbSql, entityId: string | number): Promise<FirmOwnTotals> {
  const [row] = await q`
    with da as (
      select coalesce(sum(closing_value), 0) v from marts.da_transactions
      where supplier_id = ${entityId} and closing_value > 0 and closing_value <= 2000000
    ), ct as (
      select coalesce(sum(closing_value) filter (where n_winners = 1), 0) alone,
        coalesce(sum(contract_value_full) filter (where n_winners > 1), 0) joint, count(*) filter (where n_winners > 1)::int nj
      from marts.contract_transactions where supplier_id = ${entityId} and closing_value > 0
    )
    select trim_scale(da.v + ct.alone)::text alone, trim_scale(ct.joint)::text joint, trim_scale(da.v + ct.alone + ct.joint)::text own, ct.nj
    from da cross join ct`;
  return { aloneRon: String(row?.alone ?? "0"), withOthersRon: String(row?.joint ?? "0"), ownTotalRon: String(row?.own ?? "0"), nWithOthers: Number(row?.nj ?? 0) };
}

/** The basis a saved item's firm totals were written on, kept with them, so a later comparison reads like with like. */
export const FIRM_TOTALS_BASIS = "own";
