import type { DbSql } from './client.js';
type Query = DbSql | Parameters<Parameters<DbSql['begin']>[1]>[0];
/** contract-reporting-5 (8 November 2026): call-offs declared over their framework count scaled to its ceiling (calloff-ceiling.ts). */
/** contract-reporting-6 (19 November 2026): a contract above CONTRACT_VALUE_CAP_RON is counted unless its notice
 * contradicts the value or an administrator excluded it (contract-value-review.ts); until then the cap kept all out. */
/** contract-reporting-7 (26 November 2026): an administrator can exclude a contract of any size as a probable error of
 * its value; it stays listed, marked, and out of every total (contract-value-review.ts, migration 0116). */
/** contract-reporting-8 (27 November 2026): a publication without a source type that its own notice's total leaves out,
 * beside call-offs, is the framework those call-offs were ordered under, not a contract (buildNoticeFrameworks). */
/** contract-reporting-9 (23 December 2026): the same reading for a notice whose call-offs carry no mark either: the
 * publications its total leaves out, named by the order and the size of each lot's publications and confirmed by the
 * notice's offers, are the frameworks (buildNoticeFrameworks, rule 'notice_others'). */
export const CONTRACT_REPORTING_VERSION = 'contract-reporting-9';

/** Source amounts never change. These predicates only select contributions to
 * statistics. SEAP sometimes encodes addenda as type 3: text takes precedence.
 * An addendum is NOT a new order and its amount need not be the increment. */
export function contractIsAmendment(q: Query, alias = 'c') {
  return q`(coalesce(${q(alias)}.contract_no,'') ~* '(^|[^[:alnum:]])act[ ._-]+ad(i[țţt]ional)?([^[:alnum:]]|$)'
    or coalesce(${q(alias)}.title,'') ~* '^\\s*act[ ._-]+ad(i[țţt]ional)?([^[:alnum:]]|$)'
    or coalesce(${q(alias)}.contract_no,'') ~* '^aa[ ._-]+(nr[ .]|[0-9])')`;
}

/** 1=contract, 2=framework, 3=call-off. Unknown source codes are not guessed.
 * Legacy title inference is explicit fallback only when the source has no type.
 * SEAP spells the framework phrase many ways ('Acord – cadru', 'ACORD  CADRU',
 * 'Acord -cadru'): any run of non-alphanumerics may separate the two words. */
export function contractKind(q: Query, alias = 'c') { return kindOf(q, alias, true); }

/** The kind by the source's type and the title alone, without the last run's reading of the notices
 * (marts.contract_notice_frameworks). The identity snapshot keeps it (its `eligible` is part of the hashes, like the
 * plain value cap), the call-off ceilings keep it, and buildNoticeFrameworks starts from it. */
export function contractKindBySource(q: Query, alias = 'c') { return kindOf(q, alias, false); }

function kindOf(q: Query, alias: string, byNotice: boolean) {
  // Only a publication the title rule would call a contract is looked up; the list is read once per statement.
  const legacyContract = byNotice
    ? q`case when ${q(alias)}.id in (select nf.contract_id from marts.contract_notice_frameworks nf) then 'framework' else 'contract' end`
    : q`'contract'`;
  return q`case
    when (${q(alias)}.contract_type_raw_id is not null or ${q(alias)}.source_contract_type is not null)
      and ${q(alias)}.contract_type_raw_id is distinct from ${q(alias)}.raw_id then 'review'
    when ${contractIsAmendment(q, alias)} then 'amendment'
    else case coalesce(${q(alias)}.source_contract_type::text,'legacy')
      when '2' then case when coalesce(${q(alias)}.title,'') ~* '^\\s*contract[[:space:]]+sub(s(ecvent)?|secvent)([[:space:].]|$)' then 'review' else 'framework' end
      when '3' then case when coalesce(${q(alias)}.title,'') ~* '^\\s*acord[^[:alnum:]]*cadru' then 'review' else 'calloff' end
      when '1' then case when coalesce(${q(alias)}.title,'') ~* '^\\s*acord[^[:alnum:]]*cadru' then 'review' else 'contract' end
      when 'legacy' then case
        when coalesce(${q(alias)}.title,'') ~* 'subsecvent|contract[[:space:]]+subs([[:space:].]|$)' then 'calloff'
        when coalesce(${q(alias)}.title,'') ~* 'acord[^[:alnum:]]*cadru' then 'framework'
        else ${legacyContract} end
      else 'review' end end`;
}

