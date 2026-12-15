// An adjusted run reads the marts through their twins and conditions on the source's value (adjusted.ts).
import { adjusting, martAs, sourceValueColumn, wholeValue } from "./adjusted";
import type { DbSql } from "@seap/db";
import type { Dataset } from "./spec";
import { sumDecimalStrings } from "./evidence";
import { andAll, ownCountySql, populationReadsValue, rowPredicates, seatOf, type PredicateCtx } from "./predicates";
import { jointRows } from "./joint";
import { jointRollupReady } from "./rollups";
/** A condition reads the whole purchase's value (its size, or a precise selection's value bound): the union carries it. */
const readsWhole = (ctx: PredicateCtx): boolean => ctx.purchaseValueMin !== null || ctx.purchaseValueMax !== null || populationReadsValue(ctx.population);
import {
  DEPENDENCE_PAIR_SHARE, FIRM_SHARE_MIN, FIRM_SHARE_TOTAL, NETWORK_LISTS, NETWORK_ROWS, RELATION_SIGNALS, networkGroupOf,
  type NetworkData, type NetworkGroup, type NetworkList, type NetworkListData, type NetworkPartner, type NetworkRow,
} from "./network-shared";
import { SANKEY_DOMAINS, SANKEY_PARTNERS, SANKEY_REST, SANKEY_SHOWN, type SankeyData, type SankeyDomain, type SankeyFlow, type SankeyPartner } from "./sankey-shared";

/*
 * The relations of one entity (plan §4.8, §4.9, F4): network-2 and sankey-2,
 * and the partners a network's group or its signals select for the sources
 * (runRows). Every condition comes from lib/ask/predicates.ts, so the answer,
 * its sources and its CSV read the same rows.
 *
 * Both read the two channels at once (relationUnion), the channel of the
 * question being a condition of its own (`src`): the network's groups are of
 * the whole relation, and both answers give the strip each channel's share in
 * the same selection, in one pass over the entity's records.
 */

type Fragment = ReturnType<DbSql>;

/**
 * The records of both channels with what a relation reads besides the slim
 * union (compile.ts txAggFragment): the contract's number of winners and its
 * id (a direct acquisition has one winner and no contract), the procedure
 * (F3, contracts only) and, when asked, the size of the whole purchase. The
 * direct acquisitions' columns are those of their covering id indexes, so
 * their side is read index-only.
 */
export function relationUnion(sql: DbSql, full = false): Fragment {
  const fullDa = full ? sql`, null::numeric as contract_value_full` : sql``;
  const fullContracts = full ? sql`, contract_value_full` : sql``;
  return sql`(
    select authority_id, supplier_id, county, cpv_code, closing_value, finalization_date,
           null::boolean as is_single_bidder, null::text as procedure_type, 1 as n_winners, null::bigint as contract_id, 'da'::text as src${fullDa}${sourceValueColumn(sql)}
    from ${martAs(sql, "da_transactions")}
    union all
    select authority_id, supplier_id, county, cpv_code, closing_value, finalization_date,
           is_single_bidder, procedure_type, n_winners, contract_id, 'contracts'::text${fullContracts}${sourceValueColumn(sql)}
    from ${martAs(sql, "contract_transactions")}
  )`;
}

/**
 * The conditions of the whole relation (network final §3.1, plan §4.8 `rel`):
 * the analysis population (a positive value, direct acquisitions up to the
 * ceiling, the contracts' reporting), the precise selection with its
 * exclusions and the partners' own conditions (their seat, size, kind, place,
 * administrator), on every channel, without the period, the domain, the kind,
 * procedure and size of the purchase or the single bidder: those only pick
 * what is listed. The record threshold of an old link stays the selection's.
 */
export function relationCtx(ctx: PredicateCtx): PredicateCtx {
  return {
    ...ctx, cpvPrefixes: [], cpvExclude: [], purchaseKind: null, procedure: null, purchaseValueMin: null, purchaseValueMax: null,
    singleBidder: false, yearFrom: null, yearTo: null, monthFrom: null, monthTo: null, trendMonths: null, seriesMonths: null,
    plafond: "da-branch", minimumRecords: null,
  };
}

/**
 * The question's selection on the relation union: its channel, every condition of its records (the period
 * with `years`), and an old link's record threshold (`threshold`: groupPredicates over the question's channel).
 */
export function selectionCond(sql: DbSql, ctx: PredicateCtx, dataset: Dataset, opts: { years: boolean; threshold?: readonly Fragment[] }): Fragment {
  const parts = rowPredicates(ctx, { years: opts.years });
  if (dataset !== "all") parts.push(sql`d.src = ${dataset}`);
  return andAll(sql, [...parts, ...(opts.threshold ?? [])]);
}

const partnerOf = (sql: DbSql, focalRole: "authority" | "supplier") => focalRole === "authority" ? sql`d.supplier_id` : sql`d.authority_id`;
const focalOf = (sql: DbSql, focalRole: "authority" | "supplier") => focalRole === "authority" ? sql`d.authority_id` : sql`d.supplier_id`;
/** The year of a record, null when its date has none. */
const yearOf = (sql: DbSql) => sql`case when substr(d.finalization_date, 1, 4) ~ '^[0-9]{4}$' then substr(d.finalization_date, 1, 4)::int end`;

