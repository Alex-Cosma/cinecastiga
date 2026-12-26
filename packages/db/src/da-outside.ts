import type { DbSql } from './client.js';
import { daActivityDate } from './da-counted.js';
type OutsideSql = DbSql | Parameters<Parameters<DbSql['begin']>[1]>[0];

/*
 * Direct acquisitions outside the totals (owner, 21 December 2026; migration 0134): listed on the institution's and
 * the firm's page in „În afara totalurilor”, with the reason in its own column, like the frameworks and the contracts
 * held for their value. Three kinds:
 *  - no value above zero ('no_value');
 *  - taken out by an administrator's decision, shown with the kind of evidence ('corrected', 'republished',
 *    'aberrant' for its value; 'contract_repeat' for a notice that repeats a contract from a procedure further away
 *    than the automatic rule links; this run's marts.da_value_review). 'over_bound' named the acquisitions above
 *    2,000,000 lei while that bound stood (until migration 0135); no row carries it any more;
 *  - a published notice that repeats a catalogue acquisition (linked: 'catalog_twin'; listed by SEAP under its
 *    catalogue filter: 'catalog_list') or a contract from a procedure ('contract_twin').
 * Refused or expired catalogue offers are not purchases and are not listed.
 */
export const DA_OUTSIDE_REASONS = ['no_value', 'over_bound', 'corrected', 'republished', 'aberrant', 'contract_repeat', 'catalog_twin', 'catalog_list', 'contract_twin'] as const;
export type DaOutsideReason = (typeof DA_OUTSIDE_REASONS)[number];

/**
 * Rewrites marts.da_outside_totals. Run in the marts stage after the notices are linked to their twins and
 * buildDaValueReview has read the decisions, with the session in Romanian time. A catalogue record's title is read
 * from its source document (a few hundred rows); a notice carries its own.
 */
export async function buildDaOutsideTotals(q: OutsideSql): Promise<{ rows: number; byValue: number; twins: number }> {
  await q`truncate marts.da_outside_totals`;
  // The few thousand rows are found first, in one pass over the acquisitions; only they are then joined to the names.
  const rows = await q`
    with found as materialized (
      select da.id, da.sicap_da_id, da.raw_id, da.authority_entity_id, da.supplier_entity_id, da.contract_object, da.cpv_code,
        da.acquisition_type, da.closing_value, da.award_notice_id, da.catalog_twin_da_id, da.contract_twin_id,
        ${daActivityDate(q)} as counted_on, x.reason, vr.sicap_da_id is not null decided, vr.contract_twin_nat_id
      from core.direct_acquisitions da
      left join marts.da_value_review vr on vr.sicap_da_id = da.sicap_da_id and vr.held
      cross join lateral (select case
          when da.award_notice_id is not null and da.catalog_twin_da_id is not null then 'catalog_twin'
          when da.award_notice_id is not null and da.contract_twin_id is not null then 'contract_twin'
          when da.award_notice_id is not null and exists (select 1 from core.da_award_online o where o.notice_id = da.award_notice_id) then 'catalog_list'
          when da.closing_value is null or da.closing_value <= 0 then 'no_value'
          when vr.sicap_da_id is not null then vr.reason
        end reason) x
      where x.reason is not null
        and ((da.award_notice_id is null and da.state = 'Oferta acceptata') or (da.award_notice_id is not null and da.state = 'Publicat'))
    )
    insert into marts.da_outside_totals (sicap_da_id, authority_id, supplier_id, authority_name, supplier_name, title, cpv_code,
      cpv_name, acquisition_type, value_ron, record_date, offline, reason, ref_da_id, ref_contract_nat_id, note)
    select f.sicap_da_id, f.authority_entity_id, nullif(f.supplier_entity_id, f.authority_entity_id), a.name_display, s.name_display,
      -- A catalogue record's title is in its source document: read by key for each row found (a join would be planned
      -- as a pass over the whole archive).
      nullif(left(btrim(regexp_replace(coalesce(nullif(btrim(f.contract_object), ''), case when f.award_notice_id is null then
        (select r.payload->>'directAcquisitionName' from raw.raw_documents r where r.id = f.raw_id) end, ''), '\\s+', ' ', 'g')), 300), ''),
      f.cpv_code, cpv.name_ro, f.acquisition_type, f.closing_value,
      to_char(f.counted_on, 'YYYY-MM-DD'), f.award_notice_id is not null, f.reason,
      case when f.reason = 'catalog_twin' then f.catalog_twin_da_id when f.decided then d.evidence_da_id end,
      case when f.reason = 'contract_twin' then k.ca_notice_contract_id when f.reason = 'contract_repeat' then f.contract_twin_nat_id end,
      case when f.decided then nullif(d.note, '') end
    from found f
    join core.entities a on a.id = f.authority_entity_id
    left join core.entities s on s.id = f.supplier_entity_id
    left join core.cpv_codes cpv on cpv.code = f.cpv_code
    left join core.contracts k on k.id = f.contract_twin_id and f.reason = 'contract_twin'
    left join app.da_value_decisions d on d.sicap_da_id = f.sicap_da_id and f.decided and d.decision = 'exclude'
    returning reason`;
  const twins = rows.filter((r) => ['catalog_twin', 'catalog_list', 'contract_twin'].includes(String(r['reason']))).length;
  return { rows: rows.length, byValue: rows.length - twins, twins };
}
