// An adjusted run reads the marts through their twins and conditions on the source's value (adjusted.ts).
import { mart } from "./adjusted";
import type { DbSql } from "@seap/db";
import { readAuthorityKinds } from "./authority-kind";
import { riskActive } from "./entity-card";
import { fold } from "./predicates";
import { countyDisplay } from "./resolved-spec";
import { instanceFacts, recordFacts } from "./scatter-records";
import {
  SCATTER_CLOUD_MIN_DAS, SCATTER_CLOUD_MIN_PROFILES, SCATTER_FIELD_MIN, SCATTER_FINE_NX, SCATTER_FINE_ROW, SCATTER_LIST_MAX, SCATTER_LIST_MIN_DAS, SCATTER_POINTS_MAX,
  SCATTER_VALUE_FLOOR_PCT, activeScatterFlag, flagBit, leavesHistoric, scatterFlagsOf, scatterRank,
  type ScatterBands, type ScatterCloudPoint, type ScatterData, type ScatterDataV3, type ScatterFlag, type ScatterFlagFact, type ScatterListRow, type ScatterRole,
} from "./scatter-shared";
import type { AskSpec, RankBy } from "./spec";
import type { LocateMatch } from "./facet-parts";

/*
 * The risk cloud's answer (scatter-3, plan §4.12, final scatter §3; rf-2026.18):
 * one pass over marts.entity_flags counts the group (the profiles with at
 * least 10 direct acquisitions) and, per signal, those that have it; then the
 * group's points at their risk score (every one up to 2,000, else the cells of
 * the grey layer by tenths of the score, with the named points exact) and the
 * list (at least 20 acquisitions, the order and the signal of the strip). The
 * signals' years and shares come from marts.flag_instances, for the 50 listed
 * alone; the records behind each signal and the shares of the two
 * per-acquisition signals are the answer's facts, asked once it is drawn
 * (part=profile, facets.ts), never before it. The score is read from `score`
 * and `score_raw` (0 where a profile was built before them); `cri is not null`
 * stays the group's test, the same as the windows' counts (facets.ts).
 */

type Fragment = ReturnType<DbSql>;
/** A fragment is a query nobody has awaited: the tagged template types it by its rows. */
const frag = (query: unknown): Fragment => query as Fragment;
/** A profile as the answer reads it: the score as displayed (0–100) and unrounded (real, the order). */
export interface ScoredRow { id: string; name: string | null; county: string | null; total_ron: string | null; n_das: number; score: number; score_raw: number; n_flags: number; flags: string[] | null; historic?: string | null }

export interface ScatterInput {
  spec: AskSpec;
  role: ScatterRole;
  /** profilePredicates(ctx, role, 10): the role, the threshold, the county or seat, the kind. */
  where: Fragment;
  /** The county beside a profile (profileCounty): an institution's own, a firm's seat. */
  county: Fragment;
  /** marts.entity_flags.log_total_ron exists (martColumns). */
  logTotal: boolean;
  /** The same group without its place (county, seat, locality), the kind kept: counted for a small group's way out. */
  wider?: Fragment | null;
}

/** The list's order (final §3.3): the unrounded risk score, then value, then id; or value. */
export function scatterOrder(s: DbSql, rank: RankBy): Fragment {
  // The same percentage reads as a tie: by value (as „Cine conduce?” and /semnale), not by the unrounded score.
  return frag(rank === "risk" ? s`coalesce(ef.score, 0) desc, ef.total_ron desc nulls last, ef.entity_id` : s`ef.total_ron desc nulls last, ef.entity_id`);
}

/**
 * A historic profile's last record (its day), null for an active one (riskActive: a record in the last 24 months;
 * historic.ts); '' for a profile without its profile row (none expected): historic, the day unknown.
 */
export function historicDay(s: DbSql): Fragment {
  return frag(s`case when ${riskActive(s, "ef")} then null else coalesce((
  select left(ep.last_activity, 10) from marts.entity_profile ep where ep.entity_id = ef.entity_id and ep.role = ef.role), '') end`);
}

/** The profiles of a group that have the signal: the cloud's group, narrowed by the strip's choice. */
export const hasFlag = (s: DbSql, flag: ScatterFlag | null | undefined): Fragment => frag(flag ? s`ef.flags ? ${flag}` : s`true`);

const bit = (role: ScatterRole, flags: unknown): number => {
  if (!Array.isArray(flags)) return 0;
  let mask = 0;
  for (const flag of scatterFlagsOf(role)) if (flags.includes(flag)) mask |= flagBit(role, flag);
  return mask;
};

