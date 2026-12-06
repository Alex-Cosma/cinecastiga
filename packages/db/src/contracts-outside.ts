import type { DbSql } from './client.js';
import { canonicalContract, winnerIsSupplier } from './contract-identity.js';
import { contractRonValue } from './contract-money.js';
import { contractDatePlausible } from './contract-dates.js';
import { contractKind, contractReviewReason, CONTRACT_REVIEW_REASONS } from './contract-reporting.js';
type Query = DbSql | Parameters<Parameters<DbSql['begin']>[1]>[0];

/**
 * „În afara totalurilor” (owner, 6 December 2026; migration 0122). A visitor looked for an award notice in a firm's
 * list and did not find it: the firm's and the institution's lists read marts.contract_transactions, which holds only
 * what the totals count (contracts and call-offs). A framework agreement is a ceiling, not a purchase, and a
 * publication whose type and title contradict each other is not guessed; neither was listed anywhere on those pages.
 *
 * marts.contracts_outside_totals lists them, one row per publication and winner, with the value as the source declares
 * it (never a share: a ceiling is not split among the firms that may be called under it). Nothing that sums reads this
 * table. Written again whole by every processing run, after marts.contract_notice_frameworks.
 *
 * `kind`: 'framework', or why the publication is under review (contractReviewReason).
 */
export const OUTSIDE_TOTALS_KINDS = ['framework', ...CONTRACT_REVIEW_REASONS] as const;
export type OutsideTotalsKind = typeof OUTSIDE_TOTALS_KINDS[number];

export async function buildContractsOutsideTotals(q: Query): Promise<{ rows: number; frameworks: number; review: number }> {
  await q`delete from marts.contracts_outside_totals`;
  const [r] = await q`
    with base as materialized (
      select c.id contract_id, c.ca_notice_contract_id nat_id, c.ca_notice_id, aw.notice_no,
        aw.authority_entity_id authority_id, nullif(btrim(c.title), '') title, aw.cpv_code, aw.procedure_type,
        ${contractRonValue(q)} value_ron,
        -- The day in Romania, as the contract's page says it. A source date before the archive is not placed on any
        -- day; the contract's page shows it, labelled.
        case when ${contractDatePlausible(q)} then to_char(c.contract_date at time zone 'Europe/Bucharest', 'YYYY-MM-DD') end contract_date,
        case when ${contractKind(q, 'c')} = 'framework' then 'framework' else coalesce(${contractReviewReason(q, 'c')}, 'unknown') end kind
      from core.contracts c
      join core.awards aw on aw.ca_notice_id = c.ca_notice_id
      where ${canonicalContract(q)} and ${contractRonValue(q)} is not null and ${contractRonValue(q)} > 0
        and c.contract_date is not null and aw.authority_entity_id is not null
        and ${contractKind(q, 'c')} in ('framework', 'review')
    ), w as (
      -- Only winners that are suppliers, as in marts.contract_transactions.
      select cw.contract_id, cw.entity_id
      from core.contract_winners cw
      join base b on b.contract_id = cw.contract_id
      where ${winnerIsSupplier(q, 'cw', 'b', 'authority_id')}
      group by cw.contract_id, cw.entity_id
    ), added as (
      insert into marts.contracts_outside_totals (contract_id, supplier_id, nat_id, ca_notice_id, notice_no, authority_id,
        authority_name, supplier_name, title, cpv_code, cpv_name, procedure_type, value_ron, n_winners, contract_date, kind)
      select b.contract_id, w.entity_id, b.nat_id, b.ca_notice_id, b.notice_no, b.authority_id,
        ae.name_display, se.name_display, b.title, b.cpv_code, cpv.name_ro, b.procedure_type, b.value_ron,
        (count(*) over (partition by b.contract_id))::int, b.contract_date, b.kind
      from base b
      join w on w.contract_id = b.contract_id
      left join core.entities ae on ae.id = b.authority_id
      left join core.entities se on se.id = w.entity_id
      left join core.cpv_codes cpv on cpv.code = b.cpv_code
      returning kind
    )
    select count(*)::int rows, (count(*) filter (where kind = 'framework'))::int frameworks from added`;
  const rows = Number(r?.rows ?? 0), frameworks = Number(r?.frameworks ?? 0);
  return { rows, frameworks, review: rows - frameworks };
}