/*
 * Contracts with several winners (owner, 15 December 2026; joint.ts). Around a firm every number is the firm's own:
 * its records at each institution, each contract at its whole value, so nothing is counted twice and the lists, their
 * totals and the flows add up (`own` on the answer; `joint` is then the whole value of the contracts won with other
 * winners). Around an institution the partners are how its money divides between firms: the values stay the estimated
 * equal shares, and a count over several firms counts a contract once (sharedRows). The signals read the shares in
 * both cases, as before. The firm's own reading waits on the first build with the rollups' columns, as every other
 * answer does (jointRollupReady), so a firm's network and its total never disagree.
 */

/** One winner's row of a contract with several winners, with the selections it is in. */
interface SharedRow { pid: string; cid: string; stem?: string | null; sel: boolean; per: boolean; ev: boolean }
/**
 * The centre institution's rows of contracts with several winners in `where` (a few thousand at most: 4.2 thousand
 * for the institution with the most, on the local copy of 15 December 2026), on its id index. `stem`: the flow's domain.
 */
async function sharedRows(s: DbSql, where: Fragment, flags: { sel: Fragment; per: Fragment; ev: Fragment }, stem?: Fragment): Promise<SharedRow[]> {
  return (await s`
    select x.* from (
      select d.supplier_id::text pid, d.contract_id::text cid${stem ? s`, ${stem} stem` : s``},
             coalesce(${flags.sel}, false) sel, coalesce(${flags.per}, false) per, coalesce(${flags.ev}, false) ev
      from ${jointRows(s)} d where ${where}
    ) x where x.sel or x.per or x.ev
  `) as unknown as SharedRow[];
}
/** How many of `rows` are beyond one per contract: what a sum of the firms' own counts holds too much. */
function sharedExtra(rows: readonly SharedRow[], keep: (row: SharedRow) => boolean): number {
  const contracts = new Set<string>();
  let n = 0;
  for (const row of rows) if (keep(row)) { n++; contracts.add(row.cid); }
  return n - contracts.size;
}

/**
 * The official signals on the relation of each partner `p.pid` with the
 * centre (network final §3.4): a possible split of this pair, a shared
 * representative of the firm at this institution and, with an institution in
 * the centre, the firm's dependence on it (direct acquisitions, contracts):
 * a dependence counts here when the pair holds at least 85% of the signal's
 * total. The lists of examples (da_round, award_single_bid…) are not complete
 * lists and never count.
 */
function relationSignals(sql: DbSql, focalRole: "authority" | "supplier", focalId: string): Fragment {
  const authority = focalRole === "authority" ? sql`${focalId}::bigint` : sql`p.pid`;
  const supplier = focalRole === "authority" ? sql`p.pid` : sql`${focalId}::bigint`;
  const dependence = focalRole === "authority" ? sql`
      or (f.flag_code = 'da_dependence' and f.entity_id = p.pid and p.vrda >= ${DEPENDENCE_PAIR_SHARE} * f.total_ron)
      or (f.flag_code = 'award_dependence' and f.entity_id = p.pid and p.vrct >= ${DEPENDENCE_PAIR_SHARE} * f.total_ron)` : sql``;
  return sql`(
    select coalesce(array_agg(distinct f.flag_code), '{}') from marts.flag_instances f
    where (f.flag_code = 'da_split' and f.entity_id = ${authority} and f.partner_id = ${supplier})
       or (f.flag_code = 'net_shared_admin' and f.entity_id = ${supplier} and f.partner_id = ${authority})${dependence}
  )`;
}

export interface RelationQuery {
  /** The question's conditions (runSpec's `w`, runRows' `ctx`). */
  ctx: PredicateCtx;
  dataset: Dataset;
  focalRole: "authority" | "supplier";
  focalId: string;
  /** The record threshold of an old link (groupPredicates over the question's channel), applied to the selection. */
  threshold?: readonly Fragment[];
  /** The question on every channel (the strip's shares), null where a channel is the question itself (a procedure, a single bidder). */
  every: PredicateCtx | null;
}

interface PartnerRow {
  pid: string; y0: number | null; y1: number | null; yrs: number[] | null; vr: string; vrw: string; vrda: string; vrct: string;
  vs: string; ns: string; cs: string; vp: string; np: string; cp: string;
  eda: string; nda: string; ect: string; nct: string;
  nm: string | null; co: string | null; emp: number | null; ft: string | null; sig: string[];
}

/**
 * Every partner of the centre, grouped once (plan §4.8 `rel`, `sel`): the
 * whole relation's first and last year, its years and its value per channel;
 * the selection's value, records and value from contracts with several winners,
 * without the period (`s`: a group's) and with it (`p`: „Toți”'s); each
 * channel in the selection on every channel (`e`); the partner's profile and
 * the signals on the relation. One scan of the centre's records on its id
 * indexes, summed first by partner, year, channel, several winners and the
 * three selections (a few rows per partner: a large firm's 466 thousand
 * records come down to about 40 thousand), then by partner.
 * `whole`: the build holds a firm's own totals. Around a firm every sum is then of whole contracts, but the two the
 * signals read (vrda, vrct: the shares); around an institution the sums stay the shares, and `vrw` is the pair at the
 * contracts' whole value as the source states it, against the firm's own total (the firm's share of its winnings).
 */
