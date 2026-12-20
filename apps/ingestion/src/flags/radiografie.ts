import { contractKind, corroboratedCui, cuiCorroborated, isOnrcIdentityBirthDate, onrcIdentityBirthDate } from '@seap/db';
import type { DbSql } from "@seap/db";
import { DA_CPV_TYPE_PATTERN } from "@seap/domain";
import { PRICE_BASE_YEAR_COMMENT, REAL_TWIN_COMMENT, priceBaseYearSql, realRoundSql, realValueSql } from "../normalize/price-real.js";
import { assertCeilingEras, daThresholdDateSql, daThresholdKeySql } from "./thresholds.js";
import { METHODOLOGY_VERSION } from "./methodology.js";

/**
 * Radiografie marts — the structural lenses behind /entitati/{id}/radiografie
 * for contracting authorities. Precomputed for every authority so the page is
 * a lookup and "the same actors elsewhere" is a join, not a scan.
 *
 *   core.notice_meta            notice → acord-cadru / contract / SAD (from raw award-list)
 *   marts.supplier_dependency   authority × supplier: both shares, contracted vs invoiced
 *   marts.da_slicing            authority × supplier: densest 60-day window over the ceiling
 *   marts.lot_patterns          authority × CPV class: rotație / împărțire / măturare / consorțiu
 *   marts.pattern_elsewhere     member set → other authorities where they co-win
 *
 * Statistical thresholds live in RULES; legal ceilings share the canonical
 * domain registry and seeded database eras used by the annual flags.
 */
export const RULES = {
  /** a tender counts as "cu loturi" from this many contracts */
  minLots: 3,
  /** a pattern needs at least this many repetitions */
  minReps: 2,
  /** two winners are linked when they co-win in at least this many lot tenders */
  minShared: 2,
  /** direct-award slicing: same CPV class, within this many days */
  sliceWindowDays: 60,
  /** and at least this many awards whose sum exceeds the legal ceiling */
  sliceMinAwards: 3,
  /** an acord-cadru's value is a ceiling over up to this many years */
  frameworkYears: 4,
  /** dependency window: the last N full years with balance sheets */
  dependencyYears: 4,
} as const;

export type PatternKind = "rotatie" | "impartire" | "maturare" | "consortiu";
export type Strength = "puternic" | "mediu" | "slab";

export interface RadiografieReport {
  noticeMeta: number;
  supplierDependency: number;
  daSlicing: number;
  lotPatterns: number;
  patternElsewhere: number;
}

// ── core.notice_meta ────────────────────────────────────────────────────────

async function buildNoticeMeta(sql: DbSql): Promise<number> {
  await sql`
    create table if not exists core.notice_meta (
      notice_no text primary key,
      assignment_type text,
      has_subsequent boolean,
      updated_at timestamptz not null default now()
    )
  `;
  await sql`
    insert into core.notice_meta (notice_no, assignment_type, has_subsequent)
    select distinct on (payload->>'noticeNo')
           payload->>'noticeNo',
           payload->'sysContractAssigmentType'->>'text',
           nullif(payload->>'hasSubsequentContracts', '')::boolean
    from raw.raw_documents
    where source = 'elicitatie' and endpoint_version = 'award-list:v1'
      and payload->>'noticeNo' is not null
    order by payload->>'noticeNo', fetched_at desc
    on conflict (notice_no) do update
      set assignment_type = excluded.assignment_type,
          has_subsequent = excluded.has_subsequent,
          updated_at = now()
  `;
  const [r] = (await sql`select count(*)::int c from core.notice_meta`) as unknown as { c: number }[];
  return r!.c;
}

// ── marts.supplier_dependency ───────────────────────────────────────────────

/** The sums of supplier_dependency stored also at the base year's prices: `<name>_real` beside `<name>`. */
export const SUPPLIER_DEPENDENCY_REAL_COLUMNS = [
  "v_here_real", "da_here_real", "v_all_real", "v_total_real", "v_da_real", "c_frame_real", "c_plain_real",
  "v_total_joint_part_real", "v_total_joint_full_real",
] as const;

/**
 * The firm's portfolio (v_total) split for contracts with several winners (owner, 15 December 2026;
 * packages/db/src/joint-contracts.ts): the part of v_total that is estimated shares of such contracts, and their
 * whole value. The firm won alone v_total - v_total_joint_part and with other winners v_total_joint_full. Both have
 * a `_real` twin. v_here, v_total and the dependence they give stay on shares.
 */
export const SUPPLIER_DEPENDENCY_JOINT_COMMENTS = {
  v_total_joint_part: "The part of v_total that is estimated equal shares of contracts with several winners (SEAP publishes no part per winner).",
  v_total_joint_full: "The whole value of the firm's contracts with several winners, once per contract of the firm: what it won with other winners. Not additive across firms.",
} as const;

