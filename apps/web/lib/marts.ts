import { priceFactorSql } from "./price-index";
import { noticeLotsSource } from "./notice-lots";
import { channelWhere } from "./table-filters/server/query";
import type { FilterState } from "./table-filters/types";
import { contractRonValue, contractOriginalValue, contractOriginalCurrency, contractAmountStatus, contractKind, contractReviewReason, contractReportable, contractTemporarilyExcluded, contractValueHeld, contractValueAdmitted, contractWinnerIsAuthority, contractDatePlausible } from "@seap/db";
import { canonicalEntityId, corroboratedCui, cuiCorroborated, onrcIdentityBirthDate } from "@seap/db";
import { tedPagination, tedCountryFilter, TED_COUNTRY_UNRESOLVED } from "./ted";
import { onrcBirthYear } from "./format";
import { sealPersonKeyOrNull } from "./person-token";
import type { ScoreParts } from "./risk-score";
import { sumDecimalStrings } from "./ask/evidence";
import { createDb, type DbSql } from "@seap/db";

/**
 * Server-only data access for the web app. Reads the `marts` schema exclusively
 * (CQRS-lite — request-time code never joins raw/core multi-million-row tables;
 * display fields like entity name/county are denormalized into marts by the
 * ingestion build). One pooled connection, memoized across dev HMR reloads.
 */
const g = globalThis as unknown as { __seapSql?: DbSql };
function db(): DbSql {
  if (!g.__seapSql) g.__seapSql = createDb().sql;
  return g.__seapSql;
}

export type Role = "supplier" | "authority";

export interface Headline {
  suppliers: number;
  authorities: number;
  totalSpend: number;
}

export async function getHeadline(): Promise<Headline> {
  const sql = db();
  const rows = (await sql`
    select kind, n, total_ron from marts.national_stats where year is null
  `) as unknown as { kind: string; n: number; total_ron: string | null }[];
  const by = new Map(rows.map((r) => [r.kind, r]));
  return {
    suppliers: Number(by.get("supplier")?.n ?? 0),
    authorities: Number(by.get("authority")?.n ?? 0),
    totalSpend: Number(by.get("spend")?.total_ron ?? 0),
  };
}

export interface TypeSpend {
  acquisitionType: string | null;
  totalRon: number;
}

export async function getSpendByType(): Promise<TypeSpend[]> {
  const sql = db();
  const rows = (await sql`
    select acquisition_type, total_ron from marts.spend_by_type
    where kind = 'all' order by total_ron desc nulls last
  `) as unknown as { acquisition_type: string | null; total_ron: string | null }[];
  return rows.map((r) => ({
    acquisitionType: r.acquisition_type,
    totalRon: Number(r.total_ron ?? 0),
  }));
}

export interface CpvSpend {
  division: string;
  nameRo: string | null;
  totalRon: number;
}

export async function getSpendByCpv(limit = 15): Promise<CpvSpend[]> {
  const sql = db();
  const rows = (await sql`
    select division, name_ro, total_ron from marts.spend_by_cpv
    where kind = 'all' order by total_ron desc nulls last limit ${limit}
  `) as unknown as { division: string; name_ro: string | null; total_ron: string | null }[];
  return rows.map((r) => ({
    division: r.division,
    nameRo: r.name_ro,
    totalRon: Number(r.total_ron ?? 0),
  }));
}

export interface TopEntity {
  entityId: string;
  rank: number;
  name: string | null;
  county: string | null;
  totalRon: number;
}

export async function getTopEntities(role: Role, limit = 15): Promise<TopEntity[]> {
  const sql = db();
  const rows = (await sql`
    select te.entity_id, te.rank, ep.name_display, ep.county,
           -- A firm's own total: what it won alone plus the whole value of what it won with other winners (the order
           -- of its rank since migration 0127); an institution's total as it is.
           case when te.role = 'supplier' then te.total_ron_full - te.joint_ron_part + te.joint_ron_full else te.total_ron_full end total_ron_full
    from marts.top_entities te
    join marts.entity_profile ep on ep.entity_id = te.entity_id and ep.role = te.role
    where te.role = ${role}
    order by te.rank
    limit ${limit}
  `) as unknown as {
    entity_id: string;
    rank: number;
    name_display: string | null;
    county: string | null;
    total_ron_full: string | null;
  }[];
  return rows.map((r) => ({
    entityId: String(r.entity_id),
    rank: Number(r.rank),
    name: r.name_display,
    county: r.county,
    totalRon: Number(r.total_ron_full ?? 0),
  }));
}

export interface CpvNode {
  code: string;
  nameRo: string | null;
  totalRon: number;
  nChildren: number;
}

/** Direct children of a CPV node (parentCode null = the 45 divisions). */
export async function getCpvChildren(parentCode: string | null): Promise<CpvNode[]> {
  const sql = db();
  const rows = (await sql`
    select code, name_ro, total_ron, n_children from marts.cpv_tree
    where parent_code is not distinct from ${parentCode}
      and total_ron > 0
    order by total_ron desc
  `) as unknown as {
    code: string;
    name_ro: string | null;
    total_ron: string | null;
    n_children: number;
  }[];
  return rows.map((r) => ({
    code: r.code,
    nameRo: r.name_ro,
    totalRon: Number(r.total_ron ?? 0),
    nChildren: Number(r.n_children),
  }));
}

/** A single CPV node (for breadcrumb / header), or null. */
export async function getCpvNode(code: string): Promise<CpvNode & { parentCode: string | null } | null> {
  const sql = db();
  const rows = (await sql`
    select code, parent_code, name_ro, total_ron, n_children
    from marts.cpv_tree where code = ${code}
  `) as unknown as {
    code: string;
    parent_code: string | null;
    name_ro: string | null;
    total_ron: string | null;
    n_children: number;
  }[];
  const r = rows[0];
  if (!r) return null;
  return {
    code: r.code,
    parentCode: r.parent_code,
    nameRo: r.name_ro,
    totalRon: Number(r.total_ron ?? 0),
    nChildren: Number(r.n_children),
  };
}

/** Walk ancestors from a node up to the division root (for breadcrumbs). */
export async function getCpvAncestry(code: string): Promise<CpvNode[]> {
  const chain: CpvNode[] = [];
  let cursor: string | null = code;
  for (let i = 0; i < 6 && cursor; i++) {
    const node = await getCpvNode(cursor);
    if (!node) break;
    chain.unshift({
      code: node.code,
      nameRo: node.nameRo,
      totalRon: node.totalRon,
      nChildren: node.nChildren,
    });
    cursor = node.parentCode;
  }
  return chain;
}

export interface CountySpend {
  county: string;
  totalRon: number;
  n: number;
}

export async function getSpendByCounty(role: Role): Promise<CountySpend[]> {
  const sql = db();
  const rows = (await sql`
    select county, n, total_ron from marts.spend_by_county
    where role = ${role} and total_ron > 0
    order by total_ron desc
  `) as unknown as { county: string; n: number; total_ron: string | null }[];
  return rows.map((r) => ({
    county: r.county,
    totalRon: Number(r.total_ron ?? 0),
    n: Number(r.n),
  }));
}

export interface EntityFlagRow {
  role: Role;
  name: string | null;
  cui: string | null;
  county: string | null;
  cri: number;
  nFlags: number;
  nDas: number;
  totalRon: number;
  flags: string[];
  /** The risk score over 100 (rf-2026.18) and the strengths and facts behind it. */
  score: number;
  scoreParts: ScoreParts;
  /** Why the score reads differently (rf-2026.20): association, private_buyer, inhouse, or null. */
  scoreNote: string | null;
}

/** Per-role red-flag summary + DA activity for an entity (all roles it has). */
export async function getEntityFlags(entityId: string): Promise<EntityFlagRow[]> {
  const sql = db();
  const id = await canonicalEntityId(sql, /^\d+$/.test(entityId) ? entityId : "0");
  const rows = (await sql`
    select role, name_display, cui_canonical, county, cri, n_flags, n_das, total_ron, flags, score, score_parts, score_note
    from marts.entity_flags where entity_id = ${id}
    order by score desc, n_das desc
  `) as unknown as {
    role: Role;
    name_display: string | null;
    cui_canonical: string | null;
    county: string | null;
    cri: string | null;
    n_flags: number;
    n_das: number;
    total_ron: string | null;
    flags: string[] | null;
    score: number;
    score_parts: ScoreParts | null;
    score_note: string | null;
  }[];
  return rows.map((r) => ({
    role: r.role,
    name: r.name_display,
    cui: r.cui_canonical,
    county: r.county,
    cri: Number(r.cri ?? 0),
    nFlags: Number(r.n_flags),
    nDas: Number(r.n_das),
    totalRon: Number(r.total_ron ?? 0),
    flags: r.flags ?? [],
    score: Number(r.score ?? 0),
    scoreParts: r.score_parts ?? {},
    scoreNote: r.score_note ?? null,
  }));
}

export interface FlagEvidenceRow {
  flagCode: string;
  period: string | null;
  severity: number | null;
  evidence: Record<string, unknown> | null;
}

/** Per-instance evidence (year, shares, amounts) behind each flag on an entity. */
export async function getEntityFlagEvidence(entityId: string): Promise<FlagEvidenceRow[]> {
  const sql = db();
  const id = await canonicalEntityId(sql, /^\d+$/.test(entityId) ? entityId : "0");
  const rows = (await sql`
    select flag_code, period, severity,
      case when flag_code = 'da_round' then evidence || jsonb_build_object(
        'closing', evidence->>'closing', 'ceiling', evidence->>'ceiling') else evidence end evidence
    from marts.flag_instances
    where entity_id = ${id}
    order by flag_code, period desc nulls last
  `) as unknown as {
    flag_code: string;
    period: string | null;
    severity: string | null;
    evidence: Record<string, unknown> | null;
  }[];
  return rows.map((r) => ({
    flagCode: r.flag_code,
    period: r.period,
    severity: r.severity === null ? null : Number(r.severity),
    evidence: r.evidence,
  }));
}