/**
 * The density layer above 2,000 profiles (owner, 15 November 2026, variant 1): SCATTER_FINE_NX columns of value by rows
 * of SCATTER_FINE_ROW points of the score from SCATTER_FIELD_MIN (aligned with the bands' edges, 10, 40 and 68), which
 * the screen joins into cells of its width. The profiles under 10 (85% of the institutions on 15 November) are counted
 * apart by column, for the strip under the chart; the few left of `minLog` are only counted (`below`).
 */
async function bands(s: DbSql, where: Fragment, x: Fragment, minLog: number, maxLog: number): Promise<ScatterBands> {
  const score = frag(s`coalesce(ef.score, 0)`);
  const rows = (await s`
    select width_bucket(${x}, ${minLog}, ${maxLog + 1e-9}, ${SCATTER_FINE_NX}) bx,
           case when ${score} < ${SCATTER_FIELD_MIN} then -1 else (least(${score}, 99) - ${SCATTER_FIELD_MIN}) / ${SCATTER_FINE_ROW} end::int k, count(*)::int n
    from ${mart(s, "entity_flags")} ef where ${where} and ${x} >= ${minLog} group by 1, 2
  `) as unknown as { bx: number; k: number; n: number }[];
  const [left] = (await s`select count(*)::int n from ${mart(s, "entity_flags")} ef where ${where} and ${x} < ${minLog}`) as unknown as { n: number }[];
  // In a stable order (a stored answer, a golden run): by column, then row.
  const ordered = [...rows].sort((a, b) => Number(a.bx) - Number(b.bx) || Number(a.k) - Number(b.k));
  const cells = ordered.filter((r) => Number(r.k) >= 0), none = ordered.filter((r) => Number(r.k) < 0);
  const below = Number(left?.n ?? 0);
  return {
    minLog, maxLog, nx: SCATTER_FINE_NX, total: rows.reduce((t, c) => t + Number(c.n), 0), fine: true,
    cells: cells.map((c) => [Number(c.bx), Number(c.k), Number(c.n)]), none: none.map((c) => [Number(c.bx), Number(c.n)]), ...(below ? { below } : {}),
  };
}