/** Exported so one mart can be built alone (a local rebuild, a timing); the stage builds it with the other lenses. */
export async function buildSupplierDependency(sql: DbSql): Promise<number> {
  const [fy] = (await sql`
    select max(year)::int y from reference.company_financials where net_turnover is not null
  `) as unknown as { y: number | null }[];
  const lastFin = fy?.y ?? new Date().getFullYear() - 1;
  const winTo = lastFin - 1; // last full year with balance sheets
  const winFrom = winTo - RULES.dependencyYears + 1;

  // The `_real` twins (owner, 10 December 2026; price-real.ts): each sum of this table at the base year's prices, over
  // the same records, each by the year of its own date (a contract row's `vr` beside its `v`; a direct acquisition
  // through its pair-year); an undated record keeps its value. Rounded once per sum, in the last select; v_all_real
  // is the sum of its two rounded parts, as v_all is of its two.
  const real = (value: ReturnType<DbSql>, date: ReturnType<DbSql>) => realValueSql(sql, value, sql`left(${date}, 4)`);
  const rounded = (sum: ReturnType<DbSql>) => realRoundSql(sql, sql`coalesce(${sum}, 0)`);
  await sql`drop table if exists marts.supplier_dependency`;
  await sql`
    create table marts.supplier_dependency as
    with c as (
      select ct.authority_id a, ct.supplier_id s, ct.closing_value v,
             ${real(sql`ct.closing_value`, sql`ct.finalization_date`)} vr,
             left(ct.finalization_date, 4)::int y,
             (${contractKind(sql, 'source_contract')}='framework') fr,
             ct.is_single_bidder sb, ct.tenders_received tr
      from marts.contract_transactions ct
      left join core.notice_meta m on m.notice_no = ct.notice_no
      left join core.contracts source_contract on source_contract.id = ct.contract_id
      where ct.authority_id is not null and ct.supplier_id is not null and ct.closing_value > 0
    ),
    pair as (
      select a, s,
             sum(v) v_here, count(*) n_here,
             sum(sb::int) ns_here, count(tr) nk_here,
             min(y) y0, max(y) y1,
             sum(v) filter (where y between ${winFrom} and ${winTo} and fr) c_frame,
             sum(v) filter (where y between ${winFrom} and ${winTo} and not fr) c_plain,
             sum(vr) v_here_real,
             sum(vr) filter (where y between ${winFrom} and ${winTo} and fr) c_frame_real,
             sum(vr) filter (where y between ${winFrom} and ${winTo} and not fr) c_plain_real
      from c group by a, s
    ),
    yrs as (
      select a, s, array_agg(distinct yy order by yy) yrs
      from c, generate_series(y, least(y + (case when fr then ${RULES.frameworkYears - 1} else 0 end), ${lastFin})) yy
      where y between ${winFrom} and ${winTo}
      group by a, s
    ),
    -- Every pair of either channel (owner, 2 November 2026): the radiography's relation chart and its table hold every
    -- supplier of the authority, its procedure contracts and its direct acquisitions, with no threshold. The firm's
    -- whole public portfolio counts both too: a firm whose only procedure contracts are with one authority is not
    -- "100%" dependent on it when dozens of others buy from it directly. Direct acquisitions as on the entity page:
    -- 0 < value ≤ 2 mil. lei.
    -- Summed by pair and year first (10 December 2026): the 20 million rows are grouped once, and the pair's and the
    -- firm's sums below read the few million pair-years. The same sums and counts as from the rows (numeric sums are
    -- exact), with the year at hand for the twins: one factor per pair-year instead of one per acquisition.
    da as (
      select authority_id a, supplier_id s, left(finalization_date, 4)::int y, sum(closing_value) v, count(*) n
      from marts.da_transactions
      where closing_value > 0 and closing_value <= 2000000 and authority_id is not null and supplier_id is not null
      group by 1, 2, 3
    ),
    da_pair as (
      select a, s, sum(v) da_here, sum(n)::bigint n_da, min(y) y0, max(y) y1,
             sum(${realValueSql(sql, sql`v`, sql`y::text`)}) da_here_real
      from da group by a, s
    ),
    pairs as (
      select a, s from pair union select a, s from da_pair
    ),
    sup as (
      select s, sum(v) v_total, coalesce(sum(v) filter (where is_da), 0) v_da, count(distinct a) n_auth,
             sum(vr) v_total_real, sum(vr) filter (where is_da) v_da_real,
             sum(jp) v_total_joint_part, sum(jf) v_total_joint_full,
             sum(jpr) v_total_joint_part_real, sum(jfr) v_total_joint_full_real
      from (
        -- jp, jf: on a contract with several winners, this firm's share and the contract's whole value; null otherwise.
        select supplier_id s, authority_id a, closing_value v, false is_da,
               ${real(sql`closing_value`, sql`finalization_date`)} vr,
               case when n_winners > 1 then closing_value end jp,
               case when n_winners > 1 then contract_value_full end jf,
               case when n_winners > 1 then ${real(sql`closing_value`, sql`finalization_date`)} end jpr,
               case when n_winners > 1 then ${real(sql`contract_value_full`, sql`finalization_date`)} end jfr
        from marts.contract_transactions where closing_value > 0 and supplier_id is not null
        union all
        select s, a, v, true, ${realValueSql(sql, sql`v`, sql`y::text`)}, null, null, null, null from da
      ) u
      group by s
    ),
    -- Once per firm, not per pair. MF figures only for a corroborated CUI (audit F03): a foreign number that
    -- passes the CUI checksum must not take another firm's turnover.
    firm as (
      select e.id s, e.name_display, e.county, ${corroboratedCui(sql, 'e')} cui
      from core.entities e where e.id in (select s from sup)
    ),
    fin_last as (
      select cui, max(net_turnover) turn_last, max(employees) emp_last
      from reference.company_financials where year = ${winTo} group by cui
    )
    select ap.a authority_id, ap.s supplier_id,
           f.name_display supplier_name, f.county, ep.is_foreign,
           coalesce(p.v_here, 0) v_here, coalesce(dp.da_here, 0) da_here,
           coalesce(p.v_here, 0) + coalesce(dp.da_here, 0) v_all,
           sup.v_total, sup.v_da, sup.n_auth,
           coalesce(p.n_here, 0) n_here, coalesce(dp.n_da, 0) n_da_here, coalesce(p.ns_here, 0) ns_here, coalesce(p.nk_here, 0) nk_here,
           least(p.y0, dp.y0) y0, greatest(p.y1, dp.y1) y1,
           coalesce(p.c_frame, 0) c_frame, coalesce(p.c_plain, 0) c_plain,
           y.yrs, w.turn_win, coalesce(w.ny_win, 0) ny_win, fl.turn_last, fl.emp_last,
           ${winFrom}::int win_from, ${winTo}::int win_to,
           ${rounded(sql`p.v_here_real`)} v_here_real, ${rounded(sql`dp.da_here_real`)} da_here_real,
           ${rounded(sql`p.v_here_real`)} + ${rounded(sql`dp.da_here_real`)} v_all_real,
           ${rounded(sql`sup.v_total_real`)} v_total_real, ${rounded(sql`sup.v_da_real`)} v_da_real,
           ${rounded(sql`p.c_frame_real`)} c_frame_real, ${rounded(sql`p.c_plain_real`)} c_plain_real,
           ${priceBaseYearSql(sql)} price_base_year,
           coalesce(sup.v_total_joint_part, 0) v_total_joint_part, coalesce(sup.v_total_joint_full, 0) v_total_joint_full,
           ${rounded(sql`sup.v_total_joint_part_real`)} v_total_joint_part_real, ${rounded(sql`sup.v_total_joint_full_real`)} v_total_joint_full_real
    from pairs ap
    join sup on sup.s = ap.s
    join firm f on f.s = ap.s
    left join pair p on p.a = ap.a and p.s = ap.s
    left join da_pair dp on dp.a = ap.a and dp.s = ap.s
    left join marts.entity_profile ep on ep.entity_id = ap.s and ep.role = 'supplier'
    left join yrs y on y.a = ap.a and y.s = ap.s
    -- the turnover of the years the pair's contracts cover: contract pairs only
    left join lateral (
      select sum(fc.net_turnover) turn_win, count(fc.net_turnover)::int ny_win
      from reference.company_financials fc where y.yrs is not null and fc.cui = f.cui and fc.year = any(y.yrs)
    ) w on true
    left join fin_last fl on fl.cui = f.cui
  `;
  await sql`alter table marts.supplier_dependency add primary key (authority_id, supplier_id)`;
  await sql`create index supplier_dependency_auth_v_idx on marts.supplier_dependency (authority_id, v_all desc)`;
  // The table is created again by every build, so its comments are written again too.
  for (const column of SUPPLIER_DEPENDENCY_REAL_COLUMNS)
    await sql.unsafe(`comment on column marts.supplier_dependency.${column} is '${REAL_TWIN_COMMENT}'`);
  await sql.unsafe(`comment on column marts.supplier_dependency.price_base_year is '${PRICE_BASE_YEAR_COMMENT}'`);
  for (const [column, comment] of Object.entries(SUPPLIER_DEPENDENCY_JOINT_COMMENTS))
    await sql.unsafe(`comment on column marts.supplier_dependency.${column} is '${comment.replace(/'/g, "''")}'`);
  const [r] = (await sql`select count(*)::int c from marts.supplier_dependency`) as unknown as { c: number }[];
  return r!.c;
}