export interface DaTx {
  /** "da" = direct acquisition, "contract" = award from a procurement procedure. */
  src: "da" | "contract";
  /** sicap_da_id for DAs, contract_id for contracts — row identity. */
  sicapDaId: string;
  /** DA code, or the contract number for contract rows. */
  daCode: string | null;
  partnerId: string | null;
  partnerName: string | null;
  county: string | null;
  cpvCode: string | null;
  cpvName: string | null;
  estimatedValueRon: number | null;
  closingValue: number | null;
  /** The stored value as text, exact to the ban: the table shows it rounded to the leu, this on hover. */
  closingValueExact?: string | null;
  finalizationDate: string | null;
  daFlags: string[];
  /** Contract rows only. */
  procedureType: string | null;
  caNoticeId: string | null;
  singleBidder: boolean | null;
  /** SICAP's stable contract id — key of our /contracte/[nid] page. */
  natId: string | null;
  /** Recorded value implausible (>2M or ≥100× estimate) — UI warns. */
  valueSuspect: boolean;
  /** A direct purchase of goods written as packages, without products or prices (marts.da_transactions.package). */
  package?: boolean;
  /** A contract held out of the totals by the value review (owner, 26 November 2026): listed, marked, never summed. */
  valueHeld?: boolean;
  /** Contract rows: published winners. >1 means closingValue is an equal-split share. */
  nWinners: number | null;
  /** Contract rows: the whole contract amount the share was split from; it is the value a record shows. */
  contractValueFull: number | null;
  /** The same amount as text, exact to the ban (the table's hover). */
  contractValueFullExact?: string | null;
  /**
   * A contract with several winners: the other winners with their ids (each name links to its page), never invented.
   * On a firm's table every winner but the firm; on an institution's, where the row is the contract and `partner` its
   * first winner, every other one.
   */
  coWinners: { id: string; name: string }[];
  /** Contract rows: contractKind (contract, calloff, framework, amendment, review); null for DAs. */
  financialKind?: string | null;
  /** Direct acquisitions: the title published in SICAP, when there is one (the entity page's table, UX audit Z5-06). */
  title?: string | null;
}

export interface CompanyRep {
  personName: string;
  calitate: string | null;
  /** Null when ONRC has no date or an implausible one (see onrcBirthYear). */
  birthYear: number | null;
  /** ONRC holds a birth date outside the plausible window — label, never show the year. */
  birthDateImplausible: boolean;
  birthLocality: string | null;
  personKey: string | null;
  /** Other firms of this person that appear in OUR procurement data — linkable. */
  nOtherFirms: number;
  /** Other firms known only to ONRC (no public procurement) — informational. */
  nOtherOnrcOnly: number;
}

/**
 * The CUI under which this entity may be joined to ONRC and MF, or null.
 * Audit F03 stopgap: a foreign registration number that passes the CUI
 * checksum is shown as stored, but it does not bring another firm's
 * representatives, balance sheet or registry links (see cuiCorroborated).
 */
export async function getRegistryCui(entityId: string): Promise<string | null> {
  const sql = db();
  const id = await canonicalEntityId(sql, /^\d+$/.test(entityId) ? entityId : "0");
  const rows = (await sql`
    select ${corroboratedCui(sql, "e")} cui from core.entities e where e.id = ${id}
  `) as unknown as { cui: string | null }[];
  return rows[0]?.cui ?? null;
}

/**
 * Legal representatives of a company (ONRC monthly snapshot). Only the birth
 * year is exposed (full birth dates stay in the DB — disambiguation needs no
 * more). nOtherFirms counts only via the solid person key (name+birth data);
 * juridical-person representatives and rows with a placeholder or implausible
 * birth date (audit F37, onrcIdentityBirthDate) get 0. Pass only a corroborated CUI
 * (getRegistryCui); other entities sharing a person count only through theirs.
 */
export async function getCompanyReps(cui: string): Promise<CompanyRep[]> {
  const sql = db();
  const rows = (await sql`
    select distinct on (r.person_name, r.calitate)
      r.person_name, r.calitate,
      extract(year from r.birth_date)::int by, extract(year from r.snapshot_date)::int sy,
      r.birth_date::text bd, r.birth_locality, r.person_key,
      case when ${onrcIdentityBirthDate(sql, "r")} then
        (select count(distinct r2.cui) from reference.company_reps r2
         join core.entities e2 on e2.cui_canonical = r2.cui
         join marts.entity_profile ep on ep.entity_id = e2.id and ep.role = 'supplier'
         where r2.person_key = r.person_key and r2.cui <> ${cui} and ${cuiCorroborated(sql, "e2")})
      else 0 end n_other,
      case when ${onrcIdentityBirthDate(sql, "r")} then
        (select count(distinct r2.cui) from reference.company_reps r2
         where r2.person_key = r.person_key and r2.cui is not null
           and r2.cui <> ${cui}
           and not exists (select 1 from core.entities e2
                           join marts.entity_profile ep on ep.entity_id = e2.id and ep.role = 'supplier'
                           where e2.cui_canonical = r2.cui and ${cuiCorroborated(sql, "e2")}))
      else 0 end n_other_onrc
    from reference.company_reps r
    where r.cui = ${cui}
    order by r.person_name, r.calitate
  `) as unknown as {
    person_name: string;
    calitate: string | null;
    by: number | null;
    sy: number | null;
    bd: string | null;
    birth_locality: string | null;
    person_key: string | null;
    n_other: string | null;
    n_other_onrc: string | null;
  }[];
  return rows.map((r) => ({
    personName: r.person_name,
    calitate: r.calitate,
    ...onrcBirthYear(r.by, r.sy, r.bd),
    // ONRC birth localities can be punctuation-only junk (".")
    birthLocality: r.birth_locality && /\p{L}/u.test(r.birth_locality) ? r.birth_locality : null,
    personKey: sealPersonKeyOrNull(r.person_key),
    nOtherFirms: Math.max(0, Number(r.n_other ?? 0)),
    nOtherOnrcOnly: Math.max(0, Number(r.n_other_onrc ?? 0)),
  }));
}

export interface Partner {
  partnerId: string;
  partnerName: string | null;
  n: number;
  /**
   * An institution's firm: the firm's part of the institution's total, with estimated equal shares of the contracts
   * with several winners (a breakdown: the parts add up). A firm's institution: what the firm won there, alone and
   * with other winners, the latter at the contracts' whole value (owner, 15 December 2026).
   */
  totalRon: number;
  /** The part of the entity's total; on a firm's list the rows are not parts of a whole a reader is shown. */
  pct: number;
  /** Contract rows in the total that are of contracts with several winners. */
  nConsortium: number;
  /** A firm's institution: the part of `totalRon` won with other winners (those contracts' whole value). */
  jointRon?: number;
  /** A firm's institution: `totalRon` against the largest row of the whole list, 0–1 (the bar's length). */
  ofTop?: number;
}

/** Top counterparties for an entity, by DA value, with share of total. */
export async function getEntityPartners(
  entityId: string,
  role: Role,
  limit = 12,
): Promise<Partner[]> {
  const sql = db();
  const id = await canonicalEntityId(sql, /^\d+$/.test(entityId) ? entityId : "0");
  const isAuth = role === "authority";
  const partyCol = isAuth ? sql`authority_id` : sql`supplier_id`;
  const cpName = isAuth ? sql`supplier_name` : sql`authority_name`;
  const cpId = isAuth ? sql`supplier_id` : sql`authority_id`;
  const rows = (await sql`
    with agg as (
      select ${cpId} pid, max(${cpName}) pname, count(*) n, sum(closing_value) t
      from marts.da_transactions
      where ${partyCol} = ${id} and closing_value > 0 and closing_value <= 2000000
      group by ${cpId}
    ),
    tot as (select sum(t) grand from agg)
    select pid, pname, n, t, round(t/nullif((select grand from tot),0),4) pct
    from agg order by t desc nulls last limit ${limit}
  `) as unknown as {
    pid: string | null;
    pname: string | null;
    n: number;
    t: string | null;
    pct: string | null;
  }[];
  return rows.map((r) => ({
    partnerId: r.pid != null ? String(r.pid) : "0",
    partnerName: r.pname,
    n: Number(r.n),
    totalRon: Number(r.t ?? 0),
    pct: Number(r.pct ?? 0),
    nConsortium: 0,
  }));
}

/** How many of the entity's DA rows carry each row-level flag (da_round, da_above_ceiling, da_split). */
export async function getEntityFlagRowCounts(
  entityId: string,
  role: Role,
): Promise<Record<string, number>> {
  const sql = db();
  const id = await canonicalEntityId(sql, /^\d+$/.test(entityId) ? entityId : "0");
  const partyCol = role === "authority" ? sql`authority_id` : sql`supplier_id`;
  const rows = (await sql`
    select f code, count(*)::int n
    from marts.da_transactions, unnest(da_flags) f
    where ${partyCol} = ${id}
    group by f
  `) as unknown as { code: string; n: number }[];
  return Object.fromEntries(rows.map((r) => [r.code, Number(r.n)]));
}

export interface EntityActivity {
  nDa: number;
  /** One row per contract and supplier, matching the source table. */
  nCt: number;
  nContracts: number;
  /** Direct acquisitions and contract rows at their share (`closing_value`): an institution's total. */
  valueExact: string;
  dateFrom: string | null;
  dateTo: string | null;
  excludedDa: number;
  /** Contract rows of contracts with several winners (for a firm, the number of those contracts). */
  nJoint: number;
  /** The part of `valueExact` that is estimated equal shares of those contracts. */
  jointPart: string;
  /** Their whole value, once per row: what a firm won with other winners. Meaningless for an institution. */
  jointFull: string;
  /**
   * A firm's own total (owner, 15 December 2026): what it won alone plus the whole value of the contracts won with
   * other winners, `valueExact - jointPart + jointFull`. Not additive across firms; meaningless for an institution.
   */
  ownExact: string;
  /** Records the table lists, marked, although the value review holds them out of the totals (an institution's: contracts). */
  nHeld: number;
}

