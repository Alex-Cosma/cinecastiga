import { countedDa, daActivityDate, daValueHeld, calloffCeilingScale, scaledCalloffValue, withoutNestedLoops, contractReportable, contractDatePlausible, cuiCorroborated, refreshCuiCorroborations } from '@seap/db';
import { buildContractsOutsideTotals, buildDaOutsideTotals, buildDaValueReview, contractRonValue, canonicalContract, assertContractIdentityQuality, assertContractExclusionsQuality, CONTRACT_VALUE_CAP_RON, buildContractValueReview, buildNoticeFrameworks, contractValueAdmitted, contractValueHeld, winnerIsSupplier, ensureTransactionMartIndexes, SEAT_ABROAD_LABEL, SEAT_UNKNOWN_LABEL } from "@seap/db";
import type { DbSql, SnapshotHashCache } from "@seap/db";
import { applyFirmRegistry, type FirmRegistryReport } from "./firm-registry.js";
import { linkDaAwardContractTwins } from "./da-award-notices.js";

/**
 * Rebuild display marts atomically from the same procurement population used by
 * ordinary value queries: accepted, positive DAs up to the plausibility ceiling
 * and positive RON procedure contracts allocated equally to recorded winners
 * other than the contracting authority itself (winnerIsSupplier).
 * Award notices and TED publications describe those procurements; their values
 * are never added to the transaction spine. Amounts are recorded commitments,
 * not evidence of payment. Contract counts are distinct source contracts.
 */
export interface MartsReport {
  nationalStats: number;
  spendByType: number;
  spendByCpv: number;
  spendByCounty: number;
  entityProfiles: number;
  topEntities: number;
  topPartners: number;
  concentration: number;
  contractTransactions: number;
  /** Covering indexes the build had to recreate (empty when none was lost). */
  createdIndexes: string[];
  /** Supplier profiles with an ONRC registration year, and per seat source. */
  firmRegistry: FirmRegistryReport;
  /** Duration of applyFirmRegistry and of buildSpendByCounty after it, so a
   * processing run keeps what the seat steps cost each night (plan F5). */
  firmRegistryMs: number;
  spendByCountyMs: number;
}

export const TOP_ENTITIES_LIMIT = 200;
const TOP_PARTNERS_PER_ENTITY = 5;
const AWARD_BOUND_FALLBACK = CONTRACT_VALUE_CAP_RON;

async function threshold(sql: DbSql, key: string, fallback: number): Promise<number> {
  const r = (await sql`
    select value_num from core.risk_thresholds where key = ${key}
    order by valid_from desc limit 1
  `) as unknown as { value_num: string }[];
  return r[0] ? Number(r[0].value_num) : fallback;
}

type TransactionSql = Parameters<Parameters<DbSql["begin"]>[1]>[0];

/**
 * The call-offs the contract transactions count scaled to their framework's ceiling (owner, 8 November 2026,
 * contract-reporting-5): calloffCeilingScale over the population the transactions count (contractValueAdmitted reads
 * the run's marts.contract_value_review, so runMarts builds that first). The snapshot validation recomputes it from the
 * sources with this same fragment. Run it inside withoutNestedLoops.
 */
export function countedCalloffScale(q: Parameters<typeof calloffCeilingScale>[0]) {
  return calloffCeilingScale(q, q`
    select c.id from core.contracts c join core.awards aw on aw.ca_notice_id = c.ca_notice_id
    where ${canonicalContract(q)} and ${contractRonValue(q)} is not null and ${contractRonValue(q)} > 0
      and ${contractValueAdmitted(q)} and c.contract_date is not null
      and aw.authority_entity_id is not null and ${contractReportable(q)}`);
}