// ── marts.da_slicing ────────────────────────────────────────────────────────

/** Exposed as a SELECT so regression fixtures can run under a read-only transaction. */
export function daSlicingSelectSql(sql: DbSql, tables: {
  transactions?: ReturnType<DbSql>; acquisitions?: ReturnType<DbSql>; thresholds?: ReturnType<DbSql>;
} = {}): ReturnType<DbSql> {
  const key = daThresholdKeySql(sql, sql`da.cpv_code`, sql`da.acquisition_type`);
  const date = daThresholdDateSql(sql, sql`da.publication_date`, sql`da.finalization_date`);
  return sql`
    with d as (
      select dt.authority_id a, dt.supplier_id s, left(btrim(da.cpv_code), 4) cls, dt.cpv_name,
             left(dt.finalization_date, 10)::date d, dt.closing_value v,
             th.key typ, th.value_num::numeric ceiling,
             da.publication_date is null date_fallback,
             nullif(btrim(da.acquisition_type), '') is null type_inferred
      from ${tables.transactions ?? sql`marts.da_transactions`} dt
      join ${tables.acquisitions ?? sql`core.direct_acquisitions`} da on da.sicap_da_id = dt.sicap_da_id
      join ${tables.thresholds ?? sql`core.risk_thresholds`} th on th.key = ${key}
        and (th.valid_from at time zone 'UTC')::date <= ${date}
        and (th.valid_to is null or (th.valid_to at time zone 'UTC')::date > ${date})
      where not dt.value_suspect and dt.closing_value > 0 and dt.closing_value < th.value_num
        and dt.authority_id is not null and dt.supplier_id is not null
        and btrim(da.cpv_code) ~ ${DA_CPV_TYPE_PATTERN}
        and dt.finalization_date is not null
        -- This pattern reads the catalogue's accepted offers only, also after rf-2026.27: its window is in purchase
        -- days, and an offline acquisition (award notice) has only the day its notice was published.
        and dt.award_notice_id is null
    ),
    w as (
      select a, s, cls, typ, cpv_name, d, v,
             count(*) over win n,
             sum(v) over win sm,
             max(d) over win d1,
             max(ceiling) over win ceiling,
             count(*) filter (where date_fallback) over win date_fallback_count,
             count(*) filter (where type_inferred) over win type_inferred_count
      from d
      window win as (partition by a, s, cls, typ order by d
                     range between current row and ${RULES.sliceWindowDays + " days"}::interval following)
    ),
    scored as (
      select a, s, cls, typ, cpv_name, d d0, d1, n, sm, ceiling, date_fallback_count, type_inferred_count
      from w where n >= ${RULES.sliceMinAwards}
    ),
    best as (
      select distinct on (a, s) a, s, cls, typ, cpv_name, d0, d1, n, sm, ceiling, sm / ceiling ratio,
        date_fallback_count, type_inferred_count
      from scored where sm > ceiling
      order by a, s, sm / ceiling desc, d0, cls, typ, cpv_name
    ),
    tot as (
      select authority_id a, supplier_id s, count(*) n_total, sum(closing_value) v_total, max(supplier_name) supplier_name
      from ${tables.transactions ?? sql`marts.da_transactions`} where not value_suspect and closing_value > 0 group by 1, 2
    )
    select b.a authority_id, b.s supplier_id, t.supplier_name,
           b.cls cpv_class, b.cpv_name, b.d0, b.d1, b.n, b.sm sum_window, b.ceiling, b.ratio,
           b.typ acquisition_type, b.date_fallback_count, b.type_inferred_count,
           ${METHODOLOGY_VERSION}::text methodology_version,
           t.n_total, t.v_total
    from best b join tot t on t.a = b.a and t.s = b.s
  `;
}