/**
 * Why a publication is under review (contractKind = 'review'), for the words a list or a page says beside it (owner,
 * 6 December 2026: „tip de contract neclar” did not say what was unclear). The same tests as kindOf, in its order:
 *   'stale'              the type was read from another archived copy than the publication's own
 *   'contract_framework' SEAP's type says contract, the title begins „Acord cadru”
 *   'calloff_framework'  SEAP's type says call-off, the title begins „Acord cadru”
 *   'framework_calloff'  SEAP's type says framework, the title begins „Contract subsecvent”
 *   'unknown'            a type code the source has not used before
 * Null for a publication that is not under review.
 */
export const CONTRACT_REVIEW_REASONS = ['stale', 'contract_framework', 'calloff_framework', 'framework_calloff', 'unknown'] as const;
export type ContractReviewReason = typeof CONTRACT_REVIEW_REASONS[number];
export function contractReviewReason(q: Query, alias = 'c') {
  return q`case
    when ${kindOf(q, alias, false)} <> 'review' then null
    when (${q(alias)}.contract_type_raw_id is not null or ${q(alias)}.source_contract_type is not null)
      and ${q(alias)}.contract_type_raw_id is distinct from ${q(alias)}.raw_id then 'stale'
    when ${q(alias)}.source_contract_type = 1 then 'contract_framework'
    when ${q(alias)}.source_contract_type = 3 then 'calloff_framework'
    when ${q(alias)}.source_contract_type = 2 then 'framework_calloff'
    else 'unknown' end`;
}

/** A notice's total may differ from the sum of its call-offs by this share and still be „the call-offs alone”. */
export const NOTICE_FRAMEWORK_TOLERANCE = 0.01;
/** The publications left out must weigh at least this share of the notice's total: under it the total cannot tell. */
export const NOTICE_FRAMEWORK_MIN_SHARE = 0.02;

/** 'notice_others': a notice is read when its publications add up to more than this many times its own total. */
export const NOTICE_OTHERS_MIN_EXCESS = 1.02;
/** 'notice_others': the notice's total equals the publications that are not named, to this many lei. On the notices
 * where SEAP gives the types, its total is the other publications' sum to the leu in 893 of 908 (23 December 2026). */
export const NOTICE_OTHERS_EXACT_LEI = 1;
/** 'notice_others': the named publications may differ by this share from the offers the notice records. */
export const NOTICE_OTHERS_OFFER_TOLERANCE = 0.01;

/**
 * Frameworks recorded as contracts (owner, 27 November 2026). A publication without a SEAP contract type is a
 * contract unless its title says otherwise, and many frameworks say nothing („Contract loturile 44, 26, 27”, „AC
 * Cabluri”, „Lot 1 - Șină”). SEAP itself tells them apart: the total it writes on an award notice adds up the
 * notice's call-offs and ordinary contracts and leaves the frameworks out. So, in a notice that has call-offs:
 *   'notice_total'  the notice's total equals its call-offs alone (within NOTICE_FRAMEWORK_TOLERANCE) although the
 *                   notice also holds „contracts” worth at least NOTICE_FRAMEWORK_MIN_SHARE of that total: those
 *                   are the frameworks the call-offs were ordered under. Counting both added the ceiling to what was
 *                   ordered under it (a hospital's lot at 404 mil. lei beside 145 call-offs of 9,3 mil. in all).
 * And one spelling the title rule misses:
 *   'title'         the title begins „Acordul-cadru” / „Acordului-cadru” (the rule looks for „acord-cadru”).
 * Owner, 23 December 2026: many notices mark neither the framework nor its call-offs (every title is „Contract” or
 * the object's name), so the rule above has no call-offs to start from; a framework of 447,9 mil. lei for railway
 * sleepers stood beside its call-offs of 32,2 mil., and both were counted.
 *   'notice_others' in a notice the rules above did not read, whose contracts and call-offs add up to more than its
 *                   total: a set of publications without a type is the frameworks when the notice's total equals the
 *                   OTHER publications to the leu and the set weighs at least NOTICE_FRAMEWORK_MIN_SHARE of it. Five
 *                   sets are tried, by lot caption: the first publication of each lot that has later ones (earliest
 *                   date; the larger on the same day), the largest of each such lot, the first and the largest of
 *                   every lot, and the largest publication of the notice alone. The answer is kept only when it is
 *                   confirmed: either the first and the largest of each lot are the same publications, and the
 *                   notice's offers agree or it records none; or the offers agree and every set that fits is the same
 *                   set. The offers agree when what the total leaves out equals the lowest or the highest offer
 *                   (within NOTICE_OTHERS_OFFER_TOLERANCE) or lies between them. Anything else stays a contract.
 *                   Tried with SEAP's types hidden on the notices that have them: 1.157 publications named, all of
 *                   them frameworks by SEAP's own type; nothing named in 385 notices without a hidden framework.
 * Only publications without a source type are read this way: SEAP's own type always wins. A source value is never
 * changed; the publication stays listed, as a framework.
 *
 * Rewrites marts.contract_notice_frameworks: one processing run has one answer, built at the start of the marts stage
 * before anything counts contracts; contractKind reads it. Measured on production that day: 2.365 publications,
 * 6,44 mld. lei, at 298 institutions; 'notice_others', on 23 December 2026: 5.552 publications in 1.912 notices,
 * 13,16 mld. lei.
 */
