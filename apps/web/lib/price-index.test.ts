import { describe, expect, it } from "vitest";
import { atBasePrices, PRICE_BASE_YEAR, PRICE_FACTORS, priceFactor, priceYearPending, REAL_UNIT } from "./price-index";

describe("sums at the base year's prices", () => {
  it("takes the last year INS has published as the base", () => {
    expect(PRICE_BASE_YEAR).toBe(2025);
    expect(REAL_UNIT).toBe("lei 2025");
  });

  it("compounds every annual index after the sum's year, up to the base year", () => {
    // 2020 … 2025: 1,0263 × 1,0505 × 1,1380 × 1,1040 × 1,0559 × 1,0732
    expect(priceFactor(2019)).toBeCloseTo(1.5349, 4);
    expect(priceFactor("2024")).toBeCloseTo(1.0732, 4);
    expect(priceFactor("2019-12-05")).toBeCloseTo(1.5349, 4);
    expect(PRICE_FACTORS.map(([year]) => year)).toEqual([2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024]);
  });

  it("leaves the base year, the year in progress and an unknown year as they are", () => {
    expect(priceFactor(2025)).toBe(1);
    expect(priceFactor(2026)).toBe(1);
    expect(priceFactor(null)).toBe(1);
    expect(priceFactor("")).toBe(1);
    expect(priceFactor(1999)).toBe(1);
    expect(priceYearPending(2026)).toBe(true);
    expect(priceYearPending(2025)).toBe(false);
  });

  it("adjusts an amount by its year", () => {
    expect(Math.round(atBasePrices("24091355", "2019-12-05"))).toBe(Math.round(24091355 * priceFactor(2019)));
    expect(atBasePrices(null, 2019)).toBe(0);
  });
});
