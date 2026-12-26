import type { DbSql } from './client.js';
type Query = DbSql | Parameters<Parameters<DbSql['begin']>[1]>[0];

/**
 * Which rows of core.direct_acquisitions are direct acquisitions in the totals (owner, 17 December 2026: the offline
 * ones from day one) and, since rf-2026.27 (owner, 20 December 2026), in the risk profiles and the rules that add up
 * money (flags/methodology.ts lists them).
 *
 * - A catalogue record: its offer accepted (state 'Oferta acceptata'), as always.
 * - An award notice (award_notice_id set, migration 0128): published ('Publicat'), and not a repeat of a catalogue
 *   acquisition: neither listed by SEAP under its filter for catalogue notices (core.da_award_online) nor linked to a
 *   catalogue record of the same authority, supplier and value (catalog_twin_da_id). Nor a repeat of a contract from
 *   a procedure (owner, 20 December 2026): linked to a counted contract of the same authority, supplier and value
 *   (contract_twin_id, migration 0131).
 *
 * `closing_value > 0` stays with each reader, as before. An acquisition of any size counts unless an administrator
 * has taken it out for its value (daValueHeld below; owner, 21 December 2026, in force since the bound of 2,000,000
 * lei was lifted, migration 0135): the readers of this table add that condition, marts.da_transactions leaves such
 * an acquisition out. Still read on accepted catalogue offers only: the rules about a ceiling or a day (da_round, da_split, da_above_ceiling, da_year_end,
 * Radiografie's window pattern), the package signal and unit prices.
 */
export function countedDa(q: Query, alias = 'da') {
  const a = q(alias);
  return q`((${a}.award_notice_id is null and ${a}.state = 'Oferta acceptata')
    or (${a}.award_notice_id is not null and ${a}.state = 'Publicat' and ${a}.catalog_twin_da_id is null
      and ${a}.contract_twin_id is null
      and not exists (select 1 from core.da_award_online o where o.notice_id = ${a}.award_notice_id)))`;
}

/** The day a direct acquisition counts on: the catalogue's finalization, or a notice's publication (it has no other). */
export function daActivityDate(q: Query, alias = 'da') {
  const a = q(alias);
  return q`(case when ${a}.award_notice_id is null then ${a}.finalization_date else ${a}.publication_date end)`;
}

/**
 * The acquisition's value is held out of the totals by an administrator's decision (da-value-review.ts), as the
 * current processing run read it (marts.da_value_review). For the processing stages that read
 * core.direct_acquisitions: the list is read once per statement (an array from a subquery that depends on nothing
 * outside it), then every acquisition is a plain comparison. Never NULL. marts.da_transactions needs no such
 * condition: a held acquisition is not written to it.
 */
export function daValueHeld(q: Query, alias = 'da') {
  const a = q(alias);
  return q`coalesce(${a}.sicap_da_id = any (array(select vr.sicap_da_id from marts.da_value_review vr where vr.held)), false)`;
}

/**
 * The same for the site's readers of core.direct_acquisitions, from the published list of what stays out of the
 * totals for its value (marts.da_outside_totals, a few hundred rows). 'over_bound' is there only between the deploy
 * that lifted the bound of 2,000,000 lei and the first publication after it: that publication's sums were built
 * with the bound, and the site's live sums must agree with them.
 */
export function daValueHeldPublished(q: Query, alias = 'da') {
  const a = q(alias);
  return q`coalesce(${a}.sicap_da_id = any (array(select o.sicap_da_id from marts.da_outside_totals o
    where o.reason in ('corrected', 'republished', 'aberrant', 'contract_repeat', 'over_bound'))), false)`;
}