export async function buildNoticeFrameworks(q: Query): Promise<{ frameworks: number; byNoticeTotal: number; byTitle: number; byNoticeOthers: number; value: string }> {
  const value = (alias: string) => q`case
    when ${q(alias)}.amount_status in ('ron','converted') and ${q(alias)}.amount_raw_id = ${q(alias)}.raw_id then ${q(alias)}.value_ron
    when ${q(alias)}.amount_status is null and upper(trim(${q(alias)}.currency)) = 'RON' then ${q(alias)}.contract_value end`;
  // Two statements, in the caller's transaction: every row is written again, and nothing reads the table in between.
  await q`delete from marts.contract_notice_frameworks`;
  const rows = await q`
    with k as materialized (
      select c.id, c.ca_notice_id, c.source_contract_type st, ${contractKindBySource(q, 'c')} kind, ${value('c')} v
      from core.contracts c
      where c.ca_notice_id in (select s.ca_notice_id from core.contracts s
        where s.source_contract_type = 3 or (s.source_contract_type is null and coalesce(s.title,'') ~* 'subsecvent|contract[[:space:]]+subs([[:space:].]|$)'))
    ), n as (
      select ca_notice_id, coalesce(sum(v) filter (where kind = 'calloff'), 0) calloffs, coalesce(sum(v) filter (where kind = 'contract'), 0) contracts
      from k group by 1
    ), found as materialized (
      select k.id, 'notice_total' rule, k.v, n.calloffs, a.ron_contract_value total
      from k join n using (ca_notice_id) join core.awards a using (ca_notice_id)
      where k.kind = 'contract' and k.st is null and k.v > 0 and a.ron_contract_value > 0 and n.calloffs > 0
        and abs(a.ron_contract_value - n.calloffs) <= ${NOTICE_FRAMEWORK_TOLERANCE} * a.ron_contract_value
        and n.contracts > ${NOTICE_FRAMEWORK_MIN_SHARE} * a.ron_contract_value
      union all
      select c.id, 'title', ${value('c')}, null, null
      from core.contracts c
      where c.source_contract_type is null and coalesce(c.title,'') ~* '^\\s*acordul(ui)?[^[:alnum:]]*cadru'
        and ${contractKindBySource(q, 'c')} = 'contract'
    ), pre as materialized (
      -- The notices worth reading: two publications or more, one of them without a type, more value than the total.
      select c.ca_notice_id from core.contracts c join core.awards a using (ca_notice_id)
      where a.ron_contract_value > 0
      group by c.ca_notice_id, a.ron_contract_value
      having count(*) >= 2 and bool_or(c.source_contract_type is null) and sum(${value('c')}) > ${NOTICE_OTHERS_MIN_EXCESS} * a.ron_contract_value
        and not bool_or(c.id in (select f.id from found f))
    ), p as materialized (
      select c.id, c.ca_notice_id, (c.contract_date at time zone 'UTC')::date d, nullif(trim(c.lots_caption), '') lot, ${value('c')} v,
        c.source_contract_type st, ${contractKindBySource(q, 'c')} kind
      from core.contracts c where c.ca_notice_id in (select ca_notice_id from pre)
    ), ranked as (
      select p.*, (kind = 'contract' and st is null) candidate,
        count(*) over (partition by ca_notice_id, lot) lot_publications,
        row_number() over (partition by ca_notice_id, lot order by d nulls last, v desc, id) first_rank,
        row_number() over (partition by ca_notice_id, lot order by v desc, d nulls last, id) largest_rank,
        row_number() over (partition by ca_notice_id order by v desc, d nulls last, id) notice_rank
      from p where kind in ('contract', 'calloff') and v > 0
    ), sets as (
      select ranked.*, (lot is not null and lot_publications >= 2 and first_rank = 1) g1, (lot is not null and lot_publications >= 2 and largest_rank = 1) g2,
        (lot is not null and first_rank = 1) g3, (lot is not null and largest_rank = 1) g4, (notice_rank = 1) g5
      from ranked
    ), per_notice as (
      select ca_notice_id, count(*) publications, sum(v) total, bool_or(candidate) any_candidate,
        sum(v) filter (where g1) s1, count(*) filter (where g1) c1, bool_and(candidate) filter (where g1) a1, array_agg(id order by id) filter (where g1) f1,
        sum(v) filter (where g2) s2, count(*) filter (where g2) c2, bool_and(candidate) filter (where g2) a2, array_agg(id order by id) filter (where g2) f2,
        sum(v) filter (where g3) s3, count(*) filter (where g3) c3, bool_and(candidate) filter (where g3) a3, array_agg(id order by id) filter (where g3) f3,
        sum(v) filter (where g4) s4, count(*) filter (where g4) c4, bool_and(candidate) filter (where g4) a4, array_agg(id order by id) filter (where g4) f4,
        sum(v) filter (where g5) s5, count(*) filter (where g5) c5, bool_and(candidate) filter (where g5) a5, array_agg(id order by id) filter (where g5) f5
      from sets group by 1
    ), scoped as (
      select n.*, a.ron_contract_value nv, a.lowest_offer_value lo, a.highest_offer_value hi, n.total - a.ron_contract_value excess
      from per_notice n join core.awards a using (ca_notice_id)
      where n.publications >= 2 and n.any_candidate and n.total > ${NOTICE_OTHERS_MIN_EXCESS} * a.ron_contract_value
    ), fits as (
      -- A set fits when it is made of candidates only, is not the whole notice, and the total is the others' sum.
      select scoped.*,
        coalesce(c1 > 0 and c1 < publications and a1 and abs(total - s1 - nv) <= ${NOTICE_OTHERS_EXACT_LEI} and s1 >= ${NOTICE_FRAMEWORK_MIN_SHARE} * nv, false) v1,
        coalesce(c2 > 0 and c2 < publications and a2 and abs(total - s2 - nv) <= ${NOTICE_OTHERS_EXACT_LEI} and s2 >= ${NOTICE_FRAMEWORK_MIN_SHARE} * nv, false) v2,
        coalesce(c3 > 0 and c3 < publications and a3 and abs(total - s3 - nv) <= ${NOTICE_OTHERS_EXACT_LEI} and s3 >= ${NOTICE_FRAMEWORK_MIN_SHARE} * nv, false) v3,
        coalesce(c4 > 0 and c4 < publications and a4 and abs(total - s4 - nv) <= ${NOTICE_OTHERS_EXACT_LEI} and s4 >= ${NOTICE_FRAMEWORK_MIN_SHARE} * nv, false) v4,
        coalesce(c5 > 0 and c5 < publications and a5 and abs(total - s5 - nv) <= ${NOTICE_OTHERS_EXACT_LEI} and s5 >= ${NOTICE_FRAMEWORK_MIN_SHARE} * nv, false) v5,
        coalesce((lo > 0 and abs(excess - lo) <= ${NOTICE_OTHERS_OFFER_TOLERANCE} * lo) or (hi > 0 and abs(excess - hi) <= ${NOTICE_OTHERS_OFFER_TOLERANCE} * hi)
          or (lo > 0 and hi > 0 and excess between lo - ${NOTICE_OTHERS_OFFER_TOLERANCE} * lo and hi + ${NOTICE_OTHERS_OFFER_TOLERANCE} * hi), false) offers
      from scoped
    ), chosen as (
      select ca_notice_id, nv, total, case
        when v1 and v2 and f1 = f2 and (offers or coalesce(lo, 0) <= 0) then f1
        when offers and (select count(distinct x) from unnest(array[case when v1 then f1::text end, case when v2 then f2::text end,
            case when v3 then f3::text end, case when v4 then f4::text end, case when v5 then f5::text end]) x) = 1
          then coalesce(case when v1 then f1 end, case when v2 then f2 end, case when v3 then f3 end, case when v4 then f4 end, case when v5 then f5 end)
        end named
      from fits
    ), others as (
      -- calloff_sum holds what the notice's total adds up: the publications that are not named.
      select p.id, 'notice_others' rule, p.v, ch.nv calloffs, ch.nv total
      from chosen ch join p on p.ca_notice_id = ch.ca_notice_id and p.id = any (ch.named)
    ), one as (
      select distinct on (id) id, rule, v, calloffs, total from (select * from found union all select * from others) every order by id, rule
    ), added as (
      insert into marts.contract_notice_frameworks (contract_id, rule, value_ron, calloff_sum, notice_total)
      select id, rule, v, calloffs, total from one returning rule, value_ron
    )
    select count(*)::int frameworks, count(*) filter (where rule = 'notice_total')::int by_notice_total,
      count(*) filter (where rule = 'title')::int by_title, count(*) filter (where rule = 'notice_others')::int by_notice_others,
      coalesce(sum(value_ron), 0)::text value from added`;
  const r = rows[0]!;
  return { frameworks: Number(r.frameworks), byNoticeTotal: Number(r.by_notice_total), byTitle: Number(r.by_title), byNoticeOthers: Number(r.by_notice_others), value: String(r.value) };
}