/**
 * Counts and money are computed together from the ordinary value-query scope. The numbers of contracts with several
 * winners come from the rows themselves (`n_winners`, `contract_value_full`), so they are right before the first run
 * that writes the rollups' columns.
 */
export async function getEntityTxCounts(entityId: string, role: Role): Promise<EntityActivity> {
  const sql = db();
  const id = await canonicalEntityId(sql, /^\d+$/.test(entityId) ? entityId : "0");
  const partyCol = role === "authority" ? sql`authority_id` : sql`supplier_id`;
  const [r] = await sql`
    with da as (
      select count(*) filter (where closing_value > 0 and closing_value <= 2000000) n,
        coalesce(sum(closing_value) filter (where closing_value > 0 and closing_value <= 2000000),0) v,
        min(finalization_date) filter (where closing_value > 0 and closing_value <= 2000000) d0,
        max(finalization_date) filter (where closing_value > 0 and closing_value <= 2000000) d1,
        count(*) filter (where closing_value is null or closing_value <= 0 or closing_value > 2000000) excluded
      from marts.da_transactions where ${partyCol} = ${id}
    ), ct as (
      select count(*) n, count(distinct contract_id) contracts, coalesce(sum(closing_value),0) v,
        min(finalization_date) d0, max(finalization_date) d1,
        count(*) filter (where n_winners > 1) nj,
        coalesce(sum(closing_value) filter (where n_winners > 1), 0) jp,
        coalesce(sum(contract_value_full) filter (where n_winners > 1), 0) jf
      from marts.contract_transactions where ${partyCol} = ${id} and closing_value > 0
    ), held as (
      -- As the records table lists them (lib/entity-tx.ts): an institution's contract once, a firm's own row.
      select ${role === "authority" ? sql`count(distinct contract_id)` : sql`count(*)`} n
      from marts.contract_transactions_held where ${partyCol} = ${id} and coalesce(contract_value_full, closing_value) > 0
    )
    select da.n n_da, ct.n n_ct, ct.contracts, (da.v + ct.v)::text value, ct.nj, ct.jp::text jp, ct.jf::text jf,
      (da.v + ct.v - ct.jp + ct.jf)::text own, held.n n_held,
      least(da.d0, ct.d0) date_from, greatest(da.d1, ct.d1) date_to, da.excluded
    from da cross join ct cross join held
  `;
  return { nDa: Number(r?.n_da ?? 0), nCt: Number(r?.n_ct ?? 0), nContracts: Number(r?.contracts ?? 0),
    valueExact: String(r?.value ?? "0"), dateFrom: r?.date_from == null ? null : String(r.date_from).slice(0,10),
    dateTo: r?.date_to == null ? null : String(r.date_to).slice(0,10), excludedDa: Number(r?.excluded ?? 0),
    nJoint: Number(r?.nj ?? 0), jointPart: String(r?.jp ?? "0"), jointFull: String(r?.jf ?? "0"),
    ownExact: String(r?.own ?? r?.value ?? "0"), nHeld: Number(r?.n_held ?? 0) };
}

/**
 * One year of an entity's activity per channel: records and exact value. A contract with several winners is a row per
 * winner at its estimated share (`nCt`, `valueCt`); beside them, what the two readings of 15 December 2026 need:
 * `nContracts` the year's contracts counted once (an institution's count), `nJoint` the rows of such contracts (a
 * firm's contracts won with other winners), `jointPart` their shares inside `valueCt`, `jointFull` their whole value.
 */
export interface EntityYear {
  year: number; nDa: number; valueDa: string; nCt: number; valueCt: string;
  nContracts?: number; nJoint?: number; jointPart?: string; jointFull?: string;
}
type EntityYearRow = { src: "da" | "contracts"; y: string | null; n: number; v: string; nk?: number | null; nj?: number | null; jp?: string | null; jf?: string | null };
/**
 * The entity's activity per year on getEntityTxCounts' basis (owner, 2 November 2026: the entity page's years chart):
 * a direct acquisition's year of finalisation, a contract's year of signing. Records without a usable date (contracts
 * whose source date was improbable) are `undated`, so the years and `undated` add up to the page's total.
 */
export async function getEntityYears(entityId: string, role: Role): Promise<{ years: EntityYear[]; undated: Omit<EntityYear, "year"> }> {
  const sql = db();
  const id = await canonicalEntityId(sql, /^\d+$/.test(entityId) ? entityId : "0");
  const partyCol = role === "authority" ? sql`authority_id` : sql`supplier_id`;
  const rows = (await sql`
    select 'da' src, left(finalization_date, 4) y, count(*)::int n, sum(closing_value)::text v,
      null::int nk, null::int nj, null::text jp, null::text jf
    from marts.da_transactions
    where ${partyCol} = ${id} and closing_value > 0 and closing_value <= 2000000
    group by 2
    union all
    select 'contracts' src, left(finalization_date, 4) y, count(*)::int n, sum(closing_value)::text v,
      count(distinct contract_id)::int nk, (count(*) filter (where n_winners > 1))::int nj,
      coalesce(sum(closing_value) filter (where n_winners > 1), 0)::text jp,
      coalesce(sum(contract_value_full) filter (where n_winners > 1), 0)::text jf
    from marts.contract_transactions
    where ${partyCol} = ${id} and closing_value > 0
    group by 2
  `) as unknown as EntityYearRow[];
  return entityYearsFrom(rows);
}

/** getEntityYears' rows per channel and year, folded into years (ascending) and the undated rest. */
export function entityYearsFrom(rows: readonly EntityYearRow[]): { years: EntityYear[]; undated: Omit<EntityYear, "year"> } {
  const empty = () => ({ nDa: 0, valueDa: "0", nCt: 0, valueCt: "0", nContracts: 0, nJoint: 0, jointPart: "0", jointFull: "0" });
  const undated = empty();
  const byYear = new Map<number, ReturnType<typeof empty> & { year: number }>();
  for (const r of rows) {
    const year = r.y && /^\d{4}$/.test(r.y) ? Number(r.y) : null;
    const into = year === null ? undated : byYear.get(year) ?? byYear.set(year, { year, ...empty() }).get(year)!;
    if (r.src === "da") { into.nDa += Number(r.n); into.valueDa = sumDecimalStrings([into.valueDa, r.v]); }
    else {
      into.nCt += Number(r.n); into.valueCt = sumDecimalStrings([into.valueCt, r.v]);
      // Rows read before these columns existed (a test's fixture) count every row as a contract with one winner.
      into.nContracts += Number(r.nk ?? r.n); into.nJoint += Number(r.nj ?? 0);
      into.jointPart = sumDecimalStrings([into.jointPart, r.jp ?? "0"]); into.jointFull = sumDecimalStrings([into.jointFull, r.jf ?? "0"]);
    }
  }
  return { years: [...byYear.values()].sort((a, b) => a.year - b.year), undated };
}

/** A firm's net turnover per year from its filed balance sheets (reference.company_financials), positive years only. */
export async function getCompanyTurnover(cui: string): Promise<{ year: number; value: number }[]> {
  const sql = db();
  const rows = (await sql`
    select year, net_turnover::text v from reference.company_financials
    where cui = ${cui} and net_turnover > 0 order by year
  `) as unknown as { year: number; v: string }[];
  return rows.map((r) => ({ year: Number(r.year), value: Number(r.v) }));
}

export interface ContractAboveCap {
  natId: string;
  title: string | null;
  contractNo: string | null;
  contractDate: string | null;
  valueRonExact: string;
  nWinners: number;
  /** Why the last processing run held it: the guard's finding and the administrators' decision, if any. */
  guard: string | null;
  decision: string | null;
}
export interface EntityContractsAboveCap {
  /** All matching contracts, not only the listed ones. */
  count: number;
  /** Exact sum of full contract values (for a supplier, consortium partners' shares included). */
  totalExact: string;
  rows: ContractAboveCap[];
}

/** Contracts above 1 mld. lei that meet every other inclusion condition and that the last processing run held out
 * of the totals (their notice contradicts the value, or an administrator excluded them: contractValueHeld, @seap/db),
 * so they are absent from this entity's totals and partner lists. Since 19 November 2026 the others above 1 mld. lei
 * are counted. Disclosure only; the rows link to their contract pages. */
export async function getEntityContractsAboveCap(entityId: string, role: Role, sql: DbSql = db(), limit = 100): Promise<EntityContractsAboveCap> {
  const id = await canonicalEntityId(sql, /^\d+$/.test(entityId) ? entityId : "0");
  const party = role === "authority"
    ? sql`a.authority_entity_id = ${id}`
    : sql`exists (select 1 from core.contract_winners p where p.contract_id = c.id and p.entity_id = ${id})`;
  const rows = await sql`
    with x as (
      select c.id, c.ca_notice_contract_id, c.title, c.contract_no, c.contract_date, ${contractRonValue(sql)} v
      from core.contracts c join core.awards a on a.ca_notice_id = c.ca_notice_id
      where ${party} and ${contractValueHeld(sql)}
    ), t as (select count(*)::int n, coalesce(trim_scale(sum(v)), 0)::text total from x)
    select t.n, t.total, l.* from t left join lateral (
      select x.ca_notice_contract_id::text nat_id, x.title, x.contract_no,
        to_char(x.contract_date at time zone 'Europe/Bucharest', 'YYYY-MM-DD') contract_date,
        trim_scale(x.v)::text value_ron,
        (select count(distinct w.entity_id)::int from core.contract_winners w where w.contract_id = x.id) n_winners,
        vr.guard, vr.decision
      from x left join marts.contract_value_review vr on vr.contract_nat_id = x.ca_notice_contract_id
      order by x.v desc, x.id limit ${limit}
    ) l on true
  `;
  return {
    count: Number(rows[0]?.n ?? 0),
    totalExact: String(rows[0]?.total ?? "0"),
    rows: rows.filter((r) => r.nat_id != null).map((r) => ({
      natId: String(r.nat_id), title: (r.title as string | null) ?? null, contractNo: (r.contract_no as string | null) ?? null,
      contractDate: (r.contract_date as string | null) ?? null, valueRonExact: String(r.value_ron), nWinners: Number(r.n_winners ?? 0),
      guard: (r.guard as string | null) ?? null, decision: (r.decision as string | null) ?? null,
    })),
  };
}