async function buildDaSlicing(sql: DbSql): Promise<number> {
  await sql`drop table if exists marts.da_slicing`;
  await sql`create table marts.da_slicing as ${daSlicingSelectSql(sql)}`;
  await sql`alter table marts.da_slicing add primary key (authority_id, supplier_id)`;
  await sql`create index da_slicing_auth_ratio_idx on marts.da_slicing (authority_id, ratio desc)`;
  const [r] = (await sql`select count(*)::int c from marts.da_slicing`) as unknown as { c: number }[];
  return r!.c;
}

// ── marts.lot_patterns + marts.pattern_elsewhere ────────────────────────────

interface CRow {
  authority_id: string;
  notice_no: string;
  contract_id: string;
  supplier_id: string;
  supplier_name: string;
  cls: string;
  /** Null when the source contract date is before the archive (undated). */
  d: string | null;
  n_winners: number;
  single: boolean | null;
  vfull: string | null;
  v: string | null;
}

interface Winner {
  key: string; // sorted member ids joined by '+'
  ids: string[];
  names: string[];
}

interface Tender {
  notice: string;
  /** Earliest dated contract; UNDATED when none of its contracts has a usable date. */
  d: string;
  lots: number;
  v: number;
  cells: Map<string, { w: Winner; lots: number; single: number; known: number; v: number }>;
}

