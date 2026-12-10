import { describe, expect, it } from "vitest";
import { mapSelectionQuery, MapError, nearRows, parseMapSelection, rowsAtBasePrices, sumByInstitution, yearsPending, type MapRow } from "./map-capita-shared";
import { PRICE_BASE_YEAR, priceFactor } from "./price-index";

const params = (q: string) => new URLSearchParams(q);
const base = String(PRICE_BASE_YEAR), pending = String(PRICE_BASE_YEAR + 1);

describe("/harta at the base year's prices (owner, 10 December 2026)", () => {
  it("reads adj=1, round-trips it, and leaves a selection without it exactly as before", () => {
    expect(parseMapSelection(params(""))).toEqual({ level: "county", county: null, years: "all", cpv: "all", dataset: "all", kind: "local_admin", withInstitutions: false });
    expect(parseMapSelection(params("adj=0"))).not.toHaveProperty("adjusted");
    const s = parseMapSelection(params("years=2020&adj=1"));
    expect(s.adjusted).toBe(true);
    expect(mapSelectionQuery(s)).toContain("adj=1");
    expect(parseMapSelection(params(mapSelectionQuery(s)))).toEqual(s);
    expect(mapSelectionQuery(parseMapSelection(params("years=2020")))).not.toContain("adj");
    expect(() => parseMapSelection(params("adj=da"))).toThrow(MapError);
  });

  it("takes each row by its own year's factor; the base year, the year in progress and an undated row stay", () => {
    const rows: MapRow[] = [
      { a: 0, y: "2019", src: "da", c: "45", v: 100, n: 1 },
      { a: 0, y: base, src: "da", c: "45", v: 100, n: 1 },
      { a: 1, y: pending, src: "contracts", c: "33", v: 100, n: 2 },
      { a: 1, y: null, src: "contracts", c: null, v: 100, n: 3 },
    ];
    const real = rowsAtBasePrices(rows);
    expect(real[0]).toEqual({ ...rows[0], v: 100 * priceFactor(2019) });
    expect(real[1]).toBe(rows[1]);
    expect(real[2]).toBe(rows[2]);
    expect(real[3]).toBe(rows[3]);
    // the records are counted as before, and the source rows are untouched
    expect(rows[0]!.v).toBe(100);
    const all = { years: "all" as const, cpv: "all" as const, dataset: "all" as const };
    expect([...sumByInstitution(real, 2, all).n]).toEqual([...sumByInstitution(rows, 2, all).n]);
    expect(sumByInstitution(real, 2, all).v[0]).toBeCloseTo(100 * priceFactor(2019) + 100, 9);
    expect(sumByInstitution(real, 2, all).v[1]).toBe(200);
  });

  it("a year before the base year alone is still adjusted, so two institutions can change places", () => {
    // A contracted more, but in the base year; B less, long before it.
    const rows: MapRow[] = [{ a: 0, y: base, src: "da", c: "45", v: 120, n: 1 }, { a: 1, y: "2018", src: "da", c: "45", v: 100, n: 1 }];
    const all = { years: "all" as const, cpv: "all" as const, dataset: "all" as const };
    const stated = sumByInstitution(rows, 2, all).v, real = sumByInstitution(rowsAtBasePrices(rows), 2, all).v;
    expect(stated[0]! > stated[1]!).toBe(true);
    expect(real[1]! > real[0]!).toBe(true);
    expect(sumByInstitution(rowsAtBasePrices(rows), 2, { ...all, years: ["2018"] }).v[1]).toBeCloseTo(100 * priceFactor(2018), 9);
  });

  it("counts the rows near a UAT's place, so a panel can keep room for the reading that lists more", () => {
    const neighbours = Array.from({ length: 10 }, (_, i) => ({ perCapita: i === 9 ? null : 100 - i }));
    expect(nearRows({ place: 1, neighbours })).toBe(4);
    expect(nearRows({ place: 3, neighbours })).toBe(6);
    expect(nearRows({ place: 5, neighbours })).toBe(7);
    expect(nearRows({ place: 9, neighbours })).toBe(4);
    expect(nearRows({ place: null, neighbours })).toBe(0);
  });

  it("knows a selection that stays unadjusted: only years whose index is not published yet", () => {
    expect(yearsPending([pending])).toBe(true);
    expect(yearsPending([base, pending])).toBe(false);
    expect(yearsPending([base])).toBe(false);
    expect(yearsPending("all")).toBe(false);
  });
});