async function partnerRows(s: DbSql, q: RelationQuery, whole: boolean): Promise<PartnerRow[]> {
  const { ctx, dataset, focalRole, focalId } = q;
  const own = whole && focalRole === "supplier";
  const value: Fragment = own ? wholeValue(s, true) : s`d.closing_value`;
  // The same in both readings: a share of the firm's winnings is not a sum to adjust.
  const pairWhole: Fragment = !whole ? s`d.closing_value` : adjusting() ? s`coalesce(d.contract_value_full, d.closing_value_src)` : wholeValue(s, true);
  const firmTotal: Fragment = whole ? s`ep.total_ron_split - coalesce(ep.joint_ron_part, 0) + coalesce(ep.joint_ron_full, 0)` : s`ep.total_ron_split`;
  const pid = partnerOf(s, focalRole), partnerRole = focalRole === "authority" ? "supplier" : "authority";
  const rel = andAll(s, [...rowPredicates(relationCtx(ctx)), s`${pid} is not null`]);
  const sel = selectionCond(s, ctx, dataset, { years: false, ...(q.threshold ? { threshold: q.threshold } : {}) });
  const per = selectionCond(s, ctx, dataset, { years: true, ...(q.threshold ? { threshold: q.threshold } : {}) });
  const every = q.every ? andAll(s, rowPredicates(q.every)) : s`false`;
  const full = readsWhole(ctx) || whole;
  // The grouping is all in memory, on a few rows per partner: JIT would cost more than it saves (as the trend's).
  await s.unsafe("set local jit = off");
  return (await s`
    with t as (
      select ${pid} pid, substr(d.finalization_date, 1, 4) yt, d.src, d.n_winners > 1 j,
             coalesce(${sel}, false) sel, coalesce(${per}, false) per, coalesce(${every}, false) ev,
             sum(${value}) v, sum(d.closing_value) vshare, sum(${pairWhole}) vwhole, count(*) n
      from ${relationUnion(s, full)} d
      where ${rel}
      group by 1, 2, 3, 4, 5, 6, 7
    ), r as (
      select t.*, case when t.yt ~ '^[0-9]{4}$' then t.yt::int end y from t
    ), p as (
      select pid, min(y) y0, max(y) y1, array_agg(distinct y order by y) filter (where y is not null) yrs,
             sum(v) vr, sum(vwhole) vrw, coalesce(sum(vshare) filter (where src = 'da'), 0) vrda, coalesce(sum(vshare) filter (where src = 'contracts'), 0) vrct,
             coalesce(sum(v) filter (where sel), 0) vs, coalesce(sum(n) filter (where sel), 0) ns, coalesce(sum(v) filter (where sel and j), 0) cs,
             coalesce(sum(v) filter (where per), 0) vp, coalesce(sum(n) filter (where per), 0) np, coalesce(sum(v) filter (where per and j), 0) cp,
             coalesce(sum(v) filter (where ev and src = 'da'), 0) eda, coalesce(sum(n) filter (where ev and src = 'da'), 0) nda,
             coalesce(sum(v) filter (where ev and src = 'contracts'), 0) ect, coalesce(sum(n) filter (where ev and src = 'contracts'), 0) nct
      from r group by pid
    )
    select p.pid::text pid, p.y0, p.y1, p.yrs, p.vr::text, p.vrw::text, p.vrda::text, p.vrct::text, p.vs::text, p.ns, p.cs::text, p.vp::text, p.np, p.cp::text,
           p.eda::text, p.nda, p.ect::text, p.nct,
           ep.name_display nm, ${ownCountySql(s, partnerRole, ctx.seatColumn)} co, ep.employees emp, (${firmTotal})::text ft,
           ${relationSignals(s, focalRole, focalId)} sig
    from p
    left join marts.entity_profile ep on ep.entity_id = p.pid and ep.role = ${partnerRole}
  `) as unknown as PartnerRow[];
}

/** The streams of a selection on every channel, from the partners' sums; `extra`: the contracts' rows beyond one per contract. */
function streamsOf(rows: readonly PartnerRow[], extra = 0): NonNullable<NetworkData["streams"]> {
  return {
    da: { value: Number(sumDecimalStrings(rows.map((r) => r.eda))), count: rows.reduce((n, r) => n + Number(r.nda), 0) },
    contracts: { value: Number(sumDecimalStrings(rows.map((r) => r.ect))), count: rows.reduce((n, r) => n + Number(r.nct), 0) - extra },
  };
}

/**
 * A watch on a network's group (options.members network-group, plan §2.8),
 * server-only: `collect` returns the group's partners for activation to fix
 * (`members`, ids ascending); `fixed` computes the answer on the partners
 * fixed then and says where they stand in the live group (`movement`).
 */
export interface NetworkWatch {
  collect?: boolean;
  /** The partners still identified (redirects followed), how many were fixed at activation and when. */
  fixed?: { ids: readonly string[]; frozen: number; frozenAt: string };
  members?: string[];
  movement?: { part: NetworkGroup; members: number; stayed: number; live: number };
}
const byId = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

interface Listed { id: string; v: string; n: number; c: string; years: number }
const byValue = (a: Listed, b: Listed) => Number(b.v) - Number(a.v) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/** The orders of a list (final §3.5): the value, the records, the years with records; ties by value. */
export const NETWORK_ORDER_COMPARE = {
  value: byValue,
  count: (a: Listed, b: Listed) => b.n - a.n || byValue(a, b),
  years: (a: Listed, b: Listed) => b.years - a.years || byValue(a, b),
} as const;