export interface PatternRow {
  authority_id: string;
  cpv_class: string;
  kind: PatternKind;
  set_key: string;
  member_ids: string[];
  member_names: string[];
  reps: number;
  n_lot_tenders: number;
  value: number;
  single: number;
  known: number;
  strength: Strength;
  shared_admin: string | null;
  y0: string;
  y1: string;
  notices: string[];
}

/** Sorts after every real date, so undated tenders keep their former last place. */
const UNDATED = "9999";

/** Year span of the dated tenders only; ["", ""] when none is dated. */
function yearSpan(dates: string[]): [string, string] {
  const known = dates.filter((d) => d !== UNDATED).sort();
  return known.length ? [known[0]!.slice(0, 4), known[known.length - 1]!.slice(0, 4)] : ["", ""];
}

function strength(p: { reps: number; big: boolean; proved: boolean }): Strength {
  if (p.proved || p.reps >= 3) return "puternic";
  if (p.reps >= RULES.minReps && p.big) return "mediu";
  return "slab";
}

/** One authority's contracts → its repeated lot patterns (shared_admin filled later). */
export function detectPatterns(rows: CRow[]): Omit<PatternRow, "shared_admin">[] {
  const out: Omit<PatternRow, "shared_admin">[] = [];
  const byCls = new Map<string, CRow[]>();
  for (const r of rows) {
    if (!r.cls) continue;
    let l = byCls.get(r.cls);
    if (!l) byCls.set(r.cls, (l = []));
    l.push(r);
  }
  for (const [cls, crows] of byCls) {
    // contracts → winner (consortium = one winner), tenders → contracts
    const byNotice = new Map<string, Map<string, CRow[]>>();
    for (const r of crows) {
      let n = byNotice.get(r.notice_no);
      if (!n) byNotice.set(r.notice_no, (n = new Map()));
      let c = n.get(r.contract_id);
      if (!c) n.set(r.contract_id, (c = []));
      c.push(r);
    }
    const winners = new Map<string, Winner>();
    const winnerOf = (members: CRow[]): Winner => {
      const ms = [...new Map(members.map((m) => [m.supplier_id, m])).values()].sort((a, b) =>
        a.supplier_id.localeCompare(b.supplier_id),
      );
      const key = ms.map((m) => m.supplier_id).join("+");
      let w = winners.get(key);
      if (!w) winners.set(key, (w = { key, ids: ms.map((m) => m.supplier_id), names: ms.map((m) => m.supplier_name) }));
      return w;
    };
    const all: Tender[] = [];
    for (const [notice, contracts] of byNotice) {
      const t: Tender = { notice, d: UNDATED, lots: contracts.size, v: 0, cells: new Map() };
      for (const members of contracts.values()) {
        const w = winnerOf(members);
        const first = members[0]!;
        const v = Number(first.vfull ?? first.v ?? 0);
        if (first.d && first.d < t.d) t.d = first.d;
        t.v += v;
        let c = t.cells.get(w.key);
        if (!c) t.cells.set(w.key, (c = { w, lots: 0, single: 0, known: 0, v: 0 }));
        c.lots += 1;
        c.v += v;
        if (first.single !== null) {
          c.known += 1;
          if (first.single) c.single += 1;
        }
      }
      all.push(t);
    }
    all.sort((a, b) => a.d.localeCompare(b.d));
    const lotTenders = all.filter((t) => t.lots >= RULES.minLots);

    // ── stable consortia (any lot count) ──
    const cons = new Map<string, { w: Winner; notices: Set<string>; v: number; ds: string[] }>();
    for (const t of all) {
      for (const c of t.cells.values()) {
        if (c.w.ids.length < 2) continue;
        let s = cons.get(c.w.key);
        if (!s) cons.set(c.w.key, (s = { w: c.w, notices: new Set(), v: 0, ds: [] }));
        s.notices.add(t.notice);
        s.v += c.v;
        s.ds.push(t.d);
      }
    }
    for (const s of cons.values()) {
      if (s.notices.size < 3) continue;
      const [y0, y1] = yearSpan(s.ds);
      out.push({
        authority_id: rows[0]!.authority_id,
        cpv_class: cls,
        kind: "consortiu",
        set_key: s.w.key,
        member_ids: s.w.ids,
        member_names: s.w.names,
        reps: s.notices.size,
        n_lot_tenders: lotTenders.length,
        value: s.v,
        single: 0,
        known: 0,
        strength: strength({ reps: s.notices.size, big: false, proved: false }),
        y0,
        y1,
        notices: [...s.notices],
      });
    }
    if (lotTenders.length === 0) continue;

    // ── sweeps: one winner takes every lot, repeatedly ──
    const sweeps = new Map<string, { w: Winner; ts: Tender[]; v: number }>();
    for (const t of lotTenders) {
      if (t.cells.size !== 1) continue;
      const c = [...t.cells.values()][0]!;
      let s = sweeps.get(c.w.key);
      if (!s) sweeps.set(c.w.key, (s = { w: c.w, ts: [], v: 0 }));
      s.ts.push(t);
      s.v += c.v;
    }

    // ── groups: winners linked when they co-win ≥minShared lot tenders ──
    const firmCols = new Map<string, Set<number>>();
    lotTenders.forEach((t, i) => {
      for (const k of t.cells.keys()) {
        let s = firmCols.get(k);
        if (!s) firmCols.set(k, (s = new Set()));
        s.add(i);
      }
    });
    const keys = [...firmCols.keys()];
    const parent = new Map(keys.map((k) => [k, k]));
    const find = (x: string): string => {
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r)!;
      parent.set(x, r);
      return r;
    };
    for (let i = 0; i < keys.length; i++)
      for (let j = i + 1; j < keys.length; j++) {
        const a = firmCols.get(keys[i]!)!,
          b = firmCols.get(keys[j]!)!;
        let shared = 0;
        for (const x of a) if (b.has(x)) shared++;
        if (shared >= RULES.minShared) parent.set(find(keys[i]!), find(keys[j]!));
      }
    const comp = new Map<string, string[]>();
    for (const k of keys) {
      const r = find(k);
      let l = comp.get(r);
      if (!l) comp.set(r, (l = []));
      l.push(k);
    }
    const grouped = new Set<string>();
    for (const g of comp.values()) {
      if (g.length < 2) continue;
      const common = [...firmCols.get(g[0]!)!].filter((i) => g.every((k) => firmCols.get(k)!.has(i)));
      if (common.length < RULES.minReps) continue;
      const full = common.every(
        (i) => g.reduce((s, k) => s + (lotTenders[i]!.cells.get(k)?.lots ?? 0), 0) === lotTenders[i]!.lots,
      );
      if (g.length < 3 && !full) continue;
      let single = 0,
        known = 0,
        v = 0;
      for (const i of common)
        for (const k of g) {
          const c = lotTenders[i]!.cells.get(k)!;
          single += c.single;
          known += c.known;
          v += c.v;
        }
      const memberIds = [...new Set(g.flatMap((k) => firmCols.has(k) ? k.split("+") : []))].sort();
      const names = memberIds.map((id) => {
        for (const w of winners.values()) {
          const i = w.ids.indexOf(id);
          if (i >= 0) return w.names[i]!;
        }
        return id;
      });
      g.forEach((k) => grouped.add(k));
      const [y0, y1] = yearSpan(common.map((i) => lotTenders[i]!.d));
      out.push({
        authority_id: rows[0]!.authority_id,
        cpv_class: cls,
        kind: g.length >= 3 ? "rotatie" : "impartire",
        set_key: memberIds.join("+"),
        member_ids: memberIds,
        member_names: names,
        reps: common.length,
        n_lot_tenders: lotTenders.length,
        value: v,
        single,
        known,
        strength: strength({ reps: common.length, big: g.length >= 3, proved: single >= 2 }),
        y0,
        y1,
        notices: common.map((i) => lotTenders[i]!.notice),
      });
    }
    for (const s of sweeps.values()) {
      if (s.ts.length < RULES.minReps || grouped.has(s.w.key)) continue;
      const [y0, y1] = yearSpan(s.ts.map((t) => t.d));
      out.push({
        authority_id: rows[0]!.authority_id,
        cpv_class: cls,
        kind: "maturare",
        set_key: s.w.key,
        member_ids: s.w.ids,
        member_names: s.w.names,
        reps: s.ts.length,
        n_lot_tenders: lotTenders.length,
        value: s.v,
        single: 0,
        known: 0,
        strength: strength({ reps: s.ts.length, big: true, proved: false }),
        y0,
        y1,
        notices: s.ts.map((t) => t.notice),
      });
    }
  }
  return out;
}