/**
 * Paginated counterparties across both channels, largest first.
 *
 * An institution's firms are a breakdown of its total: direct acquisitions and each firm's share of the contracts
 * (`closing_value`, an estimated equal share where a contract has several winners), with the part of the total.
 * A firm's institutions are the firm's own numbers (owner, 15 December 2026): per institution what it won alone plus
 * the whole value of the contracts won with other winners (`jointRon`), ranked by their sum; `ofTop` is the row
 * against the list's largest, since such rows are not shown as parts of a whole.
 */
export async function getEntityPartnersPaged(
  entityId: string,
  role: Role,
  page = 1,
  pageSize = 10,
  /** Sums at the base year's prices (lib/price-index.ts): the list is then ranked by the adjusted value. */
  adjusted = false,
): Promise<{ rows: Partner[]; total: number }> {
  const sql = db();
  const priced = (v: ReturnType<DbSql>) => (adjusted ? sql`${v} * ${priceFactorSql(sql, sql`left(finalization_date, 4)`)}` : v);
  const id = await canonicalEntityId(sql, /^\d+$/.test(entityId) ? entityId : "0");
  const isAuth = role === "authority";
  const partyCol = isAuth ? sql`authority_id` : sql`supplier_id`;
  const cpName = isAuth ? sql`supplier_name` : sql`authority_name`;
  const cpId = isAuth ? sql`supplier_id` : sql`authority_id`;
  // A contract row's value in this list, and the same where the contract has several winners (else null).
  const contractValue: ReturnType<DbSql> = isAuth ? sql`closing_value` : sql`case when n_winners > 1 then contract_value_full else closing_value end`;
  const jointValue: ReturnType<DbSql> = isAuth ? sql`closing_value` : sql`contract_value_full`;
  const offset = (Math.max(1, page) - 1) * pageSize;
  const rows = (await sql`
    with u as (
      select ${cpId} pid, ${cpName} pname, ${priced(sql`closing_value`)} cv, null::numeric jv
      from marts.da_transactions
      where ${partyCol} = ${id} and closing_value > 0 and closing_value <= 2000000
      union all
      select ${cpId}, ${cpName}, ${priced(contractValue)}, case when n_winners > 1 then ${priced(jointValue)} end
      from marts.contract_transactions
      where ${partyCol} = ${id} and closing_value > 0
    ),
    agg as (
      select pid, max(pname) pname, count(*) n, sum(cv) t, count(jv) nc, coalesce(sum(jv), 0) tj
      from u group by pid
    ),
    tot as (select sum(t) grand, count(*) parties, max(t) top from agg)
    select pid, pname, n, t, nc, tj,
           round(t/nullif((select grand from tot),0),4) pct,
           round(t/nullif((select top from tot),0),4) of_top,
           (select parties from tot)::int parties
    from agg order by t desc nulls last, pid asc nulls last
    limit ${pageSize} offset ${offset}
  `) as unknown as {
    pid: string | null;
    pname: string | null;
    n: number;
    t: string | null;
    nc: number | string | null;
    tj: string | null;
    pct: string | null;
    of_top: string | null;
    parties: number;
  }[];
  // page past the end returns no rows — fall back to a bare count for the pager
  let total = Number(rows[0]?.parties ?? 0);
  if (rows.length === 0) {
    const c = (await sql`
      select count(*)::int c from (select pid from (
        select ${cpId} pid from marts.da_transactions
        where ${partyCol} = ${id} and closing_value > 0 and closing_value <= 2000000
        union all
        select ${cpId} from marts.contract_transactions
        where ${partyCol} = ${id} and closing_value > 0
      ) u group by pid) partners
    `) as unknown as { c: number }[];
    total = Number(c[0]?.c ?? 0);
  }
  return {
    total,
    rows: rows.map((r) => ({
      partnerId: r.pid != null ? String(r.pid) : "0",
      partnerName: r.pname,
      n: Number(r.n),
      totalRon: Number(r.t ?? 0),
      pct: Number(r.pct ?? 0),
      nConsortium: Number(r.nc ?? 0),
      ...(isAuth ? {} : { jointRon: Number(r.tj ?? 0), ofTop: Number(r.of_top ?? 0) }),
    })),
  };
}

export interface EntityDivision {
  /** Two-digit CPV division; null for records without a CPV code. */
  code: string | null;
  name: string | null;
  valueExact: string;
  n: number;
}

export interface EntitySubjects {
  /** Largest divisions by recorded value, at most `limit`. */
  divisions: EntityDivision[];
  /** Distinct contracts in the selection awarded to a consortium (equal-split shares). */
  nConsortium: number;
}

/**
 * "Pe scurt": the entity's recorded value by CPV division, over exactly the
 * population of getEntityTxCounts and the partner list (DAs with a positive value
 * of at most 2 million lei + contract rows with a positive winner share). The
 * division values therefore add up to the page's total: an institution's at each
 * winner's share, a firm's own total (getEntityTxCounts' `ownExact`) at the whole
 * value of the contracts won with other winners. The transaction rows are
 * aggregated once and never materialized; the consortium count reads only the
 * multi-winner contract rows (no sort of every DA row, no spill to disk).
 */
export async function getEntitySubjects(entityId: string, role: Role, limit = 3, sql: DbSql = db(), adjusted = false): Promise<EntitySubjects> {
  // Sums at the base year's prices (lib/price-index.ts): the divisions are then ranked by the adjusted value.
  const priced = (v: ReturnType<DbSql>) => (adjusted ? sql`${v} * ${priceFactorSql(sql, sql`left(finalization_date, 4)`)}` : v);
  const value = priced(sql`closing_value`);
  // A firm's domains are parts of its own total, which holds the contracts won with other winners at their whole
  // value (owner, 15 December 2026); an institution's are parts of its total, where the shares add up.
  const contractValue = role === "authority" ? value : priced(sql`case when n_winners > 1 then contract_value_full else closing_value end`);
  const id = await canonicalEntityId(sql, /^\d+$/.test(entityId) ? entityId : "0");
  const partyCol = role === "authority" ? sql`authority_id` : sql`supplier_id`;
  const rows = (await sql`
    with agg as (
      select d, count(*)::int n, sum(v) v from (
        select left(cpv_code, 2) d, ${value} v
        from marts.da_transactions
        where ${partyCol} = ${id} and closing_value > 0 and closing_value <= 2000000
        union all
        select left(cpv_code, 2), ${contractValue}
        from marts.contract_transactions
        where ${partyCol} = ${id} and closing_value > 0
      ) u group by d
    ),
    meta as (
      select (select count(distinct contract_id)::int from marts.contract_transactions
              where ${partyCol} = ${id} and closing_value > 0 and n_winners > 1) n_cons
    )
    select meta.n_cons, top.* from meta left join lateral (
      select agg.d, agg.n, agg.v::text v_exact,
             (select k.name_ro from core.cpv_codes k where left(k.code, 8) = agg.d || '000000' order by k.code limit 1) name
      from agg order by agg.v desc nulls last, agg.d asc nulls last limit ${limit}
    ) top on true
  `) as unknown as { n_cons: number; d: string | null; n: number | null; v_exact: string | null; name: string | null }[];
  return {
    nConsortium: Number(rows[0]?.n_cons ?? 0),
    divisions: rows.filter((r) => r.v_exact != null).map((r) => ({
      code: r.d, name: r.name, valueExact: String(r.v_exact), n: Number(r.n ?? 0),
    })),
  };
}

export interface MonthPoint {
  ym: string;
  totalRon: number;
}

/** Monthly DA spend for an entity (timeline; December spikes stand out). */
export async function getEntityMonthly(entityId: string, role: Role): Promise<MonthPoint[]> {
  const sql = db();
  const id = await canonicalEntityId(sql, /^\d+$/.test(entityId) ? entityId : "0");
  const partyCol = role === "authority" ? sql`authority_id` : sql`supplier_id`;
  const rows = (await sql`
    select left(finalization_date, 7) ym, sum(closing_value) t
    from marts.da_transactions
    where ${partyCol} = ${id} and finalization_date is not null
      and closing_value > 0 and closing_value <= 2000000
    group by 1 order by 1
  `) as unknown as { ym: string; t: string | null }[];
  return rows.map((r) => ({ ym: r.ym, totalRon: Number(r.t ?? 0) }));
}

export interface RiskEntity {
  entityId: string;
  name: string | null;
  county: string | null;
  cri: number;
  nFlags: number;
  nDas: number;
  totalRon: number;
  flags: string[];
  /** The risk score over 100 (rf-2026.18). */
  score: number;
  /** The score's parts per criterion (marts.entity_flags.score_parts), where the list reads them. */
  parts?: ScoreParts;
}

/** The orders of /semnale's risk list (signals-shared.ts RISK_SORTS): "cri" is the risk score. */
export type RiskGroupSort = "cri" | "flags" | "das" | "total" | "name";

export interface FlagInstance {
  flagCode: string;
  entityId: string | null;
  entityName: string | null;
  entityCounty: string | null;
  partnerId: string | null;
  partnerName: string | null;
  severity: number;
  totalRon: number;
  period: string | null;
  evidence: Record<string, unknown> | null;
}

/** Browsable flag instances of one type, most significant first. */
export async function getFlagInstances(flagCode: string, limit = 50): Promise<FlagInstance[]> {
  const sql = db();
  const rows = (await sql`
    select flag_code, entity_id, entity_name, entity_county, partner_id, partner_name,
           severity, total_ron, period, evidence
    from marts.flag_instances
    where flag_code = ${flagCode}
    order by total_ron desc nulls last, severity desc nulls last
    limit ${limit}
  `) as unknown as {
    flag_code: string;
    entity_id: string | null;
    entity_name: string | null;
    entity_county: string | null;
    partner_id: string | null;
    partner_name: string | null;
    severity: string | null;
    total_ron: string | null;
    period: string | null;
    evidence: Record<string, unknown> | null;
  }[];
  return rows.map((r) => ({
    flagCode: r.flag_code,
    entityId: r.entity_id ? String(r.entity_id) : null,
    entityName: r.entity_name,
    entityCounty: r.entity_county,
    partnerId: r.partner_id ? String(r.partner_id) : null,
    partnerName: r.partner_name,
    severity: Number(r.severity ?? 0),
    totalRon: Number(r.total_ron ?? 0),
    period: r.period,
    evidence: r.evidence,
  }));
}

