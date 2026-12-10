import { describe, expect, it } from 'vitest';
import { PRICE_BASE_YEAR, priceFactor } from '../price-index';
import { oneYearFactor, realShort, realSum, scaleShort, type ShortData } from './short-answer-real';

const stat = (value: number, count = 10): ShortData => ({ block: 'stat', stat: { value, count } });
const row = (name: string, value: number, count = 1) => ({ entityId: name, name, value, count });
const table = (...rows: ReturnType<typeof row>[]): ShortData => ({ block: 'table', rows });
const pendingYear = PRICE_BASE_YEAR + 1;

describe('„Pe scurt” adjusted for inflation', () => {
  it('a selection of one year takes that year\'s factor everywhere, order and shares kept', () => {
    const f = priceFactor(2020);
    expect(f).toBeGreaterThan(1);
    const real = realShort({ kind: 'suppliers', filters: { yearFrom: 2020, yearTo: 2020 }, total: stat(1000), top: table(row('a', 600), row('b', 400)) });
    expect(real?.total).toEqual(stat(1000 * f));
    expect(real?.top).toEqual(table(row('a', 600 * f), row('b', 400 * f)));
  });

  it('the base year reads the same and is adjusted; the year in progress stays unadjusted', () => {
    expect(realShort({ kind: null, filters: { yearFrom: PRICE_BASE_YEAR, yearTo: PRICE_BASE_YEAR }, total: stat(500) })?.total).toEqual(stat(500));
    expect(oneYearFactor({ yearFrom: pendingYear, yearTo: pendingYear })).toBe(false);
    expect(realShort({ kind: null, filters: { yearFrom: pendingYear, yearTo: pendingYear }, total: stat(500) })).toBeNull();
  });

  it('several years need the engine\'s twin: without it the whole block stays as it is', () => {
    expect(realShort({ kind: 'suppliers', filters: {}, total: stat(1000), top: table(row('a', 600)) })).toBeNull();
    // a twin for the total alone is not enough: never an adjusted total beside rows that are not
    expect(realShort({ kind: 'suppliers', filters: {}, total: stat(1000), totalReal: { block: 'stat', stat: { value: 1300, count: 10 } }, top: table(row('a', 600)) })).toBeNull();
  });

  it('with both twins the ranking is the engine\'s adjusted one, in its own order', () => {
    const real = realShort({
      kind: 'suppliers', filters: { yearFrom: 2019, yearTo: 2024 },
      total: stat(1000), totalReal: { block: 'stat', stat: { value: 1300, count: 10 } },
      top: table(row('a', 600), row('b', 400)), topReal: { block: 'table', rows: [row('b', 640), row('a', 620)] },
    });
    expect(real?.total).toEqual(stat(1300));
    expect(real?.top).toEqual(table(row('b', 640), row('a', 620)));
  });

  it('a twin that counts other records is not this answer\'s', () => {
    expect(realShort({ kind: null, filters: {}, total: stat(1000, 10), totalReal: { block: 'stat', stat: { value: 1300, count: 11 } } })).toBeNull();
  });

  it('the largest purchases keep their values; the total beside them follows', () => {
    const records = table(row('contract', 900));
    const real = realShort({ kind: 'records', filters: { yearFrom: 2021, yearTo: 2021 }, total: stat(1000), top: records });
    expect(real?.top).toBe(records);
    expect(real?.total).toEqual(stat(1000 * priceFactor(2021)));
  });

  it('years side by side: each by its own factor, and their total rebuilt from them', () => {
    const series: ShortData = { block: 'timeseries', series: [{ year: 2020, value: 400, count: 4 }, { year: PRICE_BASE_YEAR, value: 500, count: 5 }, { year: pendingYear, value: 100, count: 1 }] };
    const real = realShort({ kind: 'years', filters: {}, total: stat(1000), top: series });
    const adjusted = 400 * priceFactor(2020) + 500 + 100;
    expect(real?.top).toEqual({ block: 'timeseries', series: [{ year: 2020, value: 400 * priceFactor(2020), count: 4 }, { year: PRICE_BASE_YEAR, value: 500, count: 5 }, { year: pendingYear, value: 100, count: 1 }] });
    expect(real?.total?.block === 'stat' && real.total.stat.value).toBeCloseTo(adjusted, 6);
    // years that do not add up to the total cannot rebuild it
    expect(realShort({ kind: 'years', filters: {}, total: stat(5000), top: series })).toBeNull();
  });

  it('counties and a comparison scale within one year only', () => {
    const map: ShortData = { block: 'map', counties: [{ county: 'Cluj', value: 100, count: 2 }], unknown: { value: 10, count: 1 } };
    const f = priceFactor(2022);
    expect(scaleShort(map, f)).toEqual({ block: 'map', counties: [{ county: 'Cluj', value: 100 * f, count: 2 }], unknown: { value: 10 * f, count: 1 } });
    expect(realShort({ kind: 'counties', filters: { yearFrom: 2018, yearTo: 2024 }, total: map, top: map })).toBeNull();
    const sides: ShortData = { block: 'compare', entities: [row('x', 10), row('y', 20)] };
    expect(realShort({ kind: null, filters: {}, total: sides })).toBeNull();
    expect(realShort({ kind: null, filters: { yearFrom: 2022, yearTo: 2022 }, total: sides })?.total).toEqual({ block: 'compare', entities: [row('x', 10 * f), row('y', 20 * f)] });
  });

  it('one sum of a selection: the year\'s factor, else the twin, else nothing', () => {
    expect(realSum(100, undefined, { yearFrom: 2020, yearTo: 2020 })).toBeCloseTo(100 * priceFactor(2020), 9);
    expect(realSum(100, 130, {})).toBe(130);
    expect(realSum(100, undefined, {})).toBeNull();
    expect(realSum(100, 130, { yearFrom: pendingYear, yearTo: pendingYear })).toBeNull();
  });
});