/** One list: its totals over every partner, and the first rows of every order, by value. `extra`: its rows beyond one per contract. */
function listOf(listed: Listed[], extra = 0): NetworkListData {
  const held = new Set<string>();
  for (const compare of Object.values(NETWORK_ORDER_COMPARE)) for (const row of [...listed].sort(compare).slice(0, NETWORK_ROWS)) held.add(row.id);
  const rows: NetworkRow[] = listed.filter((row) => held.has(row.id)).sort(byValue)
    .map((row) => ({ entityId: row.id, value: Number(row.v), count: row.n, joint: Number(row.c) }));
  return {
    partners: listed.length, value: Number(sumDecimalStrings(listed.map((row) => row.v))), count: listed.reduce((n, row) => n + row.n, 0) - extra,
    oneOff: listed.filter((row) => row.n === 1).length, joint: Number(sumDecimalStrings(listed.map((row) => row.c))), rows,
  };
}

/**
 * network-2 (plan §4.8, final network §3): the four lists of the centre's
 * partners against the reference year `since`, each with its totals and the
 * first rows of each order, the facts of every partner held, the latest first
 * year in the selection and the channels' shares. `signals`: only the partners
 * with an official signal on the relation (a selection: they leave every list
 * and every total). Null when no partner has a record in the selection.
 * `bounded`: „Toți” from the records the question bounds (boundedNetwork).
 */
export async function networkAnswer(s: DbSql, q: RelationQuery & { since: number; complete: number; signals: boolean; focalName: string; list: NetworkList; bounded?: boolean; watch?: NetworkWatch }): Promise<NetworkData | null> {
  const whole = await jointRollupReady(s);
  if (q.bounded) return await boundedNetwork(s, q, whole);
  const all = await partnerRows(s, q, whole);
  const rows = q.signals ? all.filter((row) => row.sig.length > 0) : all;
  // Around an institution a contract with several winners is a row of each of them: counted once in a list's records.
  const shared = q.focalRole === "authority" && q.dataset !== "da" ? await sharedRows(s, andAll(s, [...rowPredicates(relationCtx(q.ctx)), s`d.supplier_id is not null`]), {
    sel: selectionCond(s, q.ctx, q.dataset, { years: false, ...(q.threshold ? { threshold: q.threshold } : {}) }),
    per: selectionCond(s, q.ctx, q.dataset, { years: true, ...(q.threshold ? { threshold: q.threshold } : {}) }),
    ev: q.every ? andAll(s, rowPredicates(q.every)) : s`false`,
  }) : [];
  const lists: Record<NetworkList, Listed[]> = { all: [], new: [], continuing: [], gone: [] };
  let lastNew: number | null = null;
  for (const row of rows) {
    const years = row.yrs?.length ?? 0;
    if (Number(row.np) > 0) lists.all.push({ id: row.pid, v: row.vp, n: Number(row.np), c: row.cp, years });
    if (Number(row.ns) > 0 && row.y0 !== null && row.y1 !== null) {
      lists[networkGroupOf(row.y0, row.y1, q.since)].push({ id: row.pid, v: row.vs, n: Number(row.ns), c: row.cs, years });
      lastNew = Math.max(lastNew ?? row.y0, row.y0);
    }
  }
  // A watch on a group (plan §2.8, options.members network-group): activation fixes the group's partners; every
  // check lists those partners with a record in the selection, wherever the relation's years put them now, and says
  // where they stand in the live group only in the watch's note (never in `data`).
  const watch = q.watch, group = q.list === "all" ? null : q.list;
  if (watch?.collect && group) watch.members = lists[group].map((row) => row.id).sort(byId);
  if (watch?.fixed && group) {
    const fixed = new Set(watch.fixed.ids), live = lists[group];
    watch.movement = { part: group, members: watch.fixed.ids.length, stayed: live.filter((row) => fixed.has(row.id)).length, live: live.length };
    const own: Listed[] = rows.filter((row) => fixed.has(row.pid) && Number(row.ns) > 0)
      .map((row) => ({ id: row.pid, v: row.vs, n: Number(row.ns), c: row.cs, years: row.yrs?.length ?? 0 }));
    for (const list of NETWORK_LISTS) lists[list] = list === group ? own : [];
  }
  // A watch's fixed partners may have no record left in the selection: an empty group, never a missing relation.
  if (!(watch?.fixed && group) && !NETWORK_LISTS.some((list) => lists[list].length)) return null;
  const listed = new Set(rows.map((row) => row.pid));
  const extraOf = (list: NetworkList, ids: ReadonlySet<string>) => shared.length ? sharedExtra(shared, (row) => ids.has(row.pid) && (list === "all" ? row.per : row.sel)) : 0;
  const data = Object.fromEntries(NETWORK_LISTS.map((list) => [list, listOf(lists[list], extraOf(list, new Set(lists[list].map((row) => row.id))))])) as Record<NetworkList, NetworkListData>;
  const held = new Set(NETWORK_LISTS.flatMap((list) => data[list].rows.map((row) => row.entityId)));
  const partners: Record<string, NetworkPartner> = {};
  for (const row of rows) {
    if (!held.has(row.pid)) continue;
    // The firm's share of its winnings: the pair against the firm's total, both its own (whole contracts) once the build holds them.
    const firmTotal = row.ft === null ? 0 : Number(row.ft), share = firmTotal > 0 ? Number(whole ? row.vrw : row.vr) / firmTotal : 0;
    const dependent = row.sig.includes("da_dependence") || row.sig.includes("award_dependence");
    partners[row.pid] = {
      entityId: row.pid, name: row.nm ?? "?", county: row.co, employees: row.emp,
      first: row.y0 ?? 0, last: row.y1 ?? 0, years: row.yrs ?? [],
      signals: RELATION_SIGNALS.filter((code) => row.sig.includes(code)),
      firmShare: q.focalRole === "authority" && !dependent && firmTotal >= FIRM_SHARE_TOTAL && share >= FIRM_SHARE_MIN ? Math.min(1, share) : null,
    };
  }
  return {
    block: "network", focal: { entityId: q.focalId, name: q.focalName, role: q.focalRole }, since: q.since, complete: q.complete, list: q.list,
    ...(whole && q.focalRole === "supplier" ? { own: true as const } : {}),
    lists: data, partners, lastNew,
    ...(q.every ? { streams: streamsOf(rows, shared.length ? sharedExtra(shared, (row) => row.ev && (!q.signals || listed.has(row.pid))) : 0) } : {}),
    ...(watch?.fixed && group ? { members: { list: group, frozen: watch.fixed.frozen, frozenAt: watch.fixed.frozenAt } } : {}),
  };
}