/** Full national occurrence counts; display samples are not the population. */
export async function getFlagCounts(): Promise<Record<string, number>> {
  const sql = db();
  const rows = (await sql`
    select flag_code, count(*)::int c from core.flags where triggered group by flag_code
  `) as unknown as { flag_code: string; c: number }[];
  const out: Record<string, number> = {};
  for (const r of rows) out[r.flag_code] = Number(r.c);
  return out;
}

export interface EntityRole {
  role: Role;
  totalRonFull: number;
  totalRonSplit: number;
  nContracts: number;
  nDas: number;
  rank: number | null;
  /** The latest dated record in this role, direct or by procedure (YYYY-MM-DD…); "inactiv" after 24 months (S8). */
  lastActivity: string | null;
}

export interface EntityProfile {
  entityId: string;
  name: string | null;
  county: string | null;
  countryCode: string | null;
  isForeign: boolean;
  roles: EntityRole[];
  /** MF bilanț, latest filing with an employee count (suppliers). Null = no
   *  Romanian filing exists (PFA, foreign firm, dissolved) — say so, don't hide. */
  employees: number | null;
  employeesYear: number | null;
  netTurnover: number | null;
  /** ONRC legal form (srl, sa, ra, …); null for institutions. */
  legalForm: string | null;
  /** A company (SRL/SA/RA) that buys through SEAP: state- or council-owned, a
   *  contracting authority under L98/2016 art. 4 — labelled "companie publică". */
  isPublicCompany: boolean;
}

/** Commercial legal forms; a contracting authority with one of these is a public company. */
export function isCompanyForm(legalForm: string | null | undefined): boolean {
  return legalForm === "srl" || legalForm === "sa" || legalForm === "ra";
}

// ── TED award publications — the labeled, no-blend surfacing ───────────────

export interface TedStats {
  total: number;
  alsoInSeap: number;
  tedOnly: number;
  foreign: number | null;
  foreignCountryUnresolved: number;
  notices: number | null;
  unknownCompetition: number | null;
  legacyAmounts: number | null;
  possibleMatches: number;
  singleBidder: number;
  /** Result counts; country buckets overlap for multinational consortia. */
  byCountry: { country: string; n: number }[];
}

export async function getTedStats(): Promise<TedStats> {
  const sql = db();
  const [rows, unresolved] = await Promise.all([
    sql`select metric, dimension, n, total_ron from marts.ted_stats`,
    sql`select count(*)::int n from marts.ted_awards where ${tedCountryFilter(sql, TED_COUNTRY_UNRESOLVED)}`,
  ]);
  const pick = (m: string, d: string) => rows.find((r) => r.metric === m && r.dimension === d);
  return {
    total: Number(pick("total", "all")?.n ?? 0),
    alsoInSeap: Number(pick("label", "also-in-seap")?.n ?? 0),
    tedOnly: Number(pick("label", "ted-only")?.n ?? 0),
    foreign: pick("total", "foreign")?.n ?? null,
    foreignCountryUnresolved: Number(unresolved[0]?.n ?? 0),
    notices: pick("total", "notices")?.n ?? null,
    unknownCompetition: pick("single_bidder", "unknown")?.n ?? null,
    legacyAmounts: pick("total", "legacy")?.n ?? null,
    possibleMatches: Number(pick("label", "possible-match")?.n ?? 0),
    singleBidder: Number(pick("single_bidder", "yes")?.n ?? 0),
    byCountry: rows
      .filter((r) => r.metric === "country")
      .map((r) => ({ country: r.dimension, n: Number(r.n) }))
      .sort((a, b) => b.n - a.n || a.country.localeCompare(b.country)),
  };
}

export interface TedAward {
  tedLotResultId: string;
  publicationNumber: string | null;
  buyerEntityId: string | null;
  buyerName: string | null;
  buyerCounty: string | null;
  winnerNames: string[];
  winnerEntityIds: string[];
  winnerCountries: (string | null)[];
  isForeign: boolean;
  cpvCode: string | null;
  cpvName: string | null;
  title: string | null;
  awardedValue: string | null;
  amountKind: string | null;
  amountDetails: import("@seap/db").TedAmountDetails | null;
  lotId: string | null;
  winnerSelectionStatus: string | null;
  tendersReceived: number | null;
  currency: string | null;
  awardDate: string | null;
  procedureType: string | null;
  isSingleBidder: boolean | null;
  euFunded: boolean | null;
  label: string;
  matchedContractId: string | null;
}

/**
 * A firm's first registration in the trade register (marts.entity_profile, suppliers only: the oldest ONRC day of its
 * corroborated CUI, else its year), for the profile's line under the name (UX audit Z5-17, 16 November 2026). Null when
 * the register has neither, or before the mart has the column.
 */
export async function getEntityRegistered(entityId: string): Promise<{ on: string | null; year: number | null } | null> {
  const sql = db();
  const id = await canonicalEntityId(sql, /^\d+$/.test(entityId) ? entityId : "0");
  const [r] = (await sql`
    select registered_on::text "on", registered_year "year" from marts.entity_profile
    where entity_id = ${id} and role = 'supplier' and (registered_on is not null or registered_year is not null)
  `) as unknown as { on: string | null; year: number | null }[];
  return r ? { on: r.on ? r.on.slice(0, 10) : null, year: r.year == null ? null : Number(r.year) } : null;
}

export async function getEntityProfile(entityId: string): Promise<EntityProfile | null> {
  const sql = db();
  const id = await canonicalEntityId(sql, /^\d+$/.test(entityId) ? entityId : "0");
  const rows = (await sql`
    select ep.role, ep.name_display, ep.county, ep.country_code, ep.is_foreign,
           ep.n_contracts, ep.n_das, ep.total_ron_full, ep.total_ron_split, te.rank,
           ep.employees, ep.employees_year, ep.net_turnover, ce.legal_form, ep.last_activity
    from marts.entity_profile ep
    left join core.entities ce on ce.id = ep.entity_id
    left join marts.top_entities te
      on te.entity_id = ep.entity_id and te.role = ep.role
    where ep.entity_id = ${id}
    -- The larger role first (the page's default tab): the firm role by its own total, what it won alone plus the
    -- whole value of what it won with other winners (owner, 15 December 2026); the columns read 0 before the first run.
    order by case when ep.role = 'supplier' then ep.total_ron_full - ep.joint_ron_part + ep.joint_ron_full else ep.total_ron_full end desc nulls last
  `) as unknown as {
    role: Role;
    name_display: string | null;
    county: string | null;
    country_code: string | null;
    is_foreign: boolean;
    n_contracts: number;
    n_das: number;
    total_ron_full: string | null;
    total_ron_split: string | null;
    rank: number | null;
    employees: number | null;
    employees_year: number | null;
    net_turnover: string | null;
    legal_form: string | null;
    last_activity: string | null;
  }[];
  if (rows.length === 0) return null;
  const fin = rows.find((r) => r.employees !== null);
  const legalForm = rows[0]!.legal_form;
  return {
    entityId: id,
    legalForm,
    isPublicCompany: isCompanyForm(legalForm) && rows.some((r) => r.role === "authority"),
    name: rows[0]!.name_display,
    county: rows[0]!.county,
    countryCode: rows[0]!.country_code,
    isForeign: Boolean(rows[0]!.is_foreign),
    employees: fin?.employees ?? null,
    employeesYear: fin?.employees_year ?? null,
    netTurnover: fin?.net_turnover != null ? Number(fin.net_turnover) : null,
    roles: rows.map((r) => ({
      role: r.role,
      totalRonFull: Number(r.total_ron_full ?? 0),
      totalRonSplit: Number(r.total_ron_split ?? 0),
      nContracts: Number(r.n_contracts),
      nDas: Number(r.n_das),
      rank: r.rank == null ? null : Number(r.rank),
      lastActivity: r.last_activity ?? null,
    })),
  };
}

// ── Contract detail page (/contracte/[nid]) ─────────────────────────────────

export interface ContractWinner {
  entityId: string;
  name: string | null;
  county: string | null;
  /** This winner's split share of the award value (anti-double-count). */
  shareRon: number | null;
  shareRonExact: string | null;
  /** Past business between the authority and this winner, both channels. */
  pairNDa: number;
  pairNCt: number;
  pairTotalRon: number;
}