export async function scatterAnswer(s: DbSql, input: ScatterInput): Promise<ScatterDataV3> {
  const { spec, role } = input;
  // A retired signal an older link carries is none: the whole group, which the screen says it gave (ScatterAnswer).
  const rank = scatterRank(spec), flag = activeScatterFlag(spec), flags = scatterFlagsOf(role);
  const group = frag(s`${input.where} and ef.cri is not null`);
  const x = frag(input.logTotal ? s`ef.log_total_ron` : s`log(greatest(coalesce(ef.total_ron, 0), 1))`);
  const per = flags.map((code, i) => s`count(*) filter (where ef.flags ? ${code})::int ${s(`c${i}`)}`);
  const chosenList = flag ? s`, count(*) filter (where ef.flags ? ${flag} and ef.n_das >= ${SCATTER_LIST_MIN_DAS})::int chosen_list` : s``;
  const [count] = (await s`
    select count(*)::int n, count(*) filter (where ef.n_das >= ${SCATTER_LIST_MIN_DAS})::int n_list,
           percentile_cont(0.9) within group (order by ef.total_ron) p90, min(${x}) mn, max(${x}) mx,
           percentile_cont(${SCATTER_VALUE_FLOOR_PCT}) within group (order by ${x}) lo, ${per.reduce((a, b) => s`${a}, ${b}`)}${chosenList}
    from ${mart(s, "entity_flags")} ef where ${group}
  `) as unknown as ({ n: number; n_list: number; p90: string | null; mn: string | null; mx: string | null; lo: string | null; chosen_list?: number } & Record<string, number>)[];
  const n = Number(count?.n ?? 0);
  const criteria: ScatterData["criteria"] = {};
  flags.forEach((code, i) => { criteria[code] = Number(count?.[`c${i}`] ?? 0); });
  // A group of fewer than 10 profiles is no cloud: the whole group is the list, from 10 acquisitions (final §4.4).
  const small = n < SCATTER_CLOUD_MIN_PROFILES;
  const listMin = small ? SCATTER_CLOUD_MIN_DAS : SCATTER_LIST_MIN_DAS;
  const data: ScatterDataV3 = {
    version: 3, role, rankBy: rank, flag,
    group: { n, nList: small ? n : Number(count?.n_list ?? 0), ...(small ? { small: true as const } : {}) },
    criteria, p90: Number(count?.p90 ?? 0), cloud: { points: [] }, list: [],
    ...(flag ? { chosen: { n: criteria[flag] ?? 0, nList: small ? criteria[flag] ?? 0 : Number(count?.chosen_list ?? 0) } } : {}),
  };
  // A group under 10 (or empty) offers the whole country of the same kind, with its number (final §4.4).
  if (small && input.wider) {
    const [wide] = (await s`select count(*)::int n from ${mart(s, "entity_flags")} ef where ${input.wider} and ef.cri is not null`) as unknown as { n: number }[];
    data.wider = Number(wide?.n ?? 0);
  }
  if (n === 0) return data;

  // The list: the strip's order and signal, at least 20 acquisitions, the first 50; in the order of risk without the
  // historic profiles, counted for the way back (owner, 15 November 2026, as "Cine conduce?"). The chart keeps them.
  const out = leavesHistoric(spec);
  const listCond = frag(s`${group} and ef.n_das >= ${listMin} and ${hasFlag(s, flag)}`);
  if (out) {
    const [old] = (await s`select count(*)::int n from ${mart(s, "entity_flags")} ef where ${listCond} and not ${riskActive(s, "ef")}`) as unknown as { n: number }[];
    if (Number(old?.n ?? 0) > 0) data.historic = Number(old!.n);
  }
  const listed = (await s`
    select ef.entity_id::text id, ef.name_display name, ${input.county} county, ef.total_ron, ef.n_das,
           coalesce(ef.score, 0)::int score, coalesce(ef.score_raw, 0) score_raw, ef.n_flags, ef.flags, ${historicDay(s)} historic
    from ${mart(s, "entity_flags")} ef
    where ${listCond}${out ? s` and ${riskActive(s, "ef")}` : s``}
    order by ${scatterOrder(s, rank)} limit ${SCATTER_LIST_MAX}
  `) as unknown as ScoredRow[];
  data.list = await listRows(s, input, listed);
  const named = (): ScatterCloudPoint[] => data.list.map((r) => ({
    id: r.entityId, name: r.name, value: r.value, score: r.score, scoreRaw: r.scoreRaw, nFlags: r.nFlags, nDas: r.nDas, flags: bit(role, r.flags.map((f) => f.code)),
  }));

  // The cloud: every point up to 2,000; above, the grey cells of the group with the named points exact.
  if (small) return data;
  if (n <= SCATTER_POINTS_MAX) {
    // Each point with its county, so a point past the list's 50 still says where it is and its place (ScatterAnswer);
    // a historic one, when the list leaves them out, its last record (no place, said why).
    const rows = (await s`
      select ef.entity_id::text id, ef.name_display name, ${input.county} county, ef.total_ron, coalesce(ef.score, 0)::int score, coalesce(ef.score_raw, 0) score_raw,
             ef.n_flags, ef.n_das, ef.flags${out ? s`, ${historicDay(s)} historic` : s``}
      from ${mart(s, "entity_flags")} ef where ${group} order by ef.entity_id
    `) as unknown as ScoredRow[];
    data.cloud = { points: rows.map((r) => ({
      id: r.id, name: r.name ?? "?", value: Number(r.total_ron ?? 0), score: Number(r.score), scoreRaw: Number(r.score_raw), nFlags: Number(r.n_flags), nDas: Number(r.n_das),
      flags: bit(role, r.flags), county: r.county ? countyDisplay(r.county) : null, ...(typeof r.historic === "string" ? { historic: r.historic } : {}),
    })) };
    return data;
  }
  // The value axis starts at the half decade under the group's 0.2nd percentile (never under its least value): one
  // stray 100-lei profile no longer stretches it by two decades (critique 15 November 2026).
  const least = Number(count!.mn), lo = Number(count!.lo ?? count!.mn);
  const minLog = Math.max(least, Math.floor(lo * 2) / 2), maxLog = Math.max(Number(count!.mx), minLog + 0.01);
  const all = await bands(s, group, x, minLog, maxLog);
  data.cloud = {
    bands: all, named: named(),
    ...(flag ? { flagged: await bands(s, frag(s`${group} and ef.flags ? ${flag}`), x, minLog, maxLog) } : {}),
  };
  return data;
}

/**
 * The list's rows from the profiles read: every signal of each (in the strip's order) with the years or the share its
 * instances say, an institution's kind, a firm's employees. One builder for the answer's first rows and for any page of
 * the whole list (scatter-list.ts).
 */