export interface AdminRepRow {
  id: string;
  person_name: string | null;
  birth_date: string | null;
  snapshot_date?: string | null;
}

/**
 * entity id → (person identity → display name) for ONRC administrator rows.
 * The identity is name + birth date: person_key also carries the birth
 * locality, whose spelling drifts between filings. A row without a birth date
 * is never an identity (audit F32): its key would be the name alone, which
 * merges namesakes and links firms through a legal-person administrator or an
 * insolvency practitioner. Same for a placeholder (1910-01-01, 1910-10-10) or
 * implausible birth date (audit F37): namesakes would share it.
 * Same rule as net_shared_admin and getCompanyReps.
 */
export function adminsByEntity(reps: AdminRepRow[]): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const r of reps) {
    if (!r.person_name || !isOnrcIdentityBirthDate(r.birth_date, r.snapshot_date)) continue;
    const key = `${r.person_name.toLowerCase()}|${r.birth_date}`;
    let m = out.get(r.id);
    if (!m) out.set(r.id, (m = new Map()));
    const prev = m.get(key);
    if (prev === undefined || r.person_name > prev) m.set(key, r.person_name);
  }
  return out;
}

/** Names of administrators shared by at least two members, or null. */
export function sharedAdminNames(memberIds: string[], personsOf: Map<string, Map<string, string>>): string | null {
  const count = new Map<string, { n: number; name: string }>();
  for (const id of new Set(memberIds))
    for (const [k, name] of personsOf.get(id) ?? []) {
      const c = count.get(k) ?? { n: 0, name };
      c.n++;
      count.set(k, c);
    }
  const hits = [...count.values()].filter((c) => c.n >= 2).map((c) => c.name);
  return hits.length ? hits.join("; ") : null;
}