export interface ContractDetail {
  /** SICAP's own contract id — the stable URL key. */
  natId: string;
  contractId: string;
  /** The publication the statistics count (the identity decision's canonical contract, else contractId). */
  statisticsContractId: string;
  contractNo: string | null;
  title: string | null;
  lotsCaption: string | null;
  contractDate: string | null;
  contractValue: number | null;
  contractValueExact: string | null;
  valueRonExact: string | null;
  amountStatus: string;
  currencyRate: string | null;
  cpvFromNotice: boolean;
  currency: string | null;
  cpvCode: string | null;
  cpvName: string | null;
  // award (the money + procedure live on the award notice)
  caNoticeId: string | null;
  noticeNo: string | null;
  // No estimate: SICAP's award list repeats the awarded value as its
  // "estimate", so core.awards has none of its own (data audit F22).
  awardValueRon: number | null;
  lowestOfferRon: number | null;
  highestOfferRon: number | null;
  /** The same three as stored, for exact display (UX audit Z7-09, Z7-11). */
  awardValueExact: string | null;
  lowestOfferExact: string | null;
  highestOfferExact: string | null;
  /** A historic record with a value in another currency than lei and no confirmed rate: published, never converted. */
  legacyForeignValue: boolean;
  procedureType: string | null;
  acquisitionType: string | null;
  stateDate: string | null;
  authority: { entityId: string; name: string | null; county: string | null } | null;
  winners: ContractWinner[];
  nWinners: number;
  /** The RON amount the winner shares were split from (marts), when counted. */
  splitFromRonExact: string | null;
  tendersReceived: number | null;
  isSingleBidder: boolean | null;
  tedNoticeNo: string | null;
  /** award-level red flags hit by THIS award notice */
  flags: { code: string; severity: number | null; evidence: Record<string, unknown> | null }[];
  /** how many contracts (lots) the same award notice produced */
  noticeLotCount: number;
  /** Other records of the notice carry this same title, so it does not tell them apart: the lot names what was bought
   * (UX audit Z7-03). */
  noticeSameTitle: boolean;
  publications: {natId:string;noticeId:string;noticeNo:string|null;canonical:boolean;publishedOn:string|null;valueRon:string|null;title:string|null;supplierIds:string[];supplierNames:string[];unflaggedChange:string|null}[];
  countedOnce: boolean;
  financialKind: string;
  /** Why the kind is under review (packages/db contractReviewReason): which two things SEAP says; null otherwise. */
  reviewReason: string | null;
  nonAdditive: boolean;
  /** Why a publication without a SEAP type is read as a framework: 'notice_total' (its notice's total leaves it out,
   * beside call-offs) or 'title' („Acordul-cadru…”); null when the source's type or the plain title rule says so. */
  frameworkRule: string | null;
  excludedIdentity: string | null;
  /** Held out of the totals by the last processing run's value review: above 1 mld. lei and not admitted, or of any
   * size and excluded by an administrator (26 November 2026). */
  valueHeldOut: boolean;
  /** Why: the guard's finding, the decision, and the reason an administrator wrote for an exclusion. */
  valueHeld: { guard: string | null; decision: string | null; reason: string | null };
  /** The only recorded winner is the contracting authority itself (audit F12):
   * no known supplier, so kept out of every total and partner ranking. */
  winnerIsAuthority: boolean;
}

export async function getContractDetail(natId: string): Promise<ContractDetail | null> {
  const sql = db();
  const nid = /^\d+$/.test(natId) ? natId : "0";
  const rows = (await sql`
    select c.id, c.ca_notice_contract_id nat_id, c.contract_no, c.title, c.lots_caption,
           ${contractKind(sql)} financial_kind, ${contractReviewReason(sql)} review_reason, not (${contractReportable(sql)}) non_additive,
           -- Read as a framework by the last processing run, from its notice or its title (27 November 2026).
           (select nf.rule from marts.contract_notice_frameworks nf where nf.contract_id=c.id) framework_rule,
           -- Held out of the totals by the last processing run's value review (19 and 26 November 2026).
           coalesce(not ${contractValueAdmitted(sql)}, false) value_held_out,
           (select d.reason from app.contract_value_decisions d where d.contract_nat_id=c.ca_notice_contract_id and d.decision='exclude') value_reason,
           (select vr.guard from marts.contract_value_review vr where vr.contract_nat_id=c.ca_notice_contract_id) value_guard,
           (select vr.decision from marts.contract_value_review vr where vr.contract_nat_id=c.ca_notice_contract_id) value_decision,
           coalesce(${contractWinnerIsAuthority(sql)}, false) winner_is_authority,
           (select x.candidate_id from marts.contract_identity_exclusions x where x.contract_id=c.id) excluded_identity,
           to_char(c.contract_date at time zone 'Europe/Bucharest', 'YYYY-MM-DD') contract_date, ${contractOriginalValue(sql)}::text contract_value, ${contractOriginalCurrency(sql)} currency,
           ${contractRonValue(sql)}::text value_ron, ${contractAmountStatus(sql)} amount_status, c.currency_rate::text, coalesce(c.cpv_code, a.cpv_code) cpv_code,
           (c.amount_status is null and c.contract_value is not null and upper(trim(c.currency)) <> 'RON') legacy_foreign_value,
           c.cpv_code is null and a.cpv_code is not null cpv_from_notice,
           (select name_ro from core.cpv_codes k where k.code = coalesce(c.cpv_code, a.cpv_code)) cpv_name,
           a.id award_id, a.ca_notice_id, a.notice_no,
           a.ron_contract_value, a.lowest_offer_value, a.highest_offer_value,
           a.procedure_type, a.acquisition_type, a.state_date::text,
           a.authority_entity_id, e.name_display auth_name, e.county auth_county,
           (select t.ted_notice_no from raw.ca_notice_ted t
            where t.ca_notice_id = a.ca_notice_id and t.ted_notice_no is not null limit 1) ted_no
    from core.contracts c
    left join core.awards a on a.ca_notice_id = c.ca_notice_id
    left join core.entities e on e.id = a.authority_entity_id
    where c.ca_notice_contract_id = ${nid}
    limit 1
  `) as unknown as Record<string, unknown>[];
  const r = rows[0];
  if (!r) return null;
  const contractId = String(r["id"]);
  const awardId = r["award_id"] != null ? String(r["award_id"]) : null;
  const authId = r["authority_entity_id"] != null ? String(r["authority_entity_id"]) : null;

  const publications = await sql`
    select c.ca_notice_contract_id::text nat_id,c.ca_notice_id::text notice_id,a.notice_no,
      c.id=d.canonical_contract_id canonical,d.canonical_contract_id::text canonical_id,
      (select k->>'kind' from marts.contract_identity_candidates x cross join jsonb_array_elements(x.evidence->'versionChanges') k
        where x.id=d.candidate_id and k->>'to'=c.ca_notice_contract_id::text limit 1) unflagged_change,
      to_char(a.state_date at time zone 'Europe/Bucharest','YYYY-MM-DD') published_on,
      trim_scale(${contractRonValue(sql)})::text value_ron,c.title,
      array(select w.entity_id::text from core.contract_winners w where w.contract_id=c.id order by w.entity_id) supplier_ids,
      array(select e.name_display from core.contract_winners w join core.entities e on e.id=w.entity_id where w.contract_id=c.id order by w.entity_id) supplier_names
    from marts.contract_identity_members selected
    join marts.contract_identity_decisions d on d.candidate_id=selected.candidate_id
    join marts.contract_identity_members m on m.candidate_id=d.candidate_id
    join core.contracts c on c.id=m.contract_id left join core.awards a on a.ca_notice_id=c.ca_notice_id
    where selected.contract_id=${contractId} order by a.state_date nulls first,c.id`;
  const statisticsId=publications[0]?.canonical_id ?? contractId;
  const caId = r["ca_notice_id"] != null ? String(r["ca_notice_id"]) : null;
  const [mart, winners, flags, lotCount] = await Promise.all([
    sql`
      select supplier_id, closing_value, n_winners, tenders_received, is_single_bidder, contract_value_full::text contract_value_full
      from marts.contract_transactions where contract_id = ${statisticsId}
    ` as unknown as Promise<Record<string, unknown>[]>,
    sql`
      select cw.entity_id, e.name_display, e.county
      from core.contract_winners cw
      left join core.entities e on e.id = cw.entity_id
      where cw.contract_id = ${contractId}
    ` as unknown as Promise<Record<string, unknown>[]>,
    // Award signals count once per notice, on its latest version that meets
    // the rule (rf-2026.15): a contract of an earlier version of the same
    // notice (same authority and notice number) still shows them.
    awardId
      ? (sql`
          select distinct on (f.flag_code) f.flag_code, f.severity, f.evidence
          from core.awards v join core.flags f on f.subject_type = 'award' and f.subject_id = v.id
          where v.id = ${awardId} ${authId && r["notice_no"] ? sql`or (v.authority_entity_id = ${authId} and v.notice_no = ${String(r["notice_no"])})` : sql``}
          order by f.flag_code, v.state_date desc nulls last, v.ca_notice_id desc
        ` as unknown as Promise<Record<string, unknown>[]>)
      : Promise.resolve([] as Record<string, unknown>[]),
    caId
      ? (sql`
          select count(*)::int c, count(*) filter (where lower(regexp_replace(btrim(x.title), '[[:space:]]+', ' ', 'g')) =
              (select lower(regexp_replace(btrim(t.title), '[[:space:]]+', ' ', 'g')) from core.contracts t where t.id = ${contractId}))::int same_title
          from core.contracts x where x.ca_notice_id = ${caId}
        ` as unknown as Promise<{ c: number; same_title?: number }[]>)
      : Promise.resolve([{ c: 1, same_title: 1 }]),
  ]);

  const openedPublication=publications.find(p=>String(p.nat_id)===nid);
  const currentPublication=publications.find(p=>p.canonical===true);
  const sameStatisticalVersion=!openedPublication||!currentPublication||(
    openedPublication.value_ron===currentPublication.value_ron&&openedPublication.title===currentPublication.title&&
    JSON.stringify(openedPublication.supplier_ids)===JSON.stringify(currentPublication.supplier_ids));
  const shareBySupplier = new Map<string, string | null>();
  for (const m of sameStatisticalVersion?mart:[]) {
    shareBySupplier.set(
      String(m["supplier_id"]),
      m["closing_value"] != null ? String(m["closing_value"]) : null,
    );
  }
  const m0 = sameStatisticalVersion?mart[0]:undefined;

  // pair history: authority × each winner, both channels (skip if no authority)
  const winnerIds = winners.map((w) => String(w["entity_id"]));
  const history = new Map<string, { nDa: number; nCt: number; total: number }>();
  if (authId && winnerIds.length > 0) {
    const hist = (await sql`
      select supplier_id sid,
        count(*) filter (where src = 'da')::int n_da,
        count(*) filter (where src = 'ct')::int n_ct,
        coalesce(sum(cv), 0) total
      from (
        select supplier_id, 'da' src, closing_value cv from marts.da_transactions
        where authority_id = ${authId} and supplier_id = any(${sql.array(winnerIds)}::bigint[])
          and closing_value > 0 and closing_value <= 2000000
        union all
        select supplier_id, 'ct', closing_value from marts.contract_transactions
        where authority_id = ${authId} and supplier_id = any(${sql.array(winnerIds)}::bigint[])
          and closing_value > 0
      ) u group by supplier_id
    `) as unknown as Record<string, unknown>[];
    for (const h of hist) {
      history.set(String(h["sid"]), {
        nDa: Number(h["n_da"] ?? 0),
        nCt: Number(h["n_ct"] ?? 0),
        total: Number(h["total"] ?? 0),
      });
    }
  }

  return {
    publications:publications.map(p=>({natId:String(p.nat_id),noticeId:String(p.notice_id),noticeNo:p.notice_no as string|null,canonical:p.canonical===true,publishedOn:p.published_on as string|null,valueRon:p.value_ron as string|null,title:p.title as string|null,supplierIds:p.supplier_ids as string[],supplierNames:p.supplier_names as string[],unflaggedChange:(p.unflagged_change as string|null)??null})),
    countedOnce:publications.length>1&&mart.length>0,
    financialKind:String(r["financial_kind"]),
    reviewReason:(r["review_reason"] as string|null)??null,
    nonAdditive:r["non_additive"]===true,
    frameworkRule:(r["framework_rule"] as string|null)??null,
    valueHeldOut:r["value_held_out"]===true,
    valueHeld:{guard:(r["value_guard"] as string|null)??null,decision:(r["value_decision"] as string|null)??null,
      reason:r["value_decision"]==="exclude"?((r["value_reason"] as string|null)??null):null},
    winnerIsAuthority:r["winner_is_authority"]===true,
    excludedIdentity:r["excluded_identity"] == null ? null : String(r["excluded_identity"]),
    natId: String(r["nat_id"]),
    contractId,
    statisticsContractId: String(statisticsId),
    contractNo: (r["contract_no"] as string | null) ?? null,
    title: (r["title"] as string | null) ?? null,
    lotsCaption: (r["lots_caption"] as string | null) ?? null,
    contractDate: (r["contract_date"] as string | null) ?? null,
    contractValue: r["contract_value"] != null ? Number(r["contract_value"]) : null,
    contractValueExact: r["contract_value"] == null ? null : String(r["contract_value"]),
    valueRonExact: r["value_ron"] == null ? null : String(r["value_ron"]),
    amountStatus: String(r["amount_status"] ?? "legacy_unknown"),
    currencyRate: r["currency_rate"] == null ? null : String(r["currency_rate"]),
    cpvFromNotice: r["cpv_from_notice"] === true,
    currency: (r["currency"] as string | null) ?? null,
    cpvCode: (r["cpv_code"] as string | null) ?? null,
    cpvName: (r["cpv_name"] as string | null) ?? null,
    caNoticeId: r["ca_notice_id"] != null ? String(r["ca_notice_id"]) : null,
    noticeNo: (r["notice_no"] as string | null) ?? null,
    awardValueRon: r["ron_contract_value"] != null ? Number(r["ron_contract_value"]) : null,
    lowestOfferRon: r["lowest_offer_value"] != null ? Number(r["lowest_offer_value"]) : null,
    highestOfferRon: r["highest_offer_value"] != null ? Number(r["highest_offer_value"]) : null,
    awardValueExact: r["ron_contract_value"] != null ? String(r["ron_contract_value"]) : null,
    lowestOfferExact: r["lowest_offer_value"] != null ? String(r["lowest_offer_value"]) : null,
    highestOfferExact: r["highest_offer_value"] != null ? String(r["highest_offer_value"]) : null,
    legacyForeignValue: r["legacy_foreign_value"] === true,
    procedureType: (r["procedure_type"] as string | null) ?? null,
    acquisitionType: (r["acquisition_type"] as string | null) ?? null,
    stateDate: (r["state_date"] as string | null) ?? null,
    authority: authId
      ? {
          entityId: authId,
          name: (r["auth_name"] as string | null) ?? null,
          county: (r["auth_county"] as string | null) ?? null,
        }
      : null,
    winners: winners.map((w) => {
      const idStr = String(w["entity_id"]);
      const h = history.get(idStr);
      return {
        entityId: idStr,
        name: (w["name_display"] as string | null) ?? null,
        county: (w["county"] as string | null) ?? null,
        shareRon: shareBySupplier.get(idStr) == null ? null : Number(shareBySupplier.get(idStr)),
        shareRonExact: shareBySupplier.get(idStr) ?? null,
        pairNDa: h?.nDa ?? 0,
        pairNCt: h?.nCt ?? 0,
        pairTotalRon: h?.total ?? 0,
      };
    }),
    nWinners: m0 ? Number(m0["n_winners"] ?? winners.length) : winners.length,
    splitFromRonExact: m0?.["contract_value_full"] != null ? String(m0["contract_value_full"]) : null,
    tendersReceived: m0?.["tenders_received"] != null ? Number(m0["tenders_received"]) : null,
    isSingleBidder: m0?.["is_single_bidder"] == null ? null : Boolean(m0["is_single_bidder"]),
    tedNoticeNo: (r["ted_no"] as string | null) ?? null,
    flags: flags.map((f) => ({
      code: String(f["flag_code"]),
      severity: f["severity"] != null ? Number(f["severity"]) : null,
      evidence: (f["evidence"] as Record<string, unknown> | null) ?? null,
    })),
    noticeLotCount: Number(lotCount[0]?.c ?? 1),
    noticeSameTitle: Number(lotCount[0]?.same_title ?? 0) > 1,
  };
}