export async function listRows(s: DbSql, input: Pick<ScatterInput, "spec" | "role">, listed: readonly ScoredRow[]): Promise<ScatterListRow[]> {
  const { spec, role } = input, flags = scatterFlagsOf(role);
  const ids = listed.map((r) => r.id);
  const years = await instanceFacts(s, role, ids);
  const kinds = role === "authority" && !spec.filters.authorityKind && ids.length ? (await readAuthorityKinds(s)).byId : null;
  const profiles = role === "supplier" && ids.length ? (await s`
    select ep.entity_id::text id, ep.employees, ep.employees_year from marts.entity_profile ep
    where ep.role = 'supplier' and ep.entity_id = any(${s.array(ids)}::bigint[])
  `) as unknown as { id: string; employees: number | null; employees_year: number | null }[] : [];
  const filed = new Map(profiles.map((p) => [p.id, p]));
  return listed.map((r) => {
    const have = Array.isArray(r.flags) ? r.flags : [];
    const cheap = years.get(r.id) ?? [];
    // Every signal of the profile, in the strip's order, with the years or the share its instances say.
    const facts: ScatterFlagFact[] = flags.filter((code) => have.includes(code)).map((code) => cheap.find((f) => f.code === code) ?? { code });
    const row: ScatterListRow = {
      entityId: r.id, name: r.name ?? "?", county: r.county ? countyDisplay(r.county) : null, value: Number(r.total_ron ?? 0), nDas: Number(r.n_das),
      score: Number(r.score), scoreRaw: Number(r.score_raw), nFlags: Number(r.n_flags), flags: facts,
    };
    if (kinds) row.kind = kinds.get(r.id) ?? null;
    if (typeof r.historic === "string") row.historic = r.historic;
    if (role === "supplier") { const f = filed.get(r.id); row.employees = f?.employees ?? null; row.employeesYear = f?.employees_year ?? null; }
    return row;
  });
}

// --- the facts of the profiles on screen (part=profile) and the search in the group (part=locate)

export interface ProfileFacts {
  id: string;
  nDas: number;
  flags: ScatterFlagFact[];
}

/**
 * The facts of up to 50 profiles: every signal they have with its years or share and the records behind it. The
 * profile's own signals are the build's (entity_flags.flags); the years and the main partner's share its instances';
 * the two rates and the records come from the profile's acquisitions (scatter-records.ts).
 */
export async function scatterProfileFacts(s: DbSql, role: ScatterRole, ids: readonly string[]): Promise<ProfileFacts[]> {
  const asked = [...new Set(ids)].slice(0, SCATTER_LIST_MAX).filter((id) => /^[1-9]\d{0,17}$/.test(id));
  if (!asked.length) return [];
  const rows = (await s`
    select ef.entity_id::text id, ef.n_das, ef.flags from ${mart(s, "entity_flags")} ef where ef.role = ${role} and ef.entity_id = any(${s.array(asked)}::bigint[])
  `) as unknown as { id: string; n_das: number; flags: string[] | null }[];
  const have = new Map(rows.map((r) => [r.id, (Array.isArray(r.flags) ? r.flags : []) as string[]]));
  const nDas = new Map(rows.map((r) => [r.id, Number(r.n_das)]));
  const cheap = await instanceFacts(s, role, [...have.keys()]);
  const records = await recordFacts(s, role, [...have.keys()], nDas, have);
  const order = scatterFlagsOf(role);
  return rows.map((r) => {
    const base = cheap.get(r.id) ?? [], withRecords = records.get(r.id) ?? [];
    const facts = order.filter((code) => have.get(r.id)?.includes(code)).map((code): ScatterFlagFact => ({
      ...base.find((f) => f.code === code), ...withRecords.find((f) => f.code === code), code,
    }));
    return { id: r.id, nDas: Number(r.n_das), flags: facts };
  });
}

/**
 * The answer as a capture freezes it (final scatter §5, frozen evidence): each listed row's signals with the records
 * behind them and the shares of the per-acquisition signals, which the screen asks after the answer (part=profile). The
 * group's definition is in the capture's answer version (scatter-3, kind-2, seat-2) and its spec. A stored scatter-2
 * stays as it was.
 */
export async function scatterWithFacts<D extends ScatterData>(s: DbSql, data: D): Promise<D> {
  if (data.version !== 3 || !data.list.length) return data;
  const facts = new Map((await scatterProfileFacts(s, data.role, data.list.map((r) => r.entityId))).map((p) => [p.id, p.flags]));
  return { ...data, list: data.list.map((r) => ({ ...r, flags: r.flags.map((f) => ({ ...f, ...facts.get(r.entityId)?.find((x) => x.code === f.code) })) })) } as D;
}

