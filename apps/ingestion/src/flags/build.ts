import { countedDa, cuiCorroborated, daActivityDate, onrcIdentityBirthDate, repRoleLinksFirms, withoutNestedLoops, type DbSql } from "@seap/db";
import { DA_CPV_TYPE_PATTERN } from "@seap/domain";
import { METHODOLOGY_VERSION } from "./methodology.js";
import { assertCeilingEras, daThresholdDateSql, daThresholdKeySql } from "./thresholds.js";
import { calloffsOverCeilingSql, confirmedSingleBidAwardsSql, noCompetitionAwardsSql } from "./competition.js";
import { annex2Sql, authorityDecemberSql } from "./score.js";
import { buyerRegimeSql, entityNameSql, INHOUSE_SUPPLIER_NAME, UTILITY_SUPPLIER_NAME } from "./regime.js";
import { firstMonthCasesSql } from "./first-month.js";

/**
 * DA red-flag build (red-flags DEC-005). Truncate + recompute `core.flags` from
 * `core.direct_acquisitions`. Each rule is one SQL statement writing binary
 * flag instances with evidence. Legal ceilings come from `core.risk_thresholds`
 * (date-aware, DEC-006) joined per row on publication date, with finalization
 * fallback disclosed in evidence. The shared canonical eras start 26 May 2016,
 * 4 June 2018 and 10 September 2022. Acquisition type comes from the explicit
 * source field, falling back to recognized CPV divisions only when absent.
 * Closing values are a screening proxy; the legal test concerns estimated need.
 */
const V = METHODOLOGY_VERSION;

/*
 * rf-2026.20: the buyer's regime (regime.ts) replaces the name filters of
 * rf-2026.18, which matched "apa" inside "Zăpada" or "Apateu", "posta" in
 * the village of Poșta and every "Spitalul Clinic", and skipped the public
 * sectoral operators although Legea 99 art. 12(4) gives them the same DA
 * ceilings. A company the ceilings do not bind (private_buyer) has no
 * above-ceiling, repeated-purchase or concentration flag; an association has
 * no above-ceiling flag (its regime is not verified).
 */

const DEFAULTS: Record<string, number> = {
  // Analytical plausibility cutoff, distinct from the date-aware legal limits.
  da_max_plausible: 2_000_000,
  da_conc_top_pct: 0.6,
  da_conc_min_suppliers: 3,
  da_conc_min_total: 100_000,
  da_dep_top_pct: 0.85,
  // rf-2026.20: dependence is recorded from 70% of the firm's sales (it climbs
  // to level 1 at da_dep_top_pct) with the main institution in 2+ years.
  da_dep_floor_pct: 0.7,
  da_dep_min_years: 2,
  // rf-2026.20: the main supplier counts with 3+ DAs in 2+ years, without its
  // largest single DA; a utility or the institution's own firm is no main supplier.
  da_conc_partner_min_count: 3,
  da_conc_partner_min_years: 2,
  // rf-2026.20: above the ceiling only a strict hit, an estimate above the
  // ceiling or a closing above it with VAT (21%).
  da_above_vat_ratio: 1.21,
  // rf-2026.20: da_capacity, DA sales in a year against the turnover of that
  // year or up to two before; firms over 100M lei of turnover are exempt.
  da_cap_min_value: 100_000,
  da_cap_min_ratio: 1.5,
  da_cap_min_turnover: 10_000,
  da_cap_zero_staff_value: 500_000,
  da_cap_big_turnover: 100_000_000,
  da_dep_min_total: 250_000,
  da_dep_min_count: 5,
  da_split_min_count: 3,
  da_round_floor_pct: 0.96,
  da_year_end_share: 0.35,
  da_year_end_min_total: 100_000,
  // ── award (contract-award) thresholds ──────────────────────────────────────
  // Framework agreements carry legitimately large ceiling values, so the cap is
  // generous (1e9) — it only excludes clearly-corrupt outliers (a single 13.8B row).
  award_max_plausible: 1_000_000_000,
  award_sev_ref: 10_000_000, // value that maps to severity 1.0
  award_min_value: 100_000, // no-competition floor
  award_single_bid_min: 1_000_000, // single-bid only matters at real value
  award_conc_top_pct: 0.6,
  award_conc_min_suppliers: 3,
  award_conc_min_total: 100_000,
  award_dep_top_pct: 0.85,
  award_dep_min_auth: 2, // captive-but-active guard (short data window)
  award_dep_min_total: 500_000,
  // ── financials-based thresholds (reference.company_financials, MF bilanț) ──
  // Tiny staff, big public money: ≤5 employees winning ≥2M in a single year is
  // a shell/intermediary signal; severity saturates at 20M/year.
  fin_tiny_max_employees: 5,
  fin_tiny_min_value: 2_000_000,
  fin_tiny_sev_ref: 20_000_000,
  // Public-money reliance: over the matched years, public contracted value vs
  // the firm's entire net turnover. Ratio can legitimately exceed 1 (framework
  // ceilings, multi-year contracts) — that's why we sum across years first.
  fin_reliance_min_ratio: 0.75,
  // rf-2026.26 (owner, 3 December 2026): fin_young_reliance, a firm in its first three calendar years (the year of
  // its registration and the two after) whose direct purchases and contract shares of one year are at least
  // 250,000 lei and at least 75% of that year's turnover.
  fin_young_years: 3,
  fin_young_min_public: 250_000,
  fin_young_min_ratio: 0.75,
  fin_young_sev_ref: 1_000_000,
  fin_reliance_min_public: 1_000_000,
  fin_reliance_min_turnover: 250_000,
  // ── shared-administrator network (ONRC reps) ───────────────────────────────
  // Same person (name+birth identity) administering ≥2 supplier firms that all
  // take money from the SAME authority: concentration hidden behind sibling
  // companies (the "MARISAR constellation" pattern). Severity saturates at 5M.
  net_admin_min_firms: 2,
  net_admin_min_total: 250_000,
  net_admin_sev_ref: 5_000_000,
};