// ── Award-notice ("mother contract") page (/anunturi/[caid]) ────────────────

export interface NoticeLot {
  natId: string;
  contractNo: string | null;
  title: string | null;
  /** The lot's own object (core.contracts.lots_caption): what a framework's many "ACORD CADRU" rows differ by. */
  lotsCaption: string | null;
  contractDate: string | null;
  contractValue: number | null;
  financialKind: string;
  temporarilyExcluded: boolean;
  /** Held out of the totals by the value review (marts.contract_transactions_held; owner, 26 November 2026). */
  valueHeld: boolean;
  winners: { entityId: string; name: string | null }[];
}

export interface AwardNoticeDetail {
  caNoticeId: string;
  noticeNo: string | null;
  procedureType: string | null;
  acquisitionType: string | null;
  /** Date of THIS SEAP version (noticeStateDate, Bucharest day). SEAP
   * republishes an award notice under the same number when it adds call-offs,
   * so this is not the first publication. */
  versionDate: string | null;
  /** Earliest plausible contract date over every version of the notice (same
   * authority and notice number); null without one. */
  firstContractDate: string | null;
  /** Every archived version of the notice, oldest first (this one included). */
  versions: { caNoticeId: string; versionDate: string | null }[];
  // No estimate, as in ContractDetail (data audit F22).
  awardValueRon: number | null;
  lowestOfferRon: number | null;
  highestOfferRon: number | null;
  cpvCode: string | null;
  cpvName: string | null;
  authority: { entityId: string; name: string | null; county: string | null } | null;
  tedNoticeNo: string | null;
  nLots: number;
  /** The records under the table's filters (its column funnels); nLots when none. */
  nShown: number;
  totalContractValue: number | null;
  frameworkValue: number | null;
  /** The figures above as stored, for exact display (UX audit Z7-11). */
  /** The notice's own title in SEAP (rarely given). */
  awardTitle: string | null;
  /** The title most records of the notice carry, and how many carry it. */
  commonTitle: { title: string; n: number } | null;
  /** The award's signals (award_*), as on its contracts' pages. */
  flags: { code: string; severity: number | null; evidence: Record<string, unknown> | null }[];
  exact: { total: string | null; frameworks: string | null; award: string | null; lowestOffer: string | null; highestOffer: string | null;
    /** Every record's lei value, counted or not: equal to `total` when nothing of the notice stays out of the totals. */
    everyValue: string | null;
    /** `total` at the base year's prices (lib/price-index.ts) and the number of records it adds up. */
    totalReal?: string | null; nTotal?: number };
  lots: NoticeLot[];
  page: number;
  pageSize: number;
}