/** The names a search matches: folded, every word of the text (the locate part's pattern). */
const namePattern = (q: string) => `%${fold(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * "Unde e o instituție / firmă?" in the cloud (final scatter §3.5): the profiles of the group whose name holds the
 * text, up to `limit`, each with its place in the list's order (the strip's signal and order), or why it has none.
 * Same predicates as the answer, so a profile out of the group is not found. A match's `profile.cri` is its score over
 * one (score / 100, as marts.entity_flags.cri): the screen reads the score from it (facet-parts.ts LocateMatch).
 */
export async function scatterLocate(s: DbSql, input: ScatterInput, q: string, limit: number): Promise<{ total: number; by: RankBy; matches: LocateMatch[] }> {
  const { spec, role } = input;
  const rank = scatterRank(spec), flag = activeScatterFlag(spec);
  const group = frag(s`${input.where} and ef.cri is not null`);
  const [size] = (await s`select count(*)::int n from ${mart(s, "entity_flags")} ef where ${group}`) as unknown as { n: number }[];
  const listMin = Number(size?.n ?? 0) < SCATTER_CLOUD_MIN_PROFILES ? SCATTER_CLOUD_MIN_DAS : SCATTER_LIST_MIN_DAS;
  // The list's profiles, as the answer lists them: in the order of risk without the historic (leavesHistoric).
  const out = leavesHistoric(spec);
  const listCond = frag(s`${group} and ef.n_das >= ${listMin} and ${hasFlag(s, flag)}${out ? s` and ${riskActive(s, "ef")}` : s``}`);
  const [total] = (await s`select count(*)::int n from ${mart(s, "entity_flags")} ef where ${listCond}`) as unknown as { n: number }[];
  const found = (await s`
    select ef.entity_id::text id, ef.name_display name, ${input.county} county, ef.total_ron, ef.n_das,
           coalesce(ef.score, 0)::int score, coalesce(ef.score_raw, 0) score_raw, ef.n_flags, ef.flags, ${historicDay(s)} historic
    from ${mart(s, "entity_flags")} ef
    where ${group} and lower(unaccent(ef.name_display)) like ${namePattern(q)}
    order by ${scatterOrder(s, rank)}
    limit ${limit * 5}
  `) as unknown as ScoredRow[];
  // The place of each: the profiles of the list before it in the order (value ties by id).
  const eligible = found.filter((r) => Number(r.n_das) >= listMin && (!flag || (r.flags ?? []).includes(flag)) && !(out && typeof r.historic === "string"));
  const placed = new Map<string, number>();
  if (eligible.length) {
    const places = (await s`
      with m as (select * from unnest(${s.array(eligible.map((r) => r.id))}::bigint[], ${s.array(eligible.map((r) => String(Number(r.score))))}::int[], ${s.array(eligible.map((r) => String(Number(r.total_ron ?? 0))))}::numeric[]) t(id, score, total_ron))
      select m.id::text id, (select count(*) from ${mart(s, "entity_flags")} ef where ${listCond} and ${rank === "risk"
        ? s`(coalesce(ef.score, 0) > m.score or (coalesce(ef.score, 0) = m.score and (coalesce(ef.total_ron, 0) > m.total_ron or (coalesce(ef.total_ron, 0) = m.total_ron and ef.entity_id < m.id))))`
        : s`(coalesce(ef.total_ron, 0) > m.total_ron or (coalesce(ef.total_ron, 0) = m.total_ron and ef.entity_id < m.id))`})::int + 1 place
      from m
    `) as unknown as { id: string; place: number }[];
    for (const p of places) placed.set(p.id, p.place);
  }
  const matches: LocateMatch[] = found.map((r) => {
    const rankIn = placed.get(r.id) ?? null;
    const have = Array.isArray(r.flags) ? r.flags : [];
    const why = rankIn !== null ? null : Number(r.n_das) < listMin ? "below" as const : flag && !have.includes(flag) ? "signal" as const : "historic" as const;
    return {
      id: r.id, name: r.name ?? "?", county: r.county ? countyDisplay(r.county) : null, rank: rankIn, value: Number(r.total_ron ?? 0), n: Number(r.n_das),
      profile: { flags: have, nFlags: Number(r.n_flags), cri: Number(r.score) / 100, why, ...(why === "historic" ? { last: r.historic ?? "" } : {}) },
    };
  });
  // The ones with a place first, by place; the rest in the order of the list.
  matches.sort((a, b) => a.rank === null && b.rank === null ? 0 : a.rank === null ? 1 : b.rank === null ? -1 : a.rank - b.rank);
  return { total: Number(total?.n ?? 0), by: rank, matches: matches.slice(0, limit) };
}