/**
 * „Toți” on one channel or in a period (S4 review, until the pairs' rollup of
 * S5, PRECOMPUTE.md): the selection's partners from the records the question
 * bounds (one channel's branch of the union, the period on the id indexes),
 * as network-1 read them, with their place and employees: SELGROS on
 * „Proceduri” 4 ms before network-2, 575 ms reading its whole relation. Its
 * rows and totals are the whole answer's „Toți” (the same selection); the
 * groups, the relation's years and signals, the firm's share and the strip's
 * shares need the whole relation, so the answer says it waits on them
 * (`relation: "pending"`) and the screen asks part=network once it is drawn
 * (network-facts.ts), never before the answer.
 */
async function boundedNetwork(s: DbSql, q: RelationQuery & { since: number; complete: number; focalName: string }, whole: boolean): Promise<NetworkData | null> {
  const { ctx, dataset, focalRole } = q;
  const pid = partnerOf(s, focalRole), partnerRole = focalRole === "authority" ? "supplier" : "authority";
  const per = selectionCond(s, ctx, dataset, { years: true, ...(q.threshold ? { threshold: q.threshold } : {}) });
  const own = whole && focalRole === "supplier";
  const full = readsWhole(ctx) || own;
  const value: Fragment = own ? wholeValue(s, true) : s`d.closing_value`;
  const rows = (await s`
    select ${pid}::text pid, coalesce(sum(${value}), 0)::text v, count(*) n,
           coalesce(sum(${value}) filter (where d.n_winners > 1), 0)::text c
    from ${relationUnion(s, full)} d
    where ${per} and ${pid} is not null
    group by 1
  `) as unknown as { pid: string; v: string; n: string; c: string }[];
  if (!rows.length) return null;
  // The order by years waits on the relation's years: until then it is the order by value (byValue breaks the ties).
  const shared = focalRole === "authority" && dataset !== "da" ? await sharedRows(s, s`${per} and d.supplier_id is not null`, { sel: s`false`, per: s`true`, ev: s`false` }) : [];
  const all = listOf(rows.map((row) => ({ id: row.pid, v: row.v, n: Number(row.n), c: row.c, years: 0 })), sharedExtra(shared, () => true));
  const held = all.rows.map((row) => row.entityId);
  const profiles = (await s`
    select ep.entity_id::text pid, ep.name_display nm, ${ownCountySql(s, partnerRole, ctx.seatColumn)} co, ep.employees emp
    from marts.entity_profile ep where ep.entity_id = any(${s.array(held)}::bigint[]) and ep.role = ${partnerRole}
  `) as unknown as { pid: string; nm: string | null; co: string | null; emp: number | null }[];
  const byId = new Map(profiles.map((row) => [row.pid, row]));
  const partners: Record<string, NetworkPartner> = {};
  for (const id of held) {
    const p = byId.get(id);
    partners[id] = { entityId: id, name: p?.nm ?? "?", county: p?.co ?? null, employees: p?.emp ?? null, first: 0, last: 0, years: [], signals: [], firmShare: null };
  }
  const none: NetworkListData = { partners: 0, value: 0, count: 0, oneOff: 0, joint: 0, rows: [] };
  return {
    block: "network", focal: { entityId: q.focalId, name: q.focalName, role: focalRole }, since: q.since, complete: q.complete, list: "all",
    ...(own ? { own: true as const } : {}),
    lists: { all, new: none, continuing: none, gone: none }, partners, lastNew: null, relation: "pending",
  };
}

/**
 * The firms around an institution that the seat against its county cannot
 * place (final network §3.4, „19 firme fără sediu cunoscut nu intră în
 * răspuns.”): Romanian firms whose seat nobody knows, with a record in the
 * question's selection without the seat (the period on „Toți” only), so in
 * none of its lists. A grouping of the centre's records on their id index.
 */
export async function unknownSeatPartners(s: DbSql, q: RelationQuery & { list: NetworkList }): Promise<number> {
  const ctx: PredicateCtx = { ...q.ctx, firmSeat: null };
  const rel = andAll(s, [...rowPredicates(relationCtx(ctx)), s`d.supplier_id is not null`]);
  const sel = selectionCond(s, ctx, q.dataset, { years: q.list === "all", ...(q.threshold ? { threshold: q.threshold } : {}) });
  const seat = seatOf(s, ctx.seatColumn);
  const [row] = (await s`
    select count(*)::int n from (
      select distinct d.supplier_id id from ${relationUnion(s, readsWhole(ctx))} d where ${rel} and ${sel}
    ) p
    left join marts.entity_profile ep on ep.entity_id = p.id and ep.role = 'supplier'
    where ep.entity_id is null or (${seat.romanian} and ${seat.county} is null)
  `) as unknown as { n: number }[];
  return row?.n ?? 0;
}