/**
 * marts.spend_by_county, the source of /harta: per county and role, the
 * entities' totals (entity_profile.total_ron_split). An institution sits in
 * its own county. A firm sits in its seat since 26 October 2026
 * (owner-seat-switch, packages/db/src/firm-seat.ts): the county of its latest
 * ONRC registration, else its SEAP county, as applyFirmRegistry wrote it
 * (it runs first); a foreign seat is "Străinătate", apart from every county,
 * and a firm without a seat "Necunoscut". Rebuilt whole in the caller's
 * transaction, so it also runs alone after applyFirmRegistry.
 */
export async function buildSpendByCounty(q: TransactionSql): Promise<number> {
  await q`delete from marts.spend_by_county`;
  const inserted = await q`
    insert into marts.spend_by_county (county, role, n, total_ron)
    select place, role, count(*)::int, sum(total_ron_split)
    from (
      select role, total_ron_split,
             case when role <> 'supplier' then coalesce(nullif(county, ''), ${SEAT_UNKNOWN_LABEL})
                  when seat_source = 'foreign' then ${SEAT_ABROAD_LABEL}
                  else coalesce(seat_county, ${SEAT_UNKNOWN_LABEL}) end place
      from marts.entity_profile
    ) p
    group by place, role
  `;
  return inserted.count;
}

