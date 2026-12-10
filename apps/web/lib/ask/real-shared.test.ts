import { describe, expect, it } from "vitest";
import { PRICE_BASE_YEAR } from "../price-index";
import type { BlockData } from "./compile";
import { pendingYears, recordsCounted, statesNoSums, twinAgrees } from "./real-shared";

const row = (entityId: string, value: number, count = 1) => ({ entityId, name: `Firma ${entityId}`, county: "Cluj", value, count, population: null });

describe("the adjusted answer beside the answer", () => {
  it("agrees when it counts the same records, whatever the sums and the order", () => {
    const data: BlockData = { block: "table", rows: [row("1", 100, 2), row("2", 90, 5)], totals: { value: 500, count: 20, entities: 9 } };
    const twin: BlockData = { block: "table", rows: [row("2", 130, 5), row("3", 120, 1)], totals: { value: 640, count: 20, entities: 9 } };
    expect(twinAgrees(data, twin)).toBe(true);
    expect(twinAgrees(data, { ...twin, totals: { value: 640, count: 21, entities: 9 } })).toBe(false);
    expect(twinAgrees(data, { ...twin, rows: [row("2", 130, 5)] })).toBe(false);
  });
  it("does not agree with another block or another count of records", () => {
    const stat: BlockData = { block: "stat", stat: { value: 10, count: 3 } };
    expect(twinAgrees(stat, { block: "stat", stat: { value: 14, count: 3 } })).toBe(true);
    expect(twinAgrees(stat, { block: "stat", stat: { value: 14, count: 4 } })).toBe(false);
    expect(twinAgrees(stat, { block: "timeseries", series: [] })).toBe(false);
  });
  it("counts a series', a map's and a breakdown's records", () => {
    expect(recordsCounted({ block: "timeseries", series: [{ year: 2024, value: 1, count: 2 }, { year: 2025, value: 1, count: 3 }] })).toBe(5);
    expect(recordsCounted({ block: "map", counties: [{ county: "Cluj", value: 1, count: 2 }], unknown: { value: 1, count: 1 } })).toBe(3);
    expect(recordsCounted({ block: "table", rows: [row("1", 1)] })).toBeNull();
  });
});

describe("what stays as the source states it", () => {
  it("names the years without a published index", () => {
    expect(pendingYears([{ year: 2019 }, { year: PRICE_BASE_YEAR }, { year: PRICE_BASE_YEAR + 1 }, { year: PRICE_BASE_YEAR + 1 }])).toEqual([PRICE_BASE_YEAR + 1]);
  });
  it("knows the one block without sums of its own", () => {
    expect(statesNoSums({ block: "distribution" } as unknown as BlockData)).toBe(true);
    expect(statesNoSums({ block: "entity_card" } as unknown as BlockData)).toBe(false);
    expect(statesNoSums({ block: "scatter" } as unknown as BlockData)).toBe(false);
    expect(statesNoSums({ block: "stat", stat: { value: 1, count: 1 } })).toBe(false);
  });
});