/**
 * The partners of a network's group and signals, as a semi-join for the
 * sources (runRows: "grupa și „Cu semnale” intră în surse ca subinterogare pe
 * ID-urile partenerilor", final network §Surse): the same grouping as the
 * answer, the partners whose relation falls in the group and has a record in
 * the selection (without the period: a group has none), with an official
 * signal when asked. Null when the question lists every partner.
 */
export function networkMembersCond(s: DbSql, q: RelationQuery & { group: NetworkList; since: number; signals: boolean }): Fragment | null {
  const list = networkMembersList(s, q);
  return list ? s`${list.pid} in ${list.members}` : null;
}

/**
 * networkMembersCond's parts: the partner column and the subquery of the group's partners, for a caller that reads
 * the partners once and then their records by id (the sources drawer, compile.ts runRows: the subquery planned
 * inside the totals and again inside the page grouped SELGROS's whole relation twice, 1.2–1.7 s; S5 PRE-sources).
 */
export function networkMembersList(s: DbSql, q: RelationQuery & { group: NetworkList; since: number; signals: boolean }): { pid: Fragment; members: Fragment } | null {
  if (q.group === "all" && !q.signals) return null;
  const pid = partnerOf(s, q.focalRole);
  const rel = andAll(s, [...rowPredicates(relationCtx(q.ctx)), s`${pid} is not null`]);
  // A group's question has no period (NETWORK_RULES); „Toți” keeps its own.
  const sel = selectionCond(s, q.ctx, q.dataset, { years: true, ...(q.threshold ? { threshold: q.threshold } : {}) });
  const group = q.group === "new" ? s`p.y0 >= ${q.since}` : q.group === "continuing" ? s`p.y0 < ${q.since} and p.y1 >= ${q.since}`
    : q.group === "gone" ? s`p.y1 < ${q.since}` : s`true`;
  const members = s`(
    select p.pid from (
      select ${pid} pid, min(${yearOf(s)}) y0, max(${yearOf(s)}) y1,
             coalesce(sum(d.closing_value) filter (where d.src = 'da'), 0) vrda, coalesce(sum(d.closing_value) filter (where d.src = 'contracts'), 0) vrct,
             count(*) filter (where coalesce(${sel}, false)) ns
      from ${relationUnion(s, readsWhole(q.ctx))} d
      where ${rel}
      group by 1
    ) p
    where p.ns > 0 and ${group}
      ${q.signals ? s`and cardinality(${relationSignals(s, q.focalRole, q.focalId)}) > 0` : s``}
  )`;
  return { pid: pid as unknown as Fragment, members: members as unknown as Fragment };
}

interface FlowRow { pid: string; stem: string; src: "da" | "contracts"; v: string; n: string; c: string; ev: string; en: string }

/**
 * The domain of a record at the flow's level (final sankey §3.3): the first
 * `stemLen` digits of its code, two deeper than the chosen domain (2 → 4 → 6
 * → 8, as the breakdown); a term of several prefixes ("iluminat") shows the
 * prefixes themselves, the longest that matches.
 */
export function sankeyStem(s: DbSql, prefixes: readonly string[]): { stem: Fragment; stemLen: number } {
  if (prefixes.length > 1) {
    const ordered = [...prefixes].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
    const cases = ordered.map((p) => s`when d.cpv_code like ${p + "%"} then ${p}::text`).reduce((a, b) => s`${a} ${b}`);
    return { stem: s`(case ${cases} end)`, stemLen: 0 };
  }
  const plen = prefixes[0]?.length ?? 0;
  const stemLen = plen === 0 ? 2 : Math.min(plen + 2, 8);
  return { stem: s`substr(d.cpv_code, 1, ${stemLen})`, stemLen };
}

/** Catalogue names of the domains (2-, 4-, 6- or 8-digit stems, a term's prefixes): the code padded to 8 digits. */
async function domainNames(s: DbSql, stems: readonly string[]): Promise<Map<string, string | null>> {
  const padded = stems.filter((stem) => stem !== SANKEY_REST).map((stem) => stem.padEnd(8, "0"));
  if (!padded.length) return new Map();
  const rows = (await s`
    select distinct on (substr(c.code, 1, 8)) substr(c.code, 1, 8) stem8, c.name_ro
    from core.cpv_codes c where substr(c.code, 1, 8) = any(${s.array(padded)}::text[])
    order by substr(c.code, 1, 8), length(c.code)
  `) as unknown as { stem8: string; name_ro: string | null }[];
  const names = new Map<string, string | null>();
  for (const stem of stems) names.set(stem, rows.find((r) => r.stem8 === stem.padEnd(8, "0"))?.name_ro ?? null);
  return names;
}

/**
 * sankey-2 (plan §4.9, final sankey §3): the centre's partners × domains of
 * the selection, the first 15 partners and 5 domains with their records, the
 * rest of each side as one node, every flow between them, the value from
 * contracts with several winners and, with an institution in the centre, the
 * firms each partner shares those contracts with. Null when the selection is
 * empty. Around a firm the flows are its own records at their whole value (`own`); around an institution they are the
 * shares, and every count over several firms (the totals, a domain, the rest of the firms) counts a contract once.
 */