export async function runMarts(
  sql: DbSql,
  opts: { log?: (m: string) => void; identityHashes?: SnapshotHashCache } = {},
): Promise<MartsReport> {
  const log = opts.log ?? (() => {});
  // Direct acquisitions have no value bound (owner, 21 December 2026): one of any size counts unless an administrator
  // has taken it out for its value, which this run reads below (buildDaValueReview → daValueHeld).
  const awBound = await threshold(sql, "award_max_plausible", AWARD_BOUND_FALLBACK);
  if (awBound !== AWARD_BOUND_FALLBACK) {
    throw new Error("The award plausibility bound differs from the query population; update all consumers together before rebuilding marts");
  }
  log(`marts bounds: award_max_plausible=${awBound}`);

  const report = await sql.begin(async (q) => {
    await assertContractIdentityQuality(q, opts.identityHashes);
    await assertContractExclusionsQuality(q, opts.identityHashes);
    // Calendar days/years must match SEAP detail pages in Romanian time.
    await q`set local time zone 'Europe/Bucharest'`;
    // Contracts above the value cap (owner, 19 November 2026, contract-reporting-6): this run's answer for each one,
    // from the guard and the administrators' decisions, before anything counts contracts.
    // Frameworks recorded as contracts (owner, 27 November and 23 December 2026, contract-reporting-9): this run's reading of the
    // notices, before the value review and everything else that asks what a publication is.
    const frameworks = await buildNoticeFrameworks(q);
    log(`marts frameworks read from their notices: ${frameworks.frameworks} (${frameworks.byNoticeTotal} by the notice's total beside call-offs, ${frameworks.byNoticeOthers} by the notice's total beside unmarked publications, ${frameworks.byTitle} by the title), ${frameworks.value} lei`);
    const review = await buildContractValueReview(q);
    log(`marts contract values under review: ${review.above} (${review.admitted} counted, ${review.held} held, ${review.added} new)`);
    await q`
      truncate
        marts.national_stats, marts.spend_by_type, marts.spend_by_cpv,
        marts.spend_by_county,
        marts.entity_profile, marts.entity_top_partners, marts.top_entities,
        marts.authority_concentration, marts.contract_transactions, marts.contract_transactions_held
    `;
    // Which foreign-marked CUIs ONRC corroborates by name; every ONRC/MF join
    // below and in the risk build reads it through cuiCorroborated (audit F03).
    log(`marts cui_corroborations: ${await refreshCuiCorroborations(q)}`);

    // ── contract_transactions: the canonical procedure-contract population ─────────
    // One row per (contract, winner); consortium value split equally into
    // closing_value; the last member receives the rounding remainder so the
    // allocations sum exactly to the source amount. Sub-cent shares keep enough
    // decimal places to retain every positive winner allocation. Competition columns
    // from the CONFIRMED TED crosswalk tier only; null = unknown.
    // Shared source-role policy: republication identity, framework ceilings and
    // non-additive amendments are handled independently; source amounts stay intact.
    // One exception in the counted amount (owner, 8 November 2026, contract-reporting-5): call-offs that declare more
    // than their framework allows (calloffCeilingScale) count scaled together to its ceiling; pages and the
    // award_calloffs_over_ceiling signal keep the declared values.
    await q`drop table if exists pg_temp.calloff_scale`;
    await withoutNestedLoops(q, () => q`create temporary table calloff_scale on commit drop as ${countedCalloffScale(q)}`);
    await q`create index on calloff_scale (calloff_id)`;
    log(`marts calloff_scale: ${(await q`select count(*)::int n from calloff_scale`)[0]?.n ?? 0} call-offs scaled to their framework ceiling`);
    // The same rows for either table: the counted population, or (owner, 26 November 2026) the contracts the value
    // review holds, which lists show marked and nothing sums. A held contract is never in calloff_scale, so it keeps
    // its declared value.
    const insertContracts = (held: boolean) => q`
      insert into ${held ? q`marts.contract_transactions_held` : q`marts.contract_transactions`} (
        contract_id, supplier_id, contract_no, ca_notice_id, notice_no,
        authority_id, authority_name, supplier_name, county,
        cpv_code, cpv_name, procedure_type, acquisition_type,
        closing_value, contract_value_full, n_winners, finalization_date,
        tenders_received, is_single_bidder, also_in_ted, ted_pubnum
      )
      with base as (
        select c.id contract_id, c.contract_no, c.ca_notice_id, aw.notice_no,
               aw.authority_entity_id authority_id,
               coalesce(${scaledCalloffValue(q, contractRonValue(q), q`sc.scale`)}, ${contractRonValue(q)}) as contract_value, c.contract_date,
               ${contractDatePlausible(q)} as date_plausible,
               aw.cpv_code, aw.procedure_type, aw.acquisition_type
        from core.contracts c
        join core.awards aw on aw.ca_notice_id = c.ca_notice_id
        left join calloff_scale sc on sc.calloff_id = c.id
        where ${canonicalContract(q)} and ${contractRonValue(q)} is not null and ${contractRonValue(q)} > 0
          and ${held ? contractValueHeld(q, 'aw') : contractValueAdmitted(q)}
          and c.contract_date is not null
          and aw.authority_entity_id is not null
          and ${contractReportable(q)}
      ),
      -- Only winners that are suppliers: the contracting authority recorded as
      -- its own winner (audit F12) is a source inconsistency, not a supplier. A
      -- contract left without suppliers drops out like one without winners.
      w as (
        select cw.contract_id, cw.entity_id
        from core.contract_winners cw
        join base b on b.contract_id = cw.contract_id
        where ${winnerIsSupplier(q, 'cw', 'b', 'authority_id')}
        group by cw.contract_id, cw.entity_id
      ),
      wn as (
        select contract_id, entity_id,
               count(*) over (partition by contract_id) n,
               row_number() over (partition by contract_id order by entity_id) winner_position
        from w
      )
      select
        b.contract_id, wn.entity_id, b.contract_no, b.ca_notice_id, b.notice_no,
        b.authority_id, ae.name_display, se.name_display, ae.county,
        b.cpv_code, cpv.name_ro, b.procedure_type, b.acquisition_type,
        case when wn.winner_position = wn.n
          then b.contract_value - trunc(b.contract_value / wn.n,
            case when b.contract_value / wn.n < 0.01
              then scale(b.contract_value) + length(wn.n::text) + 1 else 2 end) * (wn.n - 1)
          else trunc(b.contract_value / wn.n,
            case when b.contract_value / wn.n < 0.01
              then scale(b.contract_value) + length(wn.n::text) + 1 else 2 end) end,
        b.contract_value, wn.n,
        -- A source date before the archive (CONTRACT_DATE_FLOOR) is not placed
        -- on any year: the row stays in totals but is undated here. The contract
        -- page still shows the source date, labelled as improbable.
        case when b.date_plausible then to_char(b.contract_date, 'YYYY-MM-DD') end,
        cc.tenders_received, cc.is_single_bidder,
        cc.contract_id is not null,
        tn.publication_number
      from base b
      join wn on wn.contract_id = b.contract_id
      left join core.entities ae on ae.id = b.authority_id
      left join core.entities se on se.id = wn.entity_id
      left join core.cpv_codes cpv on cpv.code = b.cpv_code
      left join marts.contract_competition cc on cc.contract_id = b.contract_id
      left join core.ted_lot_results tlr on tlr.id = cc.ted_lot_result_id
      left join core.ted_notices tn on tn.id = tlr.ted_notice_id
    `;
    await insertContracts(false);
    // An offline acquisition that repeats one of these contracts (owner, 20 December 2026): the contract is the one
    // counted. Linked here, before anything below counts direct acquisitions (countedDa reads the link).
    const contractTwins = await linkDaAwardContractTwins(q);
    log(`marts award notices whose contract twin link changed: ${contractTwins}`);
    // The value of a direct acquisition (owner, 21 December 2026): this run's reading of the administrators'
    // decisions and the evidence for their list, from the contracts just loaded and the links just made.
    const daValues = await buildDaValueReview(q);
    log(`marts direct acquisition values under review: ${daValues.reviewed} (${daValues.held} held, ${daValues.added} new)`);
    const heldRows = (await insertContracts(true)).count;
    log(`marts contract_transactions_held: ${heldRows} rows of contracts held out of the totals`);
    // Frameworks and publications under review (owner, 6 December 2026): listed on the entity pages, in no total.
    const outside = await buildContractsOutsideTotals(q);
    log(`marts contracts_outside_totals: ${outside.rows} rows (${outside.frameworks} of frameworks, ${outside.review} under review)`);
    // The direct acquisitions outside the totals (owner, 21 December 2026): listed the same way, each with its reason.
    const daOutside = await buildDaOutsideTotals(q);
    log(`marts da_outside_totals: ${daOutside.rows} rows (${daOutside.byValue} by their value, ${daOutside.twins} notices that repeat a record)`);
    // Ask's county/CPV answers read these index-only; recreated here if lost.
    const createdIndexes = await ensureTransactionMartIndexes(q, "contract_transactions");

    // Shared transaction population. Use contract values already allocated per
    // recorded winner, never an award-notice total repeated over its contracts.
    await q`
      create temp table award_spend on commit drop as
      select contract_id, authority_id auth, supplier_id winner,
             closing_value share, finalization_date::date dt,
             acquisition_type atype, cpv_code cpv,
             contract_value_full whole, n_winners winners
      from marts.contract_transactions where closing_value > 0
    `;
    // A DA whose recorded supplier is its own authority (audit F12) has no known
    // supplier: it stays in the authority's total, like a DA without supplier,
    // and never becomes supplier revenue, a partner or a dependency.
    // joint_part / joint_full (owner, 15 December 2026): on a contract with several winners, this winner's share and
    // the contract's whole value; null on every other row. The sums below add them beside the split, never into it.
    await q`
      create temp table pair_spend on commit drop as
      select da.authority_entity_id authority_id,
             nullif(da.supplier_entity_id, da.authority_entity_id) supplier_id,
             'da'::text src, da.id record_id, da.closing_value ron_full,
             da.closing_value ron_split, ${daActivityDate(q)} activity_date,
             null::numeric joint_part, null::numeric joint_full
      from core.direct_acquisitions da
      where ${countedDa(q)}
        and da.closing_value > 0 and not ${daValueHeld(q)}
      union all
      select auth, winner, 'award', contract_id, share, share, dt,
             case when winners > 1 then share end, case when winners > 1 then whole end
      from award_spend
    `;

    // ── national_stats: per (kind, year) + headline year-null rows ────────────
    await q`
      insert into marts.national_stats (kind, year, n, total_ron)
      select kind, y, count(*)::int, sum(val)
      from (
        select 'notice'::text kind, extract(year from state_date)::int y,
               estimated_value_ron val
          from core.notices
        union all
        select 'award', extract(year from state_date)::int,
               case when ron_contract_value <= ${awBound} then ron_contract_value end
          from core.awards
        union all
        select 'da', extract(year from ${daActivityDate(q)})::int,
               closing_value
          from core.direct_acquisitions da
          where ${countedDa(q)} and closing_value > 0 and not ${daValueHeld(q)}
      ) s
      group by grouping sets ((kind, y), (kind))
    `;
    // Headline rows the web reads (year null): entity counts + total spend.
    await q`
      insert into marts.national_stats (kind, year, n, total_ron)
      select 'spend', null, 0, coalesce(sum(ron_split), 0) from pair_spend
    `;

    // ── spend_by_type (kind 'all' = award+da combined; web reads 'all') ───────
    await q`
      insert into marts.spend_by_type (kind, acquisition_type, n, total_ron)
      with s as (
        select 'award'::text kind, atype, share val from award_spend
        union all
        select 'da', acquisition_type,
               closing_value
          from core.direct_acquisitions da
          where ${countedDa(q)} and closing_value > 0 and not ${daValueHeld(q)}
      )
      select 'all', atype, count(*)::int, sum(val) from s group by atype
      union all
      select kind, atype, count(*)::int, sum(val) from s group by kind, atype
    `;

    // ── spend_by_cpv (division roots; web reads kind 'all') ───────────────────
    await q`
      insert into marts.spend_by_cpv (division, name_ro, kind, n, total_ron)
      with div_names as (
        select left(code, 2) as division, name_ro
        from core.cpv_codes where code like '__000000-_'
      ),
      s as (
        select left(cpv, 2) division, 'award'::text kind, share val
          from award_spend where cpv is not null
        union all
        select left(cpv_code, 2), 'da',
               closing_value
          from core.direct_acquisitions da
          where ${countedDa(q)} and cpv_code is not null
            and closing_value > 0 and not ${daValueHeld(q)}
      ),
      agg as (
        select division, 'all'::text kind, count(*)::int n, sum(val) t from s group by division
        union all
        select division, kind, count(*)::int, sum(val) from s group by division, kind
      )
      select a.division, dn.name_ro, a.kind, a.n, a.t
      from agg a left join div_names dn on dn.division = a.division
    `;

    // ── entity_profile: supplier side (both attributions) ───────────────────
    // n_contracts_joint: the entity's contracts less its rows of contracts with one winner (each such contract is one
    // row), so it rides on the distinct count the insert already makes; a second distinct count sorted every group again
    // (the firms' insert, local copy, 15 December 2026: 12–13 s without it, 13–27 s with it).
    await q`
      insert into marts.entity_profile
        (entity_id, role, n_contracts, n_das, total_ron_full, total_ron_split,
         first_activity, last_activity, joint_ron_part, joint_ron_full, n_contracts_joint)
      select
        supplier_id, 'supplier',
        count(distinct record_id) filter (where src = 'award')::int,
        count(*) filter (where src = 'da')::int,
        sum(ron_full), sum(ron_split),
        min(activity_date)::text, max(activity_date)::text,
        coalesce(sum(joint_part), 0), coalesce(sum(joint_full), 0),
        (count(distinct record_id) filter (where src = 'award') - count(*) filter (where src = 'award' and joint_part is null))::int
      from pair_spend where supplier_id is not null
      group by supplier_id
    `;
    // ── entity_profile: authority side ──────────────────────────────────────
    await q`
      insert into marts.entity_profile
        (entity_id, role, n_contracts, n_das, total_ron_full, total_ron_split,
         first_activity, last_activity, joint_ron_part, joint_ron_full, n_contracts_joint)
      select
        authority_id, 'authority',
        count(distinct record_id) filter (where src = 'award')::int,
        count(*) filter (where src = 'da')::int,
        sum(ron_split), sum(ron_split),
        min(activity_date)::text, max(activity_date)::text,
        coalesce(sum(joint_part), 0), coalesce(sum(joint_full), 0),
        (count(distinct record_id) filter (where src = 'award') - count(*) filter (where src = 'award' and joint_part is null))::int
      from pair_spend where authority_id is not null
      group by authority_id
    `;

    // Denormalize display fields so the web reads marts only (build-time join).
    await q`
      update marts.entity_profile ep
      set name_display = e.name_display, county = e.county,
          country_code = e.country_code, is_foreign = e.is_foreign
      from core.entities e where e.id = ep.entity_id
    `;
    // Legacy UAT mapping (durable reference, keyed by entity_id). Survives this
    // truncate+rebuild. The population is unsourced 2011-era data, not RPL 2021,
    // and is not used for public per-capita figures (see apps/web/lib/ask/per-capita.ts
    // and docs/implementation/peer-population-audit.md). NOTE: if entities are ever
    // remapped (a re-normalize that changes ids), reference.authority_uat must be re-matched.
    await q`
      update marts.entity_profile ep
      set population = au.population, uat_siruta = au.uat_siruta
      from reference.authority_uat au
      where au.entity_id = ep.entity_id and ep.role = 'authority'
    `;
    // MF bilanț financials (latest filing with an employee count) — suppliers
    // only; null = PFA/foreign/dissolved, an informative absence. Only a
    // corroborated CUI is joined: a foreign number that passes the CUI
    // checksum must not take another firm's balance sheet (audit F03).
    await q`
      update marts.entity_profile ep
      set employees = cf.employees, employees_year = cf.year, net_turnover = cf.net_turnover
      from core.entities e
      cross join lateral (
        select year, employees, net_turnover
        from reference.company_financials cf
        where cf.cui = e.cui_canonical and cf.employees is not null
        order by year desc
        limit 1
      ) cf
      where e.id = ep.entity_id and ep.role = 'supplier' and ${cuiCorroborated(q, 'e')}
    `;
    // ONRC registration year and the firm's seat (ONRC, then SEAP) for Ask's filters.
    let started = Date.now();
    const firmRegistry = await applyFirmRegistry(q);
    const firmRegistryMs = Date.now() - started;

    // ── spend_by_county (choropleth source, both roles) ─────────────────────
    started = Date.now();
    await buildSpendByCounty(q);
    const spendByCountyMs = Date.now() - started;

    // ── top_entities (leaderboards per role) ────────────────────────────────
    // A firm's own total is what it won alone plus the whole value of what it won with other winners (owner,
    // 15 December 2026), so firms are ranked by it; institutions by their total, as before. The columns keep
    // their meaning: total_ron_full is still the sum of shares, with the joint columns beside it.
    await q`
      insert into marts.top_entities (role, rank, entity_id, total_ron_full, n_contracts, joint_ron_part, joint_ron_full, n_contracts_joint)
      select role, rank, entity_id, total_ron_full, n_contracts, joint_ron_part, joint_ron_full, n_contracts_joint
      from (
        select role, entity_id, total_ron_full, n_contracts, joint_ron_part, joint_ron_full, n_contracts_joint,
               row_number() over (partition by role order by
                 case when role = 'supplier' then total_ron_full - joint_ron_part + joint_ron_full else total_ron_full end desc nulls last) rank
        from marts.entity_profile
      ) r
      where rank <= ${TOP_ENTITIES_LIMIT}
    `;

    // ── entity_top_partners (top counterparties both directions) ────────────
    await q`
      insert into marts.entity_top_partners (entity_id, role, partner_entity_id, rank, n, total_ron, joint_ron_part, joint_ron_full)
      with agg as (
        select supplier_id as entity_id, 'supplier'::text role, authority_id as partner_entity_id,
               count(*)::int n, sum(ron_split) total_ron,
               coalesce(sum(joint_part), 0) joint_ron_part, coalesce(sum(joint_full), 0) joint_ron_full
        from pair_spend where supplier_id is not null and authority_id is not null group by supplier_id, authority_id
        union all
        select authority_id, 'authority', supplier_id,
               count(*)::int, sum(ron_split),
               coalesce(sum(joint_part), 0), coalesce(sum(joint_full), 0)
        from pair_spend where authority_id is not null and supplier_id is not null group by authority_id, supplier_id
      )
      select entity_id, role, partner_entity_id, rank, n, total_ron, joint_ron_part, joint_ron_full
      from (
        select *, row_number() over (partition by entity_id, role order by total_ron desc nulls last) rank
        from agg
      ) r
      where rank <= ${TOP_PARTNERS_PER_ENTITY}
    `;

    // ── authority_concentration (HHI + top-supplier share, split spend) ─────
    // Compute each authority's denominator once. A correlated scan of the
    // materialized supplier groups for every authority is quadratic at full size.
    await q`
      insert into marts.authority_concentration
        (authority_entity_id, distinct_suppliers, top_supplier_pct, hhi, total_ron)
      with per_supplier as (
        select authority_id, supplier_id, sum(ron_split) s_total
        from pair_spend where authority_id is not null and supplier_id is not null group by authority_id, supplier_id
      ),
      shares as (
        select authority_id, s_total,
               sum(s_total) over (partition by authority_id) a_total
        from per_supplier
      )
      select
        authority_id, count(*)::int,
        case when a_total > 0 then round(max(s_total) / a_total, 4) end,
        case when a_total > 0 then round(sum(power(s_total / nullif(a_total, 0), 2)), 4) end,
        a_total
      from shares group by authority_id, a_total
    `;

    // Headline entity counts (year null) — after entity_profile exists.
    await q`
      insert into marts.national_stats (kind, year, n, total_ron)
      select role, null, count(*)::int, null
      from marts.entity_profile group by role
    `;

    const [ns] = await q`select count(*)::int c from marts.national_stats`;
    const [st] = await q`select count(*)::int c from marts.spend_by_type`;
    const [sc] = await q`select count(*)::int c from marts.spend_by_cpv`;
    const [sct] = await q`select count(*)::int c from marts.spend_by_county`;
    const [ep] = await q`select count(*)::int c from marts.entity_profile`;
    const [te] = await q`select count(*)::int c from marts.top_entities`;
    const [tp] = await q`select count(*)::int c from marts.entity_top_partners`;
    const [ac] = await q`select count(*)::int c from marts.authority_concentration`;
    const [ctx] = await q`select count(*)::int c from marts.contract_transactions`;
    return {
      nationalStats: ns!.c as number,
      spendByType: st!.c as number,
      spendByCpv: sc!.c as number,
      spendByCounty: sct!.c as number,
      entityProfiles: ep!.c as number,
      topEntities: te!.c as number,
      topPartners: tp!.c as number,
      concentration: ac!.c as number,
      contractTransactions: ctx!.c as number,
      createdIndexes,
      firmRegistry,
      firmRegistryMs,
      spendByCountyMs,
    };
  });

  log(
    `marts rebuilt: national_stats=${report.nationalStats}, spend_by_type=${report.spendByType}, ` +
      `spend_by_cpv=${report.spendByCpv}, spend_by_county=${report.spendByCounty}, ` +
      `entity_profile=${report.entityProfiles}, top_entities=${report.topEntities}, ` +
      `top_partners=${report.topPartners}, concentration=${report.concentration}, ` +
      `contract_transactions=${report.contractTransactions}`,
  );
  log(`marts firm registry: registered_year=${report.firmRegistry.registeredYear} seat=${JSON.stringify(report.firmRegistry.seat)} ` +
    `${report.firmRegistryMs} ms, spend_by_county ${report.spendByCountyMs} ms`);
  if (report.createdIndexes.length) log(`marts: recreated missing indexes ${report.createdIndexes.join(", ")}`);
  return report;
}
