import { PRICE_FIRST_YEAR, priceFactor, priceYearPending } from '../price-index';
import type { MapData } from './short-answer';

/*
 * „Pe scurt” on /cauta with its sums adjusted for inflation (owner, 10 December 2026; lib/price-index.ts, lib/sum-mode.ts).
 * The answers come from the Ask engine as SEAP states them; their adjusted reading is made here, where it can be made
 * whole:
 *   – a selection of one year: every sum of it by that year's factor (the order and the shares stay);
 *   – a list of years: each year by its own factor;
 *   – a total or a ranking over several years: the engine's own adjusted twin (lib/ask/real-shared.ts), where it sends one.
 * When one of the block's sums has no adjusted reading, the whole block stays as SEAP states it and says „neajustat”:
 * never an adjusted total beside rows that are not, and never adjusted values in the other order. The largest
 * purchases are single records and keep their SEAP values. Pure, so it is tested.
 */

type Sum = { value: number; count: number; joint?: number };
type Side = { entityId: string | null; name: string; value: number; count: number; joint?: number };
/** What /api/ask answers with for „Pe scurt” (app/cauta/Understood.tsx). */
export type ShortData =
  | { block: 'stat'; stat: Sum }
  | { block: 'table'; rows: Side[]; totals?: { value: number; count: number; entities: number } }
  | { block: 'timeseries'; series: { year: number; value: number; count: number; joint?: number }[] }
  | { block: 'compare'; entities: Side[] }
  | MapData;
/** The engine's adjusted twin of a total or of a ranking's first places, as /api/ask sends it (`real`). */
export type ShortTwin = { block: 'stat'; stat: Sum } | { block: 'table'; rows: Side[]; totals?: { value: number; count: number; entities: number } };
export type ShortKind = 'records' | 'suppliers' | 'authorities' | 'years' | 'counties';
type Period = { yearFrom?: number | undefined; yearTo?: number | undefined };

// `joint`: of a firm's own number, the part won with other winners (app/cauta/Understood.tsx); it follows its value.
const scaled = <T extends { value: number; joint?: number }>(x: T, factor: number): T =>
  (factor === 1 ? x : { ...x, value: x.value * factor, ...(x.joint === undefined ? {} : { joint: x.joint * factor }) });

/** Every sum of an answer by one factor: the answer of a selection of one year. */
export function scaleShort(data: ShortData, factor: number): ShortData {
  switch (data.block) {
    case 'stat': return { ...data, stat: scaled(data.stat, factor) };
    case 'table': return { ...data, rows: data.rows.map((r) => scaled(r, factor)), ...(data.totals ? { totals: scaled(data.totals, factor) } : {}) };
    case 'timeseries': return { ...data, series: data.series.map((p) => scaled(p, factor)) };
    case 'compare': return { ...data, entities: data.entities.map((e) => scaled(e, factor)) };
    case 'map': return { ...data, counties: data.counties.map((c) => scaled(c, factor)), ...(data.unknown ? { unknown: scaled(data.unknown, factor) } : {}) };
  }
}

/**
 * The one year a selection holds, when it holds one: its factor adjusts every sum of the answer. `null`: several years
 * (or all of them). `false`: one year that stays as it is (its annual index is not published, or it is older than the index).
 */
export function oneYearFactor(period: Period): number | null | false {
  if (period.yearFrom === undefined || period.yearFrom !== period.yearTo) return null;
  return priceYearPending(period.yearFrom) || period.yearFrom < PRICE_FIRST_YEAR ? false : priceFactor(period.yearFrom);
}

/** One answer's adjusted reading, or null when it has none. */
function adjustedOne(data: ShortData, twin: ShortTwin | undefined, period: Period): ShortData | null {
  // Years side by side: each by its own factor, the year in progress as it is.
  if (data.block === 'timeseries') return { ...data, series: data.series.map((p) => scaled(p, priceFactor(p.year))) };
  const factor = oneYearFactor(period);
  if (factor === false) return null;
  if (factor !== null) return scaleShort(data, factor);
  if (!twin) return null;
  // The twin counts the same records as the answer, or it is not this answer's.
  if (data.block === 'stat' && twin.block === 'stat') return twin.stat.count === data.stat.count ? { ...data, stat: twin.stat } : null;
  if (data.block === 'table' && twin.block === 'table') {
    if (data.totals && (!twin.totals || twin.totals.count !== data.totals.count)) return null;
    return { ...data, rows: twin.rows, ...(twin.totals ? { totals: twin.totals } : {}) };
  }
  return null;
}

/**
 * The total and the rows of „Pe scurt” adjusted for inflation, or null when the block stays as SEAP states it
 * („neajustat”). `filters` are the total's, `topFilters` the rows' (two years side by side beside the total of one).
 */
export function realShort(q: {
  kind: ShortKind | null; filters: Period; topFilters?: Period | undefined;
  total?: ShortData | undefined; totalReal?: ShortTwin | undefined; top?: ShortData | undefined; topReal?: ShortTwin | undefined;
}): { total: ShortData | undefined; top: ShortData | undefined } | null {
  // The largest purchases are records: each keeps the value SEAP states.
  const top = !q.top || q.kind === 'records' ? q.top : adjustedOne(q.top, q.topReal, q.topFilters ?? q.filters);
  if (top === null) return null;
  if (!q.total) return { total: undefined, top };
  let total = adjustedOne(q.total, q.totalReal, q.filters);
  // The years' own sums rebuild their total, each by its factor, when they add up to it as SEAP states it.
  if (total === null && q.kind === 'years' && q.total.block === 'stat' && q.top?.block === 'timeseries' && top?.block === 'timeseries') {
    const stated = q.top.series.reduce((sum, p) => sum + p.value, 0), whole = q.total.stat.value;
    if (Math.abs(stated - whole) <= Math.max(1, whole * 1e-6)) total = { ...q.total, stat: { ...q.total.stat, value: top.series.reduce((sum, p) => sum + p.value, 0) } };
  }
  return total === null ? null : { total, top };
}

/** One sum of a selection (a domain's part in the subject's menu): by the year's factor, or the engine's twin; null: it stays as it is. */
export function realSum(value: number, twin: number | undefined, period: Period): number | null {
  const factor = oneYearFactor(period);
  if (factor === false) return null;
  return factor !== null ? value * factor : twin ?? null;
}
