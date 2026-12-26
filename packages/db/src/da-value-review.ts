import type { DbSql } from './client.js';
import { countedDa, daActivityDate } from './da-counted.js';
import { corroboratedCui } from './entity-registry.js';
type ReviewSql = DbSql | Parameters<Parameters<DbSql['begin']>[1]>[0];

/*
 * The value of a direct acquisition (owner, 21 December 2026; migration 0132). A direct acquisition of any size counts
 * in the totals, from the catalogue or offline alike. One leaves them only by an administrator's decision, on very
 * good evidence that its value is wrong; it is then still listed on the institution's and the firm's page, with the
 * reason. No rule decides: the owner judged examples one by one and no formula matched his reading (720 plastic
 * chairs at 79 million lei raise no measure; a real multi-year rent raises one).
 *
 * What the review does is gather, for the acquisitions worth a look, what speaks for or against the value, so that
 * the administrator decides with it in front of him:
 *  - what the same institution and firm trade otherwise (how many records, the largest);
 *  - the institution's best year (direct acquisitions and contracts together);
 *  - the firm's best yearly turnover (MF balance sheets);
 *  - the catalogue's estimate;
 *  - the same pair's record at a value 10, 100, 1,000, 10,000 or 100,000 times smaller (a republication);
 *  - another notice of the institution whose object names this acquisition's number (a correction);
 *  - for a published notice, the pair's counted contract from a procedure with exactly the same value (a repeat).
 *
 * One processing run has one answer: buildDaValueReview writes marts.da_value_review in the marts stage and readers
 * take `held` from it; a decision made during a run, or after it, takes effect at the next run.
 *
 * Since the bound of 2,000,000 lei was lifted (migration 0135), `held` is what takes an acquisition out: the
 * processing stages read it through daValueHeld (da-counted.ts), and the transactions stage does not write a held
 * acquisition to marts.da_transactions, which the rollups and the site read.
 *
 * Which acquisitions are worth a look (owner, 23 December 2026): those above the floor, and the catalogue ones whose
 * value is at least 90 times the institution's own estimate (from 20,000 lei up; under it a wrong value moves no
 * total). Both only bring a record in front of the administrator; neither takes anything out.
 *
 * And (owner, 24 December 2026; migration 0136) the published notices that have exactly the value of a counted
 * contract from a procedure of the same institution and firm, beyond what the automatic rule links (the nearest pair
 * within 30 days, linkDaAwardContractTwins): from 100,000 lei up, at most 400 days apart. Most are the contract
 * announced a second time; a few are a yearly renewal at the same price. The administrator reads the two and decides:
 * taken out, the notice carries the reason 'contract_repeat' and the contract stays counted.
 */

/** Above this value an otherwise counted direct acquisition is always in the review, decided or not. */
export const DA_VALUE_REVIEW_FLOOR_RON = 2_000_000;
/** A catalogue acquisition is also in the review when its value is at least this many times the estimate… */
export const DA_VALUE_REVIEW_ESTIMATE_FACTOR = 90;
/** …and at least this large. */
export const DA_VALUE_REVIEW_ESTIMATE_MIN_RON = 20_000;
/** A republication is looked for at the value divided by each of these. */
export const DA_VALUE_TWIN_FACTORS = [10, 100, 1000, 10000, 100000] as const;
/** A published notice equal to a procedure contract of the pair is also in the review from this value up… */
export const DA_VALUE_REVIEW_CONTRACT_MIN_RON = 100_000;
/** …when the two are at most this many days apart. */
export const DA_VALUE_REVIEW_CONTRACT_DAYS = 400;
export const DA_VALUE_REASONS = ['corrected', 'republished', 'aberrant', 'contract_repeat'] as const;
export type DaValueReason = (typeof DA_VALUE_REASONS)[number];
export type DaValueDecision = 'exclude' | 'keep';

/**
 * Rewrites marts.da_value_review: every otherwise counted direct acquisition (countedDa, value above zero) that is
 * above the floor, far above its catalogue estimate, equal to a procedure contract, or has a decision or a proposal, with this run's reading of the
 * decision and the evidence. Run
 * inside the transaction that builds the marts, after marts.contract_transactions is filled and the notices that
 * repeat a contract are linked (the review reads both), with the session in Romanian time.
 *
 * The evidence is read per acquisition through the institution's index: a few hundred acquisitions, each a pass over
 * its institution's records. `first_seen_at` survives from run to run; the rows of the very first review are dated at
 * the epoch, so the acquisitions already known are not announced as new.
 */