export interface FlagsReport {
  [code: string]: number;
}

async function num(sql: DbSql, key: string, fallback: number): Promise<number> {
  const rows = (await sql`
    select value_num from core.risk_thresholds where key = ${key}
    order by valid_from desc limit 1
  `) as unknown as { value_num: string }[];
  return rows[0] ? Number(rows[0].value_num) : fallback;
}

export async function runFlags(
  sql: DbSql,
  opts: { log?: (m: string) => void } = {},
): Promise<FlagsReport> {
  // Validate and build on one connection. A failed rule must not publish a
  // truncated or partly rebuilt flag population.
  return sql.begin(async (tx) => {
    await tx`set local time zone 'Europe/Bucharest'`;
    return buildFlags(tx as unknown as DbSql, opts);
  });
}

async function buildFlags(
  sql: DbSql,
  opts: { log?: (m: string) => void },
): Promise<FlagsReport> {
  const log = opts.log ?? (() => {});
  const t = async (k: string) => num(sql, k, DEFAULTS[k]!);

  const ceilingEras = await assertCeilingEras(sql);
  const daKey = daThresholdKeySql(sql, sql`da.cpv_code`, sql`da.acquisition_type`);
  const daDate = daThresholdDateSql(sql, sql`da.publication_date`, sql`da.finalization_date`);
  // rf-2026.27 (owner, 20 December 2026): an offline acquisition (an award notice, counted in the totals since
  // 17 December) is a direct acquisition in the rules that add up money: a supplier's share of an institution, an
  // institution's share of a firm, a firm's sales against its balance sheet, sibling firms at one institution, the
  // first month of a firm. There it counts in the year its notice was published (it has no finalization day).
  // The rules about a ceiling or a day keep reading the catalogue alone (da_round, da_split, da_above_ceiling,
  // da_year_end): an award notice has no declared type, no estimate and no purchase day, and by its own title it
  // is often not a new purchase at all (a call-off, an addendum, a rent, a monthly fee of a contract).
  const counted = countedDa(sql, "da");
  const activity = daActivityDate(sql, "da");
  const maxPlausible = await t("da_max_plausible");
  const awMaxPlausible = await t("award_max_plausible");
  if (maxPlausible !== 2_000_000 || awMaxPlausible !== 1_000_000_000) {
    throw new Error("Plausibility bounds differ from the canonical transaction population; update all consumers together before rebuilding flags");
  }
  const concTopPct = await t("da_conc_top_pct");
  const concMinSup = await t("da_conc_min_suppliers");
  const concMinTot = await t("da_conc_min_total");
  const depTopPct = await t("da_dep_top_pct");
  const depMinTot = await t("da_dep_min_total");
  const depMinCount = await t("da_dep_min_count");
  const splitMinN = await t("da_split_min_count");
  const roundFloor = await t("da_round_floor_pct");
  const yeShare = await t("da_year_end_share");
  const yeMinTot = await t("da_year_end_min_total");
  const depFloorPct = await t("da_dep_floor_pct");
  const depMinYears = await t("da_dep_min_years");
  const concPartnerMinN = await t("da_conc_partner_min_count");
  const concPartnerMinYears = await t("da_conc_partner_min_years");
  const aboveVat = await t("da_above_vat_ratio");
  const capMinValue = await t("da_cap_min_value");
  const capMinRatio = await t("da_cap_min_ratio");
  const capMinTurnover = await t("da_cap_min_turnover");
  const capZeroStaffValue = await t("da_cap_zero_staff_value");
  const capBigTurnover = await t("da_cap_big_turnover");
  log(
    `thresholds: ceilings=date-aware (${ceilingEras} era rows) concTop=${concTopPct} ` +
      `depTop=${depTopPct} depMin=${depMinTot}/${depMinCount} splitN=${splitMinN} roundFloor=${roundFloor} yeShare=${yeShare}`,
  );

  await sql`truncate core.flags`;
  // The regime of every buying institution, for the rules below (regime.ts).
  // A caller may run the rules twice in one transaction (fixtures do); the table is rebuilt each time.
  await sql`drop table if exists pg_temp.buyer_regime`;
  await sql`create temp table buyer_regime on commit drop as ${buyerRegimeSql(sql)}`;
  await sql`create index on buyer_regime (eid)`;
  const regime = await sql`select regime, count(*)::int c from buyer_regime group by 1 order by 1`;
  log(`buyer regimes: ${regime.map((r) => `${r["regime"]}=${r["c"]}`).join(" ")}`);
  const privateBuyer = (col: ReturnType<DbSql>) =>
    sql`exists (select 1 from buyer_regime br where br.eid = ${col} and br.regime = 'private_buyer')`;

  // da_rapid ("Finalizare rapidă") was RETIRED in rf-2026.18 (owner decision,
  // 1 November 2026): it marked 11.5% of all DAs and 87.5% of institutions,
  // with no legal basis. Its "Interval" column (gap_minutes) went with it; the
  // publication and finalization times stay on every record's page.

  // da_estimate_match was DROPPED after calibration: closing == estimate holds
  // for ~96% of DAs (the catalog-price process norm), so it carries no signal.

  // ── da_round: closing just under the applicable ceiling (per DA) ─────────
  await sql`
    insert into core.flags (subject_type, subject_id, flag_code, period, triggered, severity, evidence, methodology_version)
    select 'da', id, 'da_round', to_char(finalization_date,'YYYY'), true,
      least(1, closing_value / ceil),
      jsonb_build_object('closing', closing_value, 'ceiling', ceil, 'type', typ,
        'threshold_date', threshold_date, 'date_basis', date_basis, 'type_basis', type_basis,
        'threshold_law', threshold_law), ${V}
    from (
      select da.id, da.finalization_date, da.closing_value,
        th.value_num::numeric as ceil,
        th.key as typ, ${daDate} threshold_date, th.note threshold_law,
        case when da.publication_date is null then 'finalization_fallback' else 'publication' end date_basis,
        case when nullif(btrim(da.acquisition_type), '') is null then 'cpv_inference' else 'source_type' end type_basis
      from core.direct_acquisitions da
      join core.risk_thresholds th
        on th.key = ${daKey}
       and (th.valid_from at time zone 'UTC')::date <= ${daDate}
       and (th.valid_to is null or (th.valid_to at time zone 'UTC')::date > ${daDate})
      where da.state = 'Oferta acceptata'
        and da.closing_value is not null and da.closing_value > 0
        and da.closing_value <= ${maxPlausible}
        and da.finalization_date is not null
    ) d
    where closing_value >= ${roundFloor}::float8 * ceil and closing_value < ceil
  `;

  // ── da_split: sub-ceiling DAs from a pair summing past ceiling (per pair) ─
  await sql`
    insert into core.flags (subject_type, subject_id, partner_id, flag_code, period, triggered, severity, evidence, methodology_version)
    with da as (
      select da.authority_entity_id a, da.supplier_entity_id s, da.sicap_da_id,
        extract(year from da.finalization_date)::int y, da.closing_value cv,
        left(btrim(da.cpv_code), 4) cpv_class, th.key typ, th.value_num::numeric ceil,
        da.publication_date is null date_fallback,
        nullif(btrim(da.acquisition_type), '') is null type_inferred
      from core.direct_acquisitions da
      join core.risk_thresholds th
        on th.key = ${daKey}
       and (th.valid_from at time zone 'UTC')::date <= ${daDate}
       and (th.valid_to is null or (th.valid_to at time zone 'UTC')::date > ${daDate})
      where da.state = 'Oferta acceptata'
        and da.authority_entity_id is not null and da.supplier_entity_id is not null
        and da.supplier_entity_id <> da.authority_entity_id -- not a supplier (audit F12)
        and da.closing_value > 0 and da.closing_value <= ${maxPlausible}
        and da.finalization_date is not null
        and btrim(da.cpv_code) ~ ${DA_CPV_TYPE_PATTERN}
        and not ${privateBuyer(sql`da.authority_entity_id`)}
    ),
    g as (
      select a, s, y, cpv_class, typ, count(*) n, sum(cv) total, max(ceil) ceil,
        jsonb_agg(sicap_da_id::text order by sicap_da_id) source_ids,
        count(*) filter (where date_fallback) date_fallback_count,
        count(*) filter (where type_inferred) type_inferred_count
      from da where cv < ceil
      group by a, s, y, cpv_class, typ
      having count(*) >= ${splitMinN} and sum(cv) > max(ceil)
    )
    select 'pair', a, s, 'da_split', y::text, true,
      least(1, (total / ceil) / 3),
      jsonb_build_object('year', y, 'count', n, 'total', total, 'ceiling', ceil,
        'cpv_class', cpv_class, 'type', typ, 'source_ids', source_ids,
        'date_fallback_count', date_fallback_count, 'type_inferred_count', type_inferred_count), ${V}
    from g
  `;

  // ── da_concentration: one supplier captures an authority (per authority) ─
  // rf-2026.20: the main supplier's share without its largest single DA (one
  // big purchase is not a relationship), with 3+ DAs in 2+ years; a utility
  // or the institution's own firm (in-house) is nobody's main supplier, and a
  // company the ceilings do not bind has no concentration flag.
  await sql`
    insert into core.flags (subject_type, subject_id, partner_id, flag_code, period, triggered, severity, evidence, methodology_version)
    with per as (
      select authority_entity_id a, supplier_entity_id s, sum(closing_value) st, count(*) n, max(closing_value) mx,
        count(distinct extract(year from ${activity})) yrs
      from core.direct_acquisitions da
      where ${counted}
        and authority_entity_id is not null and supplier_entity_id is not null
        and supplier_entity_id <> authority_entity_id -- not a supplier (audit F12)
        and closing_value > 0 and closing_value <= ${maxPlausible}
      group by a, s
    ),
    agg as (
      select a, sum(st) total, count(*) suppliers, sum(power(st,2)) sumsq
      from per group by a
    ),
    top as (select distinct on (a) a, s, st, n, mx, yrs from per order by a, st desc, s),
    c as (
      select t.*, agg.total, agg.suppliers, agg.sumsq, (t.st - t.mx) / greatest(agg.total - t.mx, 1) adj
      from top t join agg using (a)
      join core.entities es on es.id = t.s
      where agg.total >= ${concMinTot} and agg.suppliers >= ${concMinSup}
        and t.n >= ${concPartnerMinN} and t.yrs >= ${concPartnerMinYears}
        and ${entityNameSql(sql, "es")} !~ ${UTILITY_SUPPLIER_NAME}
        and ${entityNameSql(sql, "es")} !~ ${INHOUSE_SUPPLIER_NAME}
        and not ${privateBuyer(sql`t.a`)}
    )
    select 'authority', a, s, 'da_concentration', 'all', true,
      least(1, adj),
      jsonb_build_object('total', total, 'suppliers', suppliers,
        'top_supplier', s, 'top_supplier_pct', round(st/nullif(total,0),4),
        'adjusted_pct', round(adj::numeric,4), 'largest_da', mx, 'top_supplier_count', n, 'top_supplier_years', yrs,
        'hhi', round(sumsq/nullif(power(total,2),0),4)), ${V}
    from c
    where adj >= ${concTopPct}
  `;

  // ── da_dependence: supplier lives off one authority (per supplier) ───────
  // rf-2026.18: the main institution (ties: the smaller id) must have at least
  // da_dep_min_count of the firm's DAs, so one-off sellers do not read as
  // dependent. rf-2026.20: recorded from 70% of the firm's sales, in 2+ years;
  // not the institution's own firm (in-house, Legea 98 art. 31).
  await sql`
    insert into core.flags (subject_type, subject_id, partner_id, flag_code, period, triggered, severity, evidence, methodology_version)
    with per as (
      select supplier_entity_id s, authority_entity_id a, sum(closing_value) st, count(*) n,
        count(distinct extract(year from ${activity})) yrs
      from core.direct_acquisitions da
      where ${counted}
        and authority_entity_id is not null and supplier_entity_id is not null
        and supplier_entity_id <> authority_entity_id -- not a supplier (audit F12)
        and closing_value > 0 and closing_value <= ${maxPlausible}
      group by s, a
    ),
    agg as (select s, sum(st) total, count(*) authorities from per group by s),
    auth as (select a, sum(st) total from per group by a),
    main as (select distinct on (s) s, a, st, n, yrs from per order by s, st desc, a)
    select 'supplier', m.s, m.a, 'da_dependence', 'all', true,
      least(1, m.st / nullif(agg.total,0)),
      jsonb_build_object('total', agg.total, 'authorities', agg.authorities,
        'top_authority_pct', round(m.st/nullif(agg.total,0),4), 'top_authority', m.a, 'top_authority_count', m.n,
        'top_authority_years', m.yrs, 'authority_share', round(m.st/nullif(au.total,0),4)), ${V}
    from main m join agg using (s) join auth au on au.a = m.a
    join core.entities es on es.id = m.s
    where agg.total >= ${depMinTot} and m.st/nullif(agg.total,0) >= ${depFloorPct}
      and m.n >= ${depMinCount} and m.yrs >= ${depMinYears}
      and ${entityNameSql(sql, "es")} !~ ${INHOUSE_SUPPLIER_NAME}
  `;

  // ── da_year_end: December spend spike (per authority-year) ────────────────
  // Only calendar years the DA archive covers from 1 January to 31 December
  // (audit F20): the archive starts on 2 April 2018, and the current year has
  // no December yet, so a partial year would inflate or hide December's share.
  // The span is the same first/last finalization day as marts.data_coverage.
  // rf-2026.18: December is compared with institutions of the same kind in the
  // same year: flagged at max(their 95th percentile, da_year_end_share), so a
  // school's December is judged against schools (score.ts, authorityDecemberSql).
  await sql`
    insert into core.flags (subject_type, subject_id, flag_code, period, triggered, severity, evidence, methodology_version)
    select 'authority', a, 'da_year_end', y::text, true,
      least(1, share),
      jsonb_build_object('year', y, 'total', tot, 'december', dec,
        'december_pct', round(share::numeric, 4), 'kind', kind,
        'peer_p95', round(p95::numeric, 4), 'threshold', round(threshold::numeric, 4)), ${V}
    from (${authorityDecemberSql(sql, { maxPlausible, minTotal: yeMinTot, shareFloor: yeShare })}) d
    where flagged
  `;

  // ── da_above_ceiling: a DA recorded above the legal ceiling (per DA) ──────
  // rf-2026.18, the review's safe scope only, so a named institution is never
  // wrongly accused: not an exact Annex 2 CPV (own procedure, art. 111), not
  // CPV 33 (central purchasing cannot be seen), not 26.02–14.05.2020 (COVID
  // onset), not the state supplier Unifarm, more than 1.1× the ceiling, not
  // goods/services that a works ceiling would cover (≥ 90% of it, or
  // building-like CPVs 44, 71, 34, 31, 39 under it), and the closing at most
  // twice the estimate. rf-2026.20: only a buyer the ceilings bind (classic
  // regime, public sectoral operators included), and only a strict hit: the
  // estimate (what art. 7(5) tests) above the ceiling, or a closing above the
  // ceiling even with VAT (da_above_vat_ratio).
  await sql`
    insert into core.flags (subject_type, subject_id, flag_code, period, triggered, severity, evidence, methodology_version)
    select 'da', id, 'da_above_ceiling', to_char(finalization_date, 'YYYY'), true,
      least(1, (closing_value / ceil - 1) / 2),
      jsonb_build_object('closing', closing_value, 'ceiling', ceil, 'ratio', round(closing_value / ceil, 4), 'type', typ,
        'works_ceiling', works_ceil, 'threshold_date', threshold_date, 'threshold_law', threshold_law,
        'estimate', est, 'basis', case when coalesce(est, 0) > ceil then 'estimate' else 'vat' end), ${V}
    from (
      select da.id, da.finalization_date, da.closing_value, btrim(da.cpv_code) cpv, da.estimated_value_ron est,
        th.value_num::numeric ceil, th.key typ, tw.value_num::numeric works_ceil, ${daDate} threshold_date, th.note threshold_law,
        es.name_normalized supplier
      from core.direct_acquisitions da
      join core.risk_thresholds th
        on th.key = ${daKey}
       and (th.valid_from at time zone 'UTC')::date <= ${daDate}
       and (th.valid_to is null or (th.valid_to at time zone 'UTC')::date > ${daDate})
      join core.risk_thresholds tw
        on tw.key = 'da_ceiling_works'
       and (tw.valid_from at time zone 'UTC')::date <= ${daDate}
       and (tw.valid_to is null or (tw.valid_to at time zone 'UTC')::date > ${daDate})
      join buyer_regime br on br.eid = da.authority_entity_id and br.regime = 'classic'
      join core.entities es on es.id = da.supplier_entity_id
      where da.state = 'Oferta acceptata'
        and da.closing_value > 0 and da.closing_value <= ${maxPlausible}
        and da.finalization_date is not null
        and da.supplier_entity_id <> da.authority_entity_id
        and da.closing_value > 1.1 * th.value_num
    ) d
    -- A buyer or supplier without a normalized name is left out (unknown status).
    where not ${annex2Sql(sql, sql`d.cpv`)} and left(d.cpv, 2) <> '33'
      and d.supplier !~ 'unifarm'
      and not (d.threshold_date between date '2020-02-26' and date '2020-05-14')
      and not (d.typ = 'da_ceiling_goods_services' and d.closing_value >= 0.9 * d.works_ceil and d.closing_value <= d.works_ceil)
      and not (d.typ = 'da_ceiling_goods_services' and d.closing_value <= d.works_ceil and left(d.cpv, 2) in ('44', '71', '34', '31', '39'))
      -- Without an estimate the entry-error guard cannot judge: the hit stays.
      and not (coalesce(d.est, 0) > 0 and d.closing_value > 2 * d.est)
      and (coalesce(d.est, 0) > d.ceil or d.closing_value > ${aboveVat}::float8 * d.ceil)
  `;

  // ── da_capacity: DA sales beyond the firm's size (per supplier-year) ─────
  // rf-2026.20 (owner decisions of 3 November 2026): DA sales in a year against
  // the firm's net turnover, through a corroborated CUI only (audit F03).
  // rf-2026.22 (owner decision S3 of 5 November 2026): only the balance sheet
  // of the same year — against an older one only 23% of the 2019–2025 hits
  // held (DA sales are part of the same year's turnover), so a year without
  // its balance sheet (the current one) is not judged; "young" is the first
  // two years since the ONRC registration, not since the first balance sheet
  // in the archive (audit B1: every firm was "young" in 2018). Recorded from
  // 1.5× the turnover, when the turnover is implausibly small (< 10,000 lei)
  // next to the sales, or for a year with no employees and 500,000 lei of DAs.
  // A firm that ever reported 100M lei of turnover is exempt.
  await sql`
    insert into core.flags (subject_type, subject_id, flag_code, period, triggered, severity, evidence, methodology_version)
    with dy as (
      select supplier_entity_id s, extract(year from ${activity})::int y, sum(closing_value) v, count(*) n
      from core.direct_acquisitions da
      where ${counted}
        and supplier_entity_id is not null and ${activity} is not null
        and supplier_entity_id is distinct from authority_entity_id -- not a supplier (audit F12)
        and closing_value > 0 and closing_value <= ${maxPlausible}
      group by 1, 2
      having sum(closing_value) >= ${capMinValue}
    ),
    firms as (
      select e.id s, e.cui_canonical cui
      from core.entities e
      where e.id in (select s from dy) and ${cuiCorroborated(sql, 'e')}
    ),
    fin as (
      select f.s, cf.year y, cf.net_turnover ca, cf.employees
      from firms f join reference.company_financials cf on cf.cui = f.cui
    ),
    firm as (select s, max(ca) max_ca from fin group by s),
    reg as (
      select entity_id s, registered_year from marts.entity_profile
      where role = 'supplier' and registered_year is not null and entity_id in (select s from dy)
    ),
    -- The balance sheet of the DA year, with a turnover (one row per supplier-year).
    m as (
      select distinct on (dy.s, dy.y) dy.s, dy.y, dy.v, dy.n, f.y turnover_year, f.ca, f.employees, reg.registered_year
      from dy
      join firm using (s)
      join fin f on f.s = dy.s and f.y = dy.y and f.ca is not null
      left join reg on reg.s = dy.s
      where coalesce(firm.max_ca, 0) <= ${capBigTurnover}
      order by dy.s, dy.y, f.ca desc nulls last
    ),
    r as (
      select m.*, case when ca > 0 then v / greatest(ca, ${capMinTurnover}) end ratio,
        ca > 0 and ca < ${capMinTurnover} implausible,
        coalesce(registered_year >= y - 1, false) young,
        coalesce(employees, -1) = 0 and v >= ${capZeroStaffValue} zero_staff
      from m
    )
    select 'supplier', s, 'da_capacity', y::text, true,
      least(1, coalesce(ratio, 0) / 10),
      jsonb_build_object('year', y, 'da_value', v, 'da_count', n, 'turnover', ca, 'turnover_year', turnover_year,
        'employees', employees, 'ratio', round(ratio::numeric, 2), 'implausible', implausible, 'young', young,
        'zero_staff', zero_staff), ${V}
    from r
    where (ca > 0 and (implausible or ratio >= ${capMinRatio})) or zero_staff
  `;

  // ── da_first_month / da_first_month_buyer: direct awards in a firm's first 30 days (informative) ──
  // rf-2026.24 (owner, 13 November 2026; first-month.ts): the firm's side, and its reverse on each institution
  // that alone reaches the sum. Only the institutions the direct-award rules bind count. On a register imported
  // before the registration day was kept (marts.entity_profile.registered_on all null) the rule finds nothing.
  await sql`
    insert into core.flags (subject_type, subject_id, partner_id, flag_code, period, triggered, severity, evidence, methodology_version)
    select c.side, c.subject_id, c.partner_id,
      case c.side when 'supplier' then 'da_first_month' else 'da_first_month_buyer' end,
      c.period, true, c.severity, c.evidence, ${V}
    from (${firstMonthCasesSql(sql, { maxPlausible, buyers: sql`select eid from buyer_regime where regime = 'classic'` })}) c
  `;

  // ══ Procedure flags ═══════════════════════════════════════════════════════
  // The two notice-level rules retain their explicitly scoped notice evidence.
  // Entity comparisons use canonical contract allocations, with framework
  // deduplication and consortium rounding already applied by runMarts.
  const awSevRef = await t("award_sev_ref");
  const awMinValue = await t("award_min_value");
  const awSingleBidMin = await t("award_single_bid_min");
  const awConcTopPct = await t("award_conc_top_pct");
  const awConcMinSup = await t("award_conc_min_suppliers");
  const awConcMinTot = await t("award_conc_min_total");
  const awDepTopPct = await t("award_dep_top_pct");
  const awDepMinAuth = await t("award_dep_min_auth");
  const awDepMinTot = await t("award_dep_min_total");

  // ── award_no_competition: negotiation without prior publication (per award) ─
  await sql`
    insert into core.flags (subject_type, subject_id, flag_code, period, triggered, severity, evidence, methodology_version)
    ${noCompetitionAwardsSql(sql, { minValue: awMinValue, maxValue: awMaxPlausible, severityReference: awSevRef })}
  `;

  // One confirmed lot/contract is enough to flag the notice for review; it does
  // not establish that every lot in the notice received one tender. Inherit the
  // same vetted TED mapping as the query builder and preserve its source IDs.
  await sql`
    insert into core.flags (subject_type, subject_id, flag_code, period, triggered, severity, evidence, methodology_version)
    ${confirmedSingleBidAwardsSql(sql, { minValue: awSingleBidMin, maxValue: awMaxPlausible, severityReference: awSevRef })}
  `;

  // ── award_calloffs_over_ceiling: declared call-offs over their framework (per award notice; informative) ──
  // Hash joins, as the totals' cap in runMarts (the planner misreads the contract kind; withoutNestedLoops).
  await withoutNestedLoops(sql, () => sql`
    insert into core.flags (subject_type, subject_id, flag_code, period, triggered, severity, evidence, methodology_version)
    ${calloffsOverCeilingSql(sql, { severityReference: awSevRef })}
  `);

  // ── award_concentration: one winner captures an authority (per authority) ───
  await sql`
    insert into core.flags (subject_type, subject_id, flag_code, period, triggered, severity, evidence, methodology_version)
    with per as (
      select authority_id auth, supplier_id winner, sum(closing_value) st
      from marts.contract_transactions
      where closing_value > 0 and authority_id is not null and supplier_id is not null
      group by authority_id, supplier_id
    ),
    agg as (select auth, sum(st) total, count(*) nsup, max(st) top, sum(power(st,2)) sq from per group by auth)
    select 'authority', auth, 'award_concentration', 'all', true,
      least(1, top / nullif(total,0)),
      jsonb_build_object('total', total, 'winners', nsup,
        'top_winner_pct', round(top/nullif(total,0),4),
        'hhi', round(sq/nullif(power(total,2),0),4)), ${V}
    from agg
    where total >= ${awConcMinTot}::numeric and nsup >= ${awConcMinSup}::int
      and top/nullif(total,0) >= ${awConcTopPct}::float8
  `;

  // ── award_dependence: winner lives off one authority, but active (per supplier)
  await sql`
    insert into core.flags (subject_type, subject_id, flag_code, period, triggered, severity, evidence, methodology_version)
    with per as (
      select supplier_id winner, authority_id auth, sum(closing_value) st
      from marts.contract_transactions
      where closing_value > 0 and authority_id is not null and supplier_id is not null
      group by supplier_id, authority_id
    ),
    agg as (select winner, sum(st) total, count(*) nauth, max(st) top from per group by winner)
    select 'supplier', winner, 'award_dependence', 'all', true,
      least(1, top / nullif(total,0)),
      jsonb_build_object('total', total, 'authorities', nauth,
        'top_authority_pct', round(top/nullif(total,0),4)), ${V}
    from agg
    where total >= ${awDepMinTot}::numeric and nauth >= ${awDepMinAuth}::int
      and top/nullif(total,0) >= ${awDepTopPct}::float8
  `;

  // ── financials-based flags (MF bilanț via reference.company_financials) ────
  const finTinyMaxEmpl = await t("fin_tiny_max_employees");
  const finTinyMinVal = await t("fin_tiny_min_value");
  const finTinySevRef = await t("fin_tiny_sev_ref");
  const finRelMinRatio = await t("fin_reliance_min_ratio");
  const finRelMinPublic = await t("fin_reliance_min_public");
  const finRelMinTurnover = await t("fin_reliance_min_turnover");

  // Recorded commitments per supplier and contract/DA year. Contract shares
  // come from the same source population as entity totals. Only years with a
  // matching balance-sheet filing enter a financial comparison.
  const pubYearCte = sql`
    pub as (
      select supplier_entity_id eid, extract(year from ${activity})::int y,
             sum(closing_value) val
      from core.direct_acquisitions da
      where ${counted}
        and supplier_entity_id is not null and ${activity} is not null
        and supplier_entity_id is distinct from authority_entity_id -- not a supplier (audit F12)
        and closing_value is not null and closing_value > 0
        and closing_value <= ${maxPlausible}::numeric
      group by 1, 2
      union all
      select supplier_id, left(finalization_date, 4)::int, sum(closing_value)
      from marts.contract_transactions
      where closing_value > 0 and supplier_id is not null and finalization_date is not null
      group by 1, 2
    ),
    tot as (select eid, y, sum(val) val from pub group by 1, 2),
    fin as (
      -- corroborated CUI only: never another firm's balance sheet (audit F03)
      select e.id eid, cf.year y, cf.employees, cf.net_turnover
      from core.entities e
      join reference.company_financials cf on cf.cui = e.cui_canonical
      where ${cuiCorroborated(sql, 'e')}
    )
  `;

  // ── fin_tiny_staff: ≤N employees, ≥X lei public money in that year ─────────
  await sql`
    insert into core.flags (subject_type, subject_id, flag_code, period, triggered, severity, evidence, methodology_version)
    with ${pubYearCte}
    select 'supplier', t.eid, 'fin_tiny_staff', t.y::text, true,
      least(1, t.val / ${finTinySevRef}::numeric),
      jsonb_build_object('year', t.y, 'employees', f.employees, 'total', t.val,
        'per_employee', round(t.val / greatest(f.employees, 1))), ${V}
    from tot t
    join fin f on f.eid = t.eid and f.y = t.y
    where f.employees is not null and f.employees <= ${finTinyMaxEmpl}::int
      and t.val >= ${finTinyMinVal}::numeric
  `;

  // ── fin_public_reliance: firm's turnover is (almost) all public money ──────
  // Summed over the matched years so multi-year contracts don't distort a
  // single year's ratio.
  await sql`
    insert into core.flags (subject_type, subject_id, flag_code, period, triggered, severity, evidence, methodology_version)
    with ${pubYearCte},
    rel as (
      select t.eid, sum(t.val) pub_total, sum(f.net_turnover) rev_total, count(*) yrs
      from tot t
      join fin f on f.eid = t.eid and f.y = t.y
      where f.net_turnover is not null and f.net_turnover > 0
      group by t.eid
    )
    select 'supplier', eid, 'fin_public_reliance', 'all', true,
      least(1, pub_total / nullif(rev_total, 0)),
      jsonb_build_object('public_total', pub_total, 'revenue_total', rev_total,
        'ratio', round(pub_total / nullif(rev_total, 0), 4), 'years', yrs), ${V}
    from rel
    where rev_total >= ${finRelMinTurnover}::numeric
      and pub_total >= ${finRelMinPublic}::numeric
      and pub_total / rev_total >= ${finRelMinRatio}::float8
  `;

  // ── fin_young_reliance: in its first years, most of the turnover contracted with the state ──
  // rf-2026.26 (owner decisions of 3 December 2026): per supplier-year, both channels, against the balance sheet
  // of the same year through a corroborated CUI (as da_capacity: a year without its balance sheet is not judged,
  // so a year's cases appear when the firms file, the summer after). The age is in calendar years from the oldest
  // ONRC registration of the CUI (marts.entity_profile.registered_year); a foreign firm has none.
  const youngYears = await t("fin_young_years");
  const youngMinPublic = await t("fin_young_min_public");
  const youngMinRatio = await t("fin_young_min_ratio");
  const youngSevRef = await t("fin_young_sev_ref");
  await sql`
    insert into core.flags (subject_type, subject_id, flag_code, period, triggered, severity, evidence, methodology_version)
    with ${pubYearCte},
    reg as (
      select entity_id eid, registered_year from marts.entity_profile
      where role = 'supplier' and registered_year is not null
    ),
    y as (
      select distinct on (t.eid, t.y) t.eid, t.y, t.val, f.net_turnover ca, f.employees, reg.registered_year
      from tot t
      join reg on reg.eid = t.eid and t.y between reg.registered_year and reg.registered_year + ${youngYears}::int - 1
      join fin f on f.eid = t.eid and f.y = t.y and f.net_turnover > 0
      where t.val >= ${youngMinPublic}::numeric and t.val / f.net_turnover >= ${youngMinRatio}::float8
      order by t.eid, t.y, f.net_turnover desc
    )
    select 'supplier', y.eid, 'fin_young_reliance', y.y::text, true,
      least(1, y.val / ${youngSevRef}::numeric),
      jsonb_build_object('year', y.y, 'public_total', y.val, 'da_total', d.v, 'da_count', d.n, 'turnover', y.ca,
        'ratio', round((y.val / y.ca)::numeric, 4), 'registered_year', y.registered_year,
        'firm_year', y.y - y.registered_year + 1, 'employees', y.employees), ${V}
    from y
    cross join lateral (
      select coalesce(sum(da.closing_value), 0) v, count(*)::int n
      from core.direct_acquisitions da
      where da.supplier_entity_id = y.eid and ${counted}
        and da.supplier_entity_id is distinct from da.authority_entity_id
        and da.closing_value > 0 and da.closing_value <= ${maxPlausible}::numeric
        and ${activity} is not null and extract(year from ${activity})::int = y.y
    ) d
  `;

  // ── net_shared_admin: sibling firms of one person milking one authority ────
  const netMinFirms = await t("net_admin_min_firms");
  const netMinTotal = await t("net_admin_min_total");
  const netSevRef = await t("net_admin_sev_ref");
  await sql`
    insert into core.flags (subject_type, subject_id, partner_id, flag_code, period, triggered, severity, evidence, methodology_version)
    with reps as (
      -- person (solid identity only) → their firms that exist as entities,
      -- with every ONRC role they hold there (shown in the evidence). The
      -- signal says "reprezentant legal comun": a firm counts only through a
      -- role that represents it. A supervisory-board seat (rf-2026.10) and
      -- insolvency or liquidation roles (rf-2026.16) do not link the firms
      -- (audit F31, repRoleLinksFirms in @seap/db).
      -- A placeholder (1910-01-01, 1910-10-10) or implausible birth date is
      -- no identity: namesakes would share the key (audit F37, rf-2026.13).
      select r.person_key, max(r.person_name) pname,
             max(extract(year from r.birth_date))::int pby, e.id sid,
             coalesce(array_agg(distinct r.calitate order by r.calitate)
               filter (where r.calitate is not null), '{}') roles
      from reference.company_reps r
      join core.entities e on e.cui_canonical = r.cui
      where ${onrcIdentityBirthDate(sql, 'r')}
        and ${cuiCorroborated(sql, 'e')}
      group by r.person_key, e.id
      having bool_or(${repRoleLinksFirms(sql, 'r')})
    ),
    pair as (
      -- recorded value per (supplier, authority): DAs + canonical contract shares
      select supplier_entity_id sid, authority_entity_id aid, sum(closing_value) v
      from core.direct_acquisitions da
      where ${counted}
        and supplier_entity_id is not null and authority_entity_id is not null
        and supplier_entity_id <> authority_entity_id -- not a supplier (audit F12)
        and closing_value > 0 and closing_value <= ${maxPlausible}::numeric
      group by 1, 2
      union all
      select supplier_id, authority_id, sum(closing_value)
      from marts.contract_transactions
      where closing_value > 0 and supplier_id is not null and authority_id is not null
      group by 1, 2
    ),
    pp as (select sid, aid, sum(v) v from pair group by 1, 2),
    g as (
      select rp.person_key, max(rp.pname) pname, max(rp.pby) pby, pp.aid,
             count(distinct pp.sid) nf, sum(pp.v) total,
             array_agg(distinct pp.sid) sids
      from reps rp
      join pp on pp.sid = rp.sid
      group by rp.person_key, pp.aid
      having count(distinct pp.sid) >= ${netMinFirms}::int
         and sum(pp.v) >= ${netMinTotal}::numeric
    )
    select 'supplier', s.sid, g.aid, 'net_shared_admin', 'all', true,
      least(1, g.total / ${netSevRef}::numeric),
      jsonb_build_object('person', g.pname, 'birth_year', g.pby,
        'authority_id', g.aid, 'authority', a.name_display,
        'n_firms', g.nf, 'combined', g.total,
        -- the person's ONRC role(s) at this firm (calitate), audit F31
        'roles', to_jsonb(rs.roles)), ${V}
    from g
    cross join lateral unnest(g.sids) s(sid)
    join reps rs on rs.person_key = g.person_key and rs.sid = s.sid
    left join core.entities a on a.id = g.aid
  `;

  const rows = (await sql`
    select flag_code, count(*)::int c from core.flags group by flag_code order by flag_code
  `) as unknown as { flag_code: string; c: number }[];
  const report: FlagsReport = {};
  for (const r of rows) report[r.flag_code] = r.c;
  return report;
}