async function buildLotPatterns(sql: DbSql, log: (m: string) => void): Promise<[number, number]> {
  const patterns: Omit<PatternRow, "shared_admin">[] = [];
  let cur: CRow[] = [];
  let n = 0;
  const flush = () => {
    if (cur.length) patterns.push(...detectPatterns(cur));
    cur = [];
  };
  const q = sql`
    select authority_id::text, notice_no, contract_id::text, supplier_id::text, supplier_name,
           left(cpv_code, 4) cls, left(finalization_date, 10) d, n_winners,
           is_single_bidder single, contract_value_full vfull, closing_value v
    from marts.contract_transactions
    where authority_id is not null and supplier_id is not null and notice_no is not null
    order by authority_id
  `;
  for await (const batch of q.cursor(20_000)) {
    for (const r of batch as unknown as CRow[]) {
      if (cur.length && cur[0]!.authority_id !== r.authority_id) flush();
      cur.push(r);
      n++;
    }
  }
  flush();
  log(`lot patterns: ${n} contracts scanned, ${patterns.length} patterns`);

  // shared administrators inside multi-member sets (ONRC)
  const memberIds = [...new Set(patterns.filter((p) => p.member_ids.length > 1).flatMap((p) => p.member_ids))];
  const reps = memberIds.length
    ? ((await sql`
        select distinct e.id::text id, r.person_name, r.birth_date::text birth_date,
               r.snapshot_date::text snapshot_date
        from core.entities e
        join reference.company_reps r on r.cui = e.cui_canonical
        where e.id = any(${sql.array(memberIds)}::bigint[])
          and r.calitate ilike '%administrator%' and ${onrcIdentityBirthDate(sql, 'r')}
          and ${cuiCorroborated(sql, 'e')}
      `) as unknown as AdminRepRow[])
    : [];
  const personsOf = adminsByEntity(reps);
  const rows: PatternRow[] = patterns.map((p) => {
    const shared = p.member_ids.length > 1 ? sharedAdminNames(p.member_ids, personsOf) : null;
    const st = shared ? "puternic" : p.strength;
    return { ...p, shared_admin: shared, strength: st };
  });

  await sql`drop table if exists marts.lot_patterns`;
  await sql`
    create table marts.lot_patterns (
      id serial primary key,
      authority_id bigint not null,
      cpv_class text not null,
      kind text not null,
      set_key text not null,
      member_ids bigint[] not null,
      member_names text[] not null,
      reps int not null,
      n_lot_tenders int not null,
      value numeric not null,
      single int not null,
      known int not null,
      strength text not null,
      shared_admin text,
      y0 text, y1 text,
      notices text[] not null
    )
  `;
  for (let i = 0; i < rows.length; i += 1000) {
    const chunk = rows.slice(i, i + 1000).map((r) => ({
      authority_id: r.authority_id,
      cpv_class: r.cpv_class,
      kind: r.kind,
      set_key: r.set_key,
      member_ids: r.member_ids,
      member_names: r.member_names,
      reps: r.reps,
      n_lot_tenders: r.n_lot_tenders,
      value: r.value,
      single: r.single,
      known: r.known,
      strength: r.strength,
      shared_admin: r.shared_admin,
      y0: r.y0,
      y1: r.y1,
      notices: r.notices,
    }));
    await sql`insert into marts.lot_patterns ${sql(chunk)}`;
  }
  await sql`create index lot_patterns_auth_idx on marts.lot_patterns (authority_id)`;
  await sql`create index lot_patterns_set_idx on marts.lot_patterns (set_key)`;

  // ── elsewhere: same set co-winning at other authorities ──
  const sets = new Map<string, string[]>();
  for (const r of rows) sets.set(r.set_key, r.member_ids);
  const allMembers = [...new Set([...sets.values()].flat())];
  const memberContracts = allMembers.length
    ? ((await sql`
        select supplier_id::text s, authority_id::text a, authority_name, notice_no, contract_id::text c,
               left(finalization_date, 4) y, coalesce(contract_value_full, closing_value, 0)::float8 v
        from marts.contract_transactions
        where supplier_id = any(${sql.array(allMembers)}::bigint[]) and authority_id is not null
      `) as unknown as { s: string; a: string; authority_name: string; notice_no: string; c: string; y: string | null; v: number }[])
    : [];
  // notice → (authority, members present, contracts, value, year)
  const byNotice = new Map<
    string,
    { a: string; an: string; members: Set<string>; contracts: Set<string>; v: number; y: string }
  >();
  const memberNotices = new Map<string, Set<string>>();
  for (const r of memberContracts) {
    let n = byNotice.get(r.notice_no);
    if (!n) byNotice.set(r.notice_no, (n = { a: r.a, an: r.authority_name, members: new Set(), contracts: new Set(), v: 0, y: r.y ?? "" }));
    else if (!n.y && r.y) n.y = r.y; // undated contracts give the notice no year
    n.members.add(r.s);
    if (!n.contracts.has(r.c)) {
      n.contracts.add(r.c);
      n.v += r.v;
    }
    let mn = memberNotices.get(r.s);
    if (!mn) memberNotices.set(r.s, (mn = new Set()));
    mn.add(r.notice_no);
  }
  const elsewhere: {
    set_key: string;
    authority_id: string;
    authority_name: string;
    n_notices: number;
    value: number;
    y0: string;
    y1: string;
  }[] = [];
  const homeOf = new Map<string, Set<string>>();
  for (const r of rows) {
    let h = homeOf.get(r.set_key);
    if (!h) homeOf.set(r.set_key, (h = new Set()));
    h.add(r.authority_id);
  }
  for (const [key, members] of sets) {
    const homes = homeOf.get(key)!;
    const seen = new Set<string>();
    const perAuth = new Map<string, { an: string; n: number; v: number; y0: string; y1: string }>();
    for (const m of members)
      for (const nn of memberNotices.get(m) ?? []) {
        if (seen.has(nn)) continue;
        seen.add(nn);
        const t = byNotice.get(nn)!;
        if (homes.has(t.a)) continue;
        let present = 0;
        for (const x of members) if (t.members.has(x)) present++;
        const ok = members.length > 1 ? present >= 2 : t.contracts.size >= RULES.minLots;
        if (!ok) continue;
        let p = perAuth.get(t.a);
        if (!p) perAuth.set(t.a, (p = { an: t.an, n: 0, v: 0, y0: t.y, y1: t.y }));
        p.n++;
        p.v += t.v;
        if (t.y && (!p.y0 || t.y < p.y0)) p.y0 = t.y;
        if (t.y > p.y1) p.y1 = t.y;
      }
    for (const [a, p] of perAuth)
      elsewhere.push({ set_key: key, authority_id: a, authority_name: p.an, n_notices: p.n, value: p.v, y0: p.y0, y1: p.y1 });
  }
  await sql`drop table if exists marts.pattern_elsewhere`;
  await sql`
    create table marts.pattern_elsewhere (
      set_key text not null,
      authority_id bigint not null,
      authority_name text,
      n_notices int not null,
      value numeric not null,
      y0 text, y1 text,
      primary key (set_key, authority_id)
    )
  `;
  for (let i = 0; i < elsewhere.length; i += 1000) {
    await sql`insert into marts.pattern_elsewhere ${sql(elsewhere.slice(i, i + 1000))}`;
  }
  return [rows.length, elsewhere.length];
}