export async function buildDaValueReview(q: ReviewSql): Promise<{ reviewed: number; held: number; added: number }> {
  const floor = DA_VALUE_REVIEW_FLOOR_RON, factor = DA_VALUE_REVIEW_ESTIMATE_FACTOR, least = DA_VALUE_REVIEW_ESTIMATE_MIN_RON;
  const contractLeast = DA_VALUE_REVIEW_CONTRACT_MIN_RON, contractDays = DA_VALUE_REVIEW_CONTRACT_DAYS;
  // The pair's counted contract with exactly the notice's value, near enough in time (the automatic rule's match).
  const sameContract = (notice: string, value: string, day: string) => q`k.authority_id = ${q(notice)}.a and k.supplier_id = ${q(notice)}.s
    and (k.contract_value_full = ${q(notice)}.${q(value)} or k.closing_value = ${q(notice)}.${q(value)}) and k.finalization_date is not null
    and abs(${q(notice)}.${q(day)} - k.finalization_date::date) <= ${contractDays}`;
  // Three writes in one statement, without ON CONFLICT: the test fixtures clone the tables without their constraints.
  const rows = await q`
    with first_review as (select not exists (select 1 from marts.da_value_review) empty),
    notice as materialized (
      select da.id, da.authority_entity_id a, da.supplier_entity_id s, da.closing_value v,
        (da.publication_date at time zone 'Europe/Bucharest')::date pd
      from core.direct_acquisitions da
      where da.award_notice_id is not null and da.closing_value >= ${contractLeast}
        and da.supplier_entity_id <> da.authority_entity_id and ${countedDa(q)}
    ), repeat as materialized (
      select n.id from notice n where exists (select 1 from marts.contract_transactions k where ${sameContract('n', 'v', 'pd')})
    ), linked as materialized (
      -- The contracts another notice already repeats by the automatic rule (read among the notices).
      select x.contract_twin_id id from core.direct_acquisitions x where x.award_notice_id is not null and x.contract_twin_id is not null
    ), cand as materialized (
      select da.id, da.sicap_da_id, da.da_code, da.authority_entity_id a, da.supplier_entity_id s, da.closing_value v,
        da.estimated_value_ron e, ${daActivityDate(q)} as counted_on, d.decision,
        case when d.decision = 'exclude' then d.reason end reason,
        case when da.award_notice_id is not null and da.supplier_entity_id <> da.authority_entity_id
          then (da.publication_date at time zone 'Europe/Bucharest')::date end pd
      from core.direct_acquisitions da left join app.da_value_decisions d on d.sicap_da_id = da.sicap_da_id
      where ${countedDa(q)} and da.closing_value > 0 and (da.closing_value > ${floor} or d.sicap_da_id is not null
        or (da.award_notice_id is null and da.closing_value >= ${least} and da.estimated_value_ron > 0
          and da.closing_value >= ${factor}::numeric * da.estimated_value_ron)
        or da.id in (select r.id from repeat r))
    ), found as materialized (
      select c.sicap_da_id, c.v, c.decision, c.reason, c.e, coalesce(pr.n, 0) pair_n,
        nullif(greatest(coalesce(pr.mx, 0), coalesce(pc.mx, 0)), 0) pair_max,
        ab.best, tn.best_turnover, tw.sicap_da_id twin, tw.k, co.sicap_da_id correction, ct.nat contract_nat, ct.days contract_days
      from cand c
      -- The pair's other counted records at or under the floor (another wrong value of the pair is no yardstick).
      left join lateral (select count(*)::int n, max(x.closing_value) mx from core.direct_acquisitions x
        where x.authority_entity_id = c.a and x.supplier_entity_id = c.s and x.id <> c.id
          and x.closing_value > 0 and x.closing_value <= ${floor} and ${countedDa(q, 'x')}) pr on true
      left join lateral (select max(k.closing_value) mx from marts.contract_transactions k
        where k.authority_id = c.a and k.supplier_id = c.s) pc on true
      -- The institution's best year: counted direct acquisitions at or under the floor and counted contracts.
      left join lateral (select max(y.v) best from (
          select z.y, sum(z.v) v from (
            select extract(year from ${daActivityDate(q, 'x')})::int y, x.closing_value v from core.direct_acquisitions x
            where x.authority_entity_id = c.a and x.closing_value > 0 and x.closing_value <= ${floor} and ${countedDa(q, 'x')}
            union all
            select left(k.finalization_date, 4)::int, k.closing_value from marts.contract_transactions k
            where k.authority_id = c.a and k.finalization_date is not null
          ) z group by z.y) y) ab on true
      left join lateral (select max(f.net_turnover) best_turnover from core.entities se
        join reference.company_financials f on f.cui = ${corroboratedCui(q, 'se')} where se.id = c.s) tn on true
      -- A republication: the pair's record, accepted or published, at the value divided by a power of ten.
      left join lateral (select x.sicap_da_id, f.k from unnest(${DA_VALUE_TWIN_FACTORS as unknown as number[]}::int[]) f(k)
        join core.direct_acquisitions x on x.authority_entity_id = c.a and x.supplier_entity_id = c.s and x.id <> c.id
          and x.state in ('Oferta acceptata', 'Publicat')
          and x.closing_value between c.v / f.k * 0.9995 and c.v / f.k * 1.0005
        order by abs(extract(epoch from ${daActivityDate(q, 'x')} - c.counted_on)), x.sicap_da_id limit 1) tw on true
      -- A correction: another notice of the institution whose object names this acquisition's number.
      left join lateral (select x.sicap_da_id from core.direct_acquisitions x
        where x.authority_entity_id = c.a and x.id <> c.id and x.award_notice_id is not null
          and length(c.da_code) >= 8 and position(lower(c.da_code) in lower(x.contract_object)) > 0
        order by x.sicap_da_id desc limit 1) co on true
      -- A repeat: for a published notice, the pair's nearest counted contract with exactly its value; one that no
      -- other notice repeats comes first (two lots of one value: each notice beside its own contract).
      left join lateral (select kc.ca_notice_contract_id nat, abs(c.pd - k.finalization_date::date) days
        from marts.contract_transactions k join core.contracts kc on kc.id = k.contract_id
        where c.pd is not null and ${sameContract('c', 'v', 'pd')}
        order by k.contract_id in (select l.id from linked l), 2, k.contract_id limit 1) ct on true
    ), gone as (
      delete from marts.da_value_review r where not exists (select 1 from found f where f.sicap_da_id = r.sicap_da_id)
    ), kept as (
      update marts.da_value_review r set value_ron = f.v, held = coalesce(f.decision = 'exclude', false),
        decision = f.decision, reason = f.reason, pair_n = f.pair_n, pair_max = f.pair_max, authority_best_year = f.best,
        supplier_best_turnover = f.best_turnover, estimate_ron = f.e, twin_da_id = f.twin, twin_factor = f.k,
        correction_da_id = f.correction, contract_twin_nat_id = f.contract_nat, contract_twin_days = f.contract_days
      from found f where f.sicap_da_id = r.sicap_da_id returning r.held
    ), added as (
      insert into marts.da_value_review (sicap_da_id, value_ron, held, decision, reason, pair_n, pair_max,
        authority_best_year, supplier_best_turnover, estimate_ron, twin_da_id, twin_factor, correction_da_id,
        contract_twin_nat_id, contract_twin_days, first_seen_at)
      select f.sicap_da_id, f.v, coalesce(f.decision = 'exclude', false), f.decision, f.reason, f.pair_n, f.pair_max,
        f.best, f.best_turnover, f.e, f.twin, f.k, f.correction, f.contract_nat, f.contract_days,
        case when (select empty from first_review) then 'epoch'::timestamptz else clock_timestamp() end
      from found f where not exists (select 1 from marts.da_value_review r where r.sicap_da_id = f.sicap_da_id)
      returning held
    )
    select held, false inserted from kept union all select held, true from added`;
  return {
    reviewed: rows.length, held: rows.filter((r) => r['held'] === true).length,
    added: rows.filter((r) => r['inserted'] === true).length,
  };
}