/** The kind came from the legacy title rule above: no archived SEAP contract
 * type, not an addendum, not under review (audit F08). Coverage only: the
 * inventory says how many publications and how much value rest on it. */
export function contractKindFromTitle(q: Query, alias = 'c') {
  return q`(${q(alias)}.source_contract_type is null and ${contractKind(q, alias)} in ('contract','calloff','framework'))`;
}

/** Only identified contracts/orders contribute. A framework ceiling is never
 * a substitute for missing call-offs, and an addendum is not a new order. */
export function contractReportable(q: Query, alias = 'c') {
  return q`${contractKind(q, alias)} in ('contract','calloff')`;
}

/** contractReportable by the source's type and the title alone (contractKindBySource): the identity snapshot's. */
export function contractReportableBySource(q: Query, alias = 'c') {
  return q`${contractKindBySource(q, alias)} in ('contract','calloff')`;
}

/** Coverage only: missing identified call-offs is unknown coverage, not zero
 * spending. Match the same buyer/official notice/lot across republications. */
export function frameworkHasCalloffs(q: Query, alias = 'c') {
  return q`exists (
    select 1 from core.awards parent join core.awards publication
      on publication.authority_entity_id=parent.authority_entity_id
      and (publication.ca_notice_id=parent.ca_notice_id
        or (parent.notice_no is not null and publication.notice_no=parent.notice_no))
    join core.contracts calloff on calloff.ca_notice_id=publication.ca_notice_id
    where parent.ca_notice_id=${q(alias)}.ca_notice_id
      and nullif(trim(${q(alias)}.lots_caption),'') is not null
      and calloff.lots_caption=${q(alias)}.lots_caption
      and ${contractKind(q, 'calloff')}='calloff'
  )`;
}

/** Kinds a notice can hold, by contractKind over every contract published
 * under it: one kind, 'mixed' for several, 'none' without contracts. */
export const NOTICE_CONTRACT_KINDS = ['contract', 'framework', 'calloff', 'amendment', 'review', 'mixed', 'none'] as const;
export type NoticeContractsKind = typeof NOTICE_CONTRACT_KINDS[number];

/** Disclosure for notice-level signals (audit F14): what the award notice
 * `award` (alias with a ca_notice_id column) publishes. 'framework' means
 * ceilings only, 'calloff' subsequent contracts only, 'contract' ordinary
 * contracts only. It selects and sums nothing; a ceiling stays a ceiling. */
export function noticeContractsKind(q: Query, award = 'a', contracts?: ReturnType<DbSql>) {
  return q`(select case when count(*)=0 then 'none'
      when count(distinct notice_kind.k)=1 then min(notice_kind.k) else 'mixed' end
    from (select ${contractKind(q, 'notice_contract')} k from ${contracts ?? q`core.contracts`} notice_contract
      where notice_contract.ca_notice_id=${q(award)}.ca_notice_id) notice_kind)`;
}