export async function runRadiografieMarts(
  sql: DbSql,
  opts: { log?: (m: string) => void } = {},
): Promise<RadiografieReport> {
  // Publish every structural lens together; a failed rebuild preserves the
  // previous tables instead of leaving a dropped or partly populated lens.
  return sql.begin(async (tx) => {
    await tx`set local time zone 'Europe/Bucharest'`;
    return buildRadiografieMarts(tx as unknown as DbSql, opts);
  });
}

async function buildRadiografieMarts(
  sql: DbSql,
  opts: { log?: (m: string) => void },
): Promise<RadiografieReport> {
  const log = opts.log ?? (() => {});
  await assertCeilingEras(sql);
  const t0 = Date.now();
  const noticeMeta = await buildNoticeMeta(sql);
  log(`notice_meta: ${noticeMeta} (${Math.round((Date.now() - t0) / 1000)}s)`);
  const supplierDependency = await buildSupplierDependency(sql);
  log(`supplier_dependency: ${supplierDependency} (${Math.round((Date.now() - t0) / 1000)}s)`);
  const daSlicing = await buildDaSlicing(sql);
  log(`da_slicing: ${daSlicing} (${Math.round((Date.now() - t0) / 1000)}s)`);
  const [lotPatterns, patternElsewhere] = await buildLotPatterns(sql, log);
  log(`lot_patterns: ${lotPatterns}, pattern_elsewhere: ${patternElsewhere} (${Math.round((Date.now() - t0) / 1000)}s)`);
  return { noticeMeta, supplierDependency, daSlicing, lotPatterns, patternElsewhere };
}