export async function getAwardNoticeDetail(
  caNoticeId: string,
  page = 1,
  pageSize = 50,
  filters: FilterState = {},
): Promise<AwardNoticeDetail | null> {
  const sql = db();
  const cid = /^\d+$/.test(caNoticeId) ? caNoticeId : "0";
  const head = (await sql`
    select a.id award_id, a.ca_notice_id, a.notice_no, a.procedure_type, a.acquisition_type, nullif(btrim(a.title), '') award_title,
           to_char(a.state_date at time zone 'Europe/Bucharest','YYYY-MM-DD') version_date, a.ron_contract_value,
           a.lowest_offer_value, a.highest_offer_value, a.cpv_code,
           (select name_ro from core.cpv_codes k where k.code = a.cpv_code) cpv_name,
           a.authority_entity_id, e.name_display auth_name, e.county auth_county,
           (select t.ted_notice_no from raw.ca_notice_ted t
            where t.ca_notice_id = a.ca_notice_id and t.ted_notice_no is not null limit 1) ted_no
    from core.awards a
    left join core.entities e on e.id = a.authority_entity_id
    where a.ca_notice_id = ${cid}
    limit 1
  `) as unknown as Record<string, unknown>[];
  const h = head[0];
  if (!h) return null;

  // Versions of the same notice: same authority and notice number (as the
  // award signals and frameworkHasCalloffs group them).
  const sameNotice = h["authority_entity_id"] != null && h["notice_no"] != null && h["notice_no"] !== ""
    ? sql`or (v.authority_entity_id = ${String(h["authority_entity_id"])} and v.notice_no = ${String(h["notice_no"])})` : sql``;
  const dated = (await sql`
    with versions as (
      select v.ca_notice_id, v.state_date from core.awards v where v.ca_notice_id = ${cid} ${sameNotice}
    )
    select (select to_char(min(c.contract_date) at time zone 'Europe/Bucharest','YYYY-MM-DD')
        from core.contracts c join versions v on v.ca_notice_id = c.ca_notice_id
        where ${contractDatePlausible(sql)}) first_contract_date,
      (select jsonb_agg(jsonb_build_object('caNoticeId', ca_notice_id::text,
          'versionDate', to_char(state_date at time zone 'Europe/Bucharest','YYYY-MM-DD'))
        order by state_date nulls first, ca_notice_id) from versions) versions
  `) as unknown as { first_contract_date: string | null; versions: { caNoticeId: string; versionDate: string | null }[] | null }[];

  // The title most of the notice's records carry (UX audit Z7-19, Z7-22): the notice's own name when SEAP gives it
  // none, and the line the record rows need not repeat. Compared without case or spacing.
  const common = (await sql`
    select min(btrim(title)) title, count(*)::int n from core.contracts
    where ca_notice_id = ${cid} and nullif(btrim(title), '') is not null
    group by lower(regexp_replace(btrim(title), '[[:space:]]+', ' ', 'g')) order by 2 desc, 1 limit 1
  `) as unknown as { title: string; n: number }[];
  // The award's signals, as on its contracts' pages: once per notice, on its latest version that meets the rule (Z7-18).
  const flags = (await sql`
    select distinct on (f.flag_code) f.flag_code, f.severity, f.evidence
    from core.awards v join core.flags f on f.subject_type = 'award' and f.subject_id = v.id
    where v.id = ${String(h["award_id"])} ${h["authority_entity_id"] != null && h["notice_no"] ? sql`or (v.authority_entity_id = ${String(h["authority_entity_id"])} and v.notice_no = ${String(h["notice_no"])})` : sql``}
    order by f.flag_code, v.state_date desc nulls last, v.ca_notice_id desc
  `) as unknown as Record<string, unknown>[];

  const agg = (await sql`
    select count(*)::int n,
      -- A contract the value review holds out of the totals stays out of the notice's sum too (26 November 2026); the
      -- table below lists it, marked.
      sum(${contractRonValue(sql)}) filter(where (${contractReportable(sql)}) and not ${contractTemporarilyExcluded(sql)}
        and not exists (select 1 from marts.contract_transactions_held h where h.contract_id = c.id)) total,
      sum(${contractRonValue(sql)}) filter(where ${contractKind(sql)}='framework') frameworks,
      sum(${contractRonValue(sql)}) every_value,
      -- The counted sum at the base year's prices (lib/price-index.ts), each contract by the year of its plausible date,
      -- and how many records it adds up: one record alone keeps its value.
      sum(${contractRonValue(sql)} * ${priceFactorSql(sql, sql`(case when ${contractDatePlausible(sql)} then to_char(c.contract_date at time zone 'Europe/Bucharest', 'YYYY') end)`)})
        filter(where (${contractReportable(sql)}) and not ${contractTemporarilyExcluded(sql)}
        and not exists (select 1 from marts.contract_transactions_held h where h.contract_id = c.id)) total_real,
      count(${contractRonValue(sql)}) filter(where (${contractReportable(sql)}) and not ${contractTemporarilyExcluded(sql)}
        and not exists (select 1 from marts.contract_transactions_held h where h.contract_id = c.id))::int n_total
    from core.contracts c where ca_notice_id = ${cid}
  `) as unknown as { n: number; total: string | null; frameworks: string | null; every_value: string | null; total_real: string | null; n_total: number }[];
  const nLots = Number(agg[0]?.n ?? 0);
  const offset = (Math.max(1, page) - 1) * pageSize;
  // The records under the table's column funnels (owner, 4 November 2026); the notice's totals above stay whole.
  const [lotChannel] = noticeLotsSource(sql, cid).channels;
  const none: ReturnType<DbSql> = sql`false`;
  const lotWhere = channelWhere(sql, lotChannel!, filters) ?? none;
  const filtered = Object.keys(filters).length > 0;
  const nShown = filtered
    ? Number(((await sql`select count(*)::int n from core.contracts c where ${lotWhere}`) as unknown as { n: number }[])[0]?.n ?? 0)
    : nLots;

  const lots = (await sql`
    select c.id, c.ca_notice_contract_id nat_id, c.contract_no, c.title, c.lots_caption,
           to_char(c.contract_date at time zone 'Europe/Bucharest','YYYY-MM-DD') contract_date,
           ${contractRonValue(sql)} contract_value, ${contractKind(sql)} financial_kind,
           ${contractTemporarilyExcluded(sql)} temporarily_excluded,
           exists (select 1 from marts.contract_transactions_held h where h.contract_id = c.id) value_held
    from core.contracts c
    where ${lotWhere}
    order by ${contractRonValue(sql)} desc nulls last, c.id
    limit ${pageSize} offset ${offset}
  `) as unknown as Record<string, unknown>[];

  const lotIds = lots.map((l) => String(l["id"]));
  const winnersByLot = new Map<string, { entityId: string; name: string | null }[]>();
  if (lotIds.length > 0) {
    const w = (await sql`
      select cw.contract_id, cw.entity_id, e.name_display
      from core.contract_winners cw
      left join core.entities e on e.id = cw.entity_id
      where cw.contract_id = any(${sql.array(lotIds)}::bigint[])
    `) as unknown as Record<string, unknown>[];
    for (const r of w) {
      const k = String(r["contract_id"]);
      const arr = winnersByLot.get(k) ?? [];
      arr.push({
        entityId: String(r["entity_id"]),
        name: (r["name_display"] as string | null) ?? null,
      });
      winnersByLot.set(k, arr);
    }
  }

  return {
    caNoticeId: cid,
    noticeNo: (h["notice_no"] as string | null) ?? null,
    procedureType: (h["procedure_type"] as string | null) ?? null,
    acquisitionType: (h["acquisition_type"] as string | null) ?? null,
    versionDate: (h["version_date"] as string | null) ?? null,
    firstContractDate: dated[0]?.first_contract_date ?? null,
    versions: dated[0]?.versions ?? [],
    awardValueRon: h["ron_contract_value"] != null ? Number(h["ron_contract_value"]) : null,
    lowestOfferRon: h["lowest_offer_value"] != null ? Number(h["lowest_offer_value"]) : null,
    highestOfferRon: h["highest_offer_value"] != null ? Number(h["highest_offer_value"]) : null,
    cpvCode: (h["cpv_code"] as string | null) ?? null,
    cpvName: (h["cpv_name"] as string | null) ?? null,
    authority:
      h["authority_entity_id"] != null
        ? {
            entityId: String(h["authority_entity_id"]),
            name: (h["auth_name"] as string | null) ?? null,
            county: (h["auth_county"] as string | null) ?? null,
          }
        : null,
    tedNoticeNo: (h["ted_no"] as string | null) ?? null,
    nLots,
    nShown,
    totalContractValue: agg[0]?.total != null ? Number(agg[0].total) : null,
    frameworkValue: agg[0]?.frameworks != null ? Number(agg[0].frameworks) : null,
    awardTitle: (h["award_title"] as string | null) ?? null,
    commonTitle: common[0] ? { title: common[0].title, n: Number(common[0].n) } : null,
    flags: flags.map((f) => ({ code: String(f["flag_code"]), severity: f["severity"] != null ? Number(f["severity"]) : null, evidence: (f["evidence"] as Record<string, unknown> | null) ?? null })),
    exact: {
      total: agg[0]?.total != null ? String(agg[0].total) : null,
      frameworks: agg[0]?.frameworks != null ? String(agg[0].frameworks) : null,
      award: h["ron_contract_value"] != null ? String(h["ron_contract_value"]) : null,
      lowestOffer: h["lowest_offer_value"] != null ? String(h["lowest_offer_value"]) : null,
      highestOffer: h["highest_offer_value"] != null ? String(h["highest_offer_value"]) : null,
      everyValue: agg[0]?.every_value != null ? String(agg[0].every_value) : null,
      totalReal: agg[0]?.total_real != null ? String(agg[0].total_real) : null,
      nTotal: Number(agg[0]?.n_total ?? 0),
    },
    lots: lots.map((l) => ({
      natId: String(l["nat_id"]),
      contractNo: (l["contract_no"] as string | null) ?? null,
      title: (l["title"] as string | null) ?? null,
      lotsCaption: (l["lots_caption"] as string | null) ?? null,
      contractDate: (l["contract_date"] as string | null) ?? null,
      contractValue: l["contract_value"] != null ? Number(l["contract_value"]) : null,
      financialKind: String(l["financial_kind"]),
      temporarilyExcluded: l["temporarily_excluded"] === true,
      valueHeld: l["value_held"] === true,
      winners: winnersByLot.get(String(l["id"])) ?? [],
    })),
    page: Math.max(1, page),
    pageSize,
  };
}

export interface NotableFinding {
  flagCode: string;
  subjectType: string;
  entityId: string | null;
  entityName: string | null;
  county: string | null;
  severity: number | null;
  totalRon: number;
}

/**
 * Home "Descoperiri recente": the largest flag instances, one per flag code —
 * biggest-money signals first, deduplicated so the teaser shows variety.
 */
export async function getNotableFindings(limit = 2): Promise<NotableFinding[]> {
  const sql = db();
  const rows = (await sql`
    select distinct on (flag_code)
      flag_code, subject_type, entity_id, entity_name, entity_county, severity, total_ron
    from marts.flag_instances
    where total_ron is not null and entity_name is not null
    order by flag_code, total_ron desc
  `) as unknown as {
    flag_code: string;
    subject_type: string;
    entity_id: string | null;
    entity_name: string | null;
    entity_county: string | null;
    severity: string | null;
    total_ron: string;
  }[];
  return rows
    .sort((a, b) => Number(b.total_ron) - Number(a.total_ron))
    .slice(0, limit)
    .map((r) => ({
      flagCode: r.flag_code,
      subjectType: r.subject_type,
      entityId: r.entity_id === null ? null : String(r.entity_id),
      entityName: r.entity_name,
      county: r.entity_county,
      severity: r.severity === null ? null : Number(r.severity),
      totalRon: Number(r.total_ron),
    }));
}

/** Total browsable risk-signal instances (home stat). */
export async function getFlagInstanceCount(): Promise<number> {
  const sql = db();
  const rows = (await sql`select count(*) n from core.flags where triggered`) as unknown as {
    n: string;
  }[];
  return Number(rows[0]?.n ?? 0);
}