export async function sankeyAnswer(s: DbSql, q: RelationQuery & { focalName: string; prefixes: readonly string[] }): Promise<SankeyData | null> {
  const { ctx, dataset, focalRole, focalId } = q;
  const own = focalRole === "supplier" && await jointRollupReady(s);
  const value: Fragment = own ? wholeValue(s, true) : s`d.closing_value`;
  const pid = partnerOf(s, focalRole), partnerRole = focalRole === "authority" ? "supplier" : "authority";
  const { stem, stemLen } = sankeyStem(s, q.prefixes);
  const sel = selectionCond(s, ctx, dataset, { years: true, ...(q.threshold ? { threshold: q.threshold } : {}) });
  // On every channel the scan gives the strip's shares in the same pass. On one channel it reads that channel only (its
  // constant `src` prunes the other branch of the union): a firm's procedures are not read through its direct
  // acquisitions; the strip keeps the shares of the answer on every channel (AskPanel).
  const shares = dataset === "all" ? q.every : null;
  const scope: Fragment[] = shares ? rowPredicates(shares) : rowPredicates(ctx);
  if (!shares && dataset !== "all") scope.push(s`d.src = ${dataset}`);
  const where = andAll(s, [...scope, s`${pid} is not null`, s`d.cpv_code is not null`]);
  const full = readsWhole(ctx) || own;
  const rows = (await s`
    select x.pid::text pid, x.stem, x.src, coalesce(sum(x.v) filter (where x.sel), 0)::text v, count(*) filter (where x.sel) n,
           coalesce(sum(x.v) filter (where x.sel and x.nw > 1), 0)::text c, coalesce(sum(x.v), 0)::text ev, count(*) en
    from (
      select ${pid} pid, ${stem} stem, d.src, ${value} v, d.n_winners nw, coalesce(${sel}, false) sel
      from ${relationUnion(s, full)} d where ${where}
    ) x
    where x.stem is not null
    group by 1, 2, 3
  `) as unknown as FlowRow[];
  const selected = rows.filter((row) => Number(row.n) > 0);
  if (!selected.length) return null;
  // Around an institution: the rows of its contracts with several winners, to count each contract once across firms.
  const winnerRows = focalRole === "authority" && dataset !== "da"
    ? (await sharedRows(s, where, { sel, per: s`false`, ev: s`true` }, stem)).filter((row) => row.stem !== null && row.stem !== undefined) : [];
  const extra = (keep: (row: SharedRow) => boolean) => winnerRows.length ? sharedExtra(winnerRows, keep) : 0;
  // Each partner and each domain over the whole selection.
  const partnerSums = new Map<string, { v: string[]; n: number; c: string[]; stems: Set<string> }>();
  const domainSums = new Map<string, { v: string[]; n: number; partners: Set<string>; src: "da" | "contracts" }>();
  for (const row of selected) {
    const p = partnerSums.get(row.pid) ?? { v: [], n: 0, c: [], stems: new Set<string>() };
    p.v.push(row.v); p.n += Number(row.n); p.c.push(row.c); p.stems.add(row.stem);
    partnerSums.set(row.pid, p);
    const d = domainSums.get(row.stem) ?? { v: [], n: 0, partners: new Set<string>(), src: row.src };
    d.v.push(row.v); d.n += Number(row.n); d.partners.add(row.pid); d.src = row.src;
    domainSums.set(row.stem, d);
  }
  const ranked = <K>(map: Map<string, K & { v: string[] }>) => [...map.entries()].map(([key, at]) => ({ key, at, value: sumDecimalStrings(at.v) }))
    .sort((a, b) => Number(b.value) - Number(a.value) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const partnerRank = ranked(partnerSums), domainRank = ranked(domainSums);
  const topPartners = new Set(partnerRank.slice(0, SANKEY_PARTNERS).map((p) => p.key));
  const topDomains = new Set(domainRank.slice(0, SANKEY_DOMAINS).map((d) => d.key));
  const [names, cpvNames, shared] = await Promise.all([
    s`select ep.entity_id::text id, ep.name_display nm from marts.entity_profile ep
      where ep.entity_id = any(${s.array([...topPartners])}::bigint[]) and ep.role = ${partnerRole}` as unknown as Promise<{ id: string; nm: string | null }[]>,
    domainNames(s, [...topDomains]),
    focalRole === "authority" ? jointWith(s, sel, focalId, partnerRank.slice(0, SANKEY_PARTNERS).filter((p) => Number(sumDecimalStrings(p.at.c)) > 0).map((p) => p.key), full)
      : Promise.resolve(new Map<string, { names: string[]; ids: string[]; more: number }>()),
  ]);
  const nameOf = new Map(names.map((r) => [r.id, r.nm ?? "?"]));
  const flows = new Map<string, SankeyFlow & { vs: string[] }>();
  for (const row of selected) {
    const partnerId = topPartners.has(row.pid) ? row.pid : SANKEY_REST, categoryCode = topDomains.has(row.stem) ? row.stem : SANKEY_REST;
    const key = `${partnerId}|${categoryCode}`;
    const flow = flows.get(key) ?? {
      partnerId, partner: partnerId === SANKEY_REST ? "alți parteneri" : nameOf.get(partnerId) ?? "?",
      categoryCode, category: categoryCode === SANKEY_REST ? "alte domenii" : cpvNames.get(categoryCode) ?? null, value: 0, count: 0, vs: [],
    };
    flow.vs.push(row.v); flow.count += Number(row.n);
    flows.set(key, flow);
  }
  const categoryOf = (row: SharedRow) => topDomains.has(row.stem!) ? row.stem! : SANKEY_REST;
  // The rest of the firms is several firms: its flows count a contract once (a firm's own flow is its own contracts).
  for (const flow of flows.values()) if (flow.partnerId === SANKEY_REST)
    flow.count -= extra((row) => row.sel && !topPartners.has(row.pid) && categoryOf(row) === flow.categoryCode);
  // The screen shows the first 6, 10 or 15 partners and folds the others into the rest: that node's records, and
  // those of its flows, with each contract once, for every length that leaves a rest (sankey-answer.ts).
  const order = partnerRank.map((p) => p.key);
  const rest: NonNullable<SankeyData["rest"]> = {};
  if (winnerRows.length) for (const shown of SANKEY_SHOWN) {
    if (order.length <= shown) continue;
    const kept = new Set(order.slice(0, shown));
    const counts: Record<string, number> = {};
    let count = 0;
    for (const row of selected) if (!kept.has(row.pid)) {
      const category = topDomains.has(row.stem) ? row.stem : SANKEY_REST;
      counts[category] = (counts[category] ?? 0) + Number(row.n); count += Number(row.n);
    }
    for (const category of Object.keys(counts)) counts[category]! -= extra((row) => row.sel && !kept.has(row.pid) && categoryOf(row) === category);
    rest[shown] = { count: count - extra((row) => row.sel && !kept.has(row.pid)), flows: counts };
  }
  const partners: SankeyPartner[] = partnerRank.slice(0, SANKEY_PARTNERS).map(({ key, at, value }) => {
    const joint = shared.get(key);
    return {
      entityId: key, name: nameOf.get(key) ?? "?", value: Number(value), count: at.n, domains: at.stems.size, joint: Number(sumDecimalStrings(at.c)),
      ...(joint ? { with: joint.names, withIds: joint.ids, withMore: joint.more } : {}),
    };
  });
  const domains: SankeyDomain[] = domainRank.slice(0, SANKEY_DOMAINS).map(({ key, at, value }) => {
    const count = at.n - extra((row) => row.sel && row.stem === key);
    return {
      code: key, name: cpvNames.get(key) ?? null, value: Number(value), count, partners: at.partners.size,
      // A domain of one record says which it is, a contract or a direct acquisition (a contract of several winners is one record).
      ...(count === 1 ? { single: at.src } : {}),
    };
  });
  return {
    block: "sankey", focal: { entityId: focalId, name: q.focalName, role: focalRole },
    ...(own ? { own: true as const } : {}),
    flows: [...flows.values()].map(({ vs, ...flow }) => ({ ...flow, value: Number(sumDecimalStrings(vs)) }))
      .sort((a, b) => b.value - a.value || (a.partnerId < b.partnerId ? -1 : a.partnerId > b.partnerId ? 1 : a.categoryCode < b.categoryCode ? -1 : 1)),
    partners, domains,
    totals: {
      value: Number(sumDecimalStrings(selected.map((row) => row.v))), count: selected.reduce((n, row) => n + Number(row.n), 0) - extra((row) => row.sel),
      partners: partnerSums.size, domains: domainSums.size,
    },
    stemLen, joint: Number(sumDecimalStrings(selected.map((row) => row.c))),
    ...(Object.keys(rest).length ? { rest } : {}),
    ...(shares ? { streams: {
      da: { value: Number(sumDecimalStrings(rows.filter((r) => r.src === "da").map((r) => r.ev))), count: rows.filter((r) => r.src === "da").reduce((n, r) => n + Number(r.en), 0) },
      contracts: { value: Number(sumDecimalStrings(rows.filter((r) => r.src === "contracts").map((r) => r.ev))), count: rows.filter((r) => r.src === "contracts").reduce((n, r) => n + Number(r.en), 0) - extra((row) => row.ev) },
    } } : {}),
  };
}

/** The firms that won the selection's contracts together with each partner (final sankey §3.10): the three most frequent by name, and how many more. */
async function jointWith(s: DbSql, sel: Fragment, focalId: string, partnerIds: readonly string[], full: boolean): Promise<Map<string, { names: string[]; ids: string[]; more: number }>> {
  if (!partnerIds.length) return new Map();
  const rows = (await s`
    select x.pid::text pid, coalesce(ep.name_display, o.supplier_name, '?') nm, count(distinct x.cid) k, min(o.supplier_id)::text oid
    from (
      select d.supplier_id pid, d.contract_id cid from ${relationUnion(s, full)} d
      where ${sel} and d.authority_id = ${focalId} and d.src = 'contracts' and d.n_winners > 1
        and d.supplier_id = any(${s.array([...partnerIds])}::bigint[]) and d.cpv_code is not null
    ) x
    join marts.contract_transactions o on o.contract_id = x.cid and o.supplier_id <> x.pid
    left join marts.entity_profile ep on ep.entity_id = o.supplier_id and ep.role = 'supplier'
    group by 1, 2
    order by 1, 3 desc, 2
  `) as unknown as { pid: string; nm: string; k: string; oid: string }[];
  const out = new Map<string, { names: string[]; ids: string[]; more: number }>();
  for (const row of rows) {
    const at = out.get(row.pid) ?? { names: [], ids: [], more: 0 };
    if (at.names.length < 3) { at.names.push(row.nm); at.ids.push(row.oid); } else at.more++;
    out.set(row.pid, at);
  }
  return out;
}
