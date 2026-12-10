import { describe, expect, it } from "vitest";
import { PRICE_BASE_YEAR, PRICE_FACTORS } from "@seap/domain";
import { COVERAGE_REAL_SUMS } from "../normalize/coverage.js";
import { PRICE_FACTOR_BOUNDS, coverageTwinProblems, withinFactorBounds } from "./price-twins.js";

const base = String(PRICE_BASE_YEAR);

describe("the factor bounds of a sum stored at the base year's prices", () => {
  it("span every factor a query applies, 1 included", () => {
    expect(PRICE_FACTOR_BOUNDS.min).toBeLessThanOrEqual(1);
    expect(PRICE_FACTOR_BOUNDS.max).toBeGreaterThanOrEqual(1);
    for (const [, factor] of PRICE_FACTORS) {
      expect(Number(factor.toFixed(6))).toBeGreaterThanOrEqual(PRICE_FACTOR_BOUNDS.min);
      expect(Number(factor.toFixed(6))).toBeLessThanOrEqual(PRICE_FACTOR_BOUNDS.max);
    }
  });

  it("accept a twin between its sum at the smallest and at the largest factor, to the ban", () => {
    expect(withinFactorBounds(1000, 1000 * PRICE_FACTOR_BOUNDS.min)).toBe(true);
    expect(withinFactorBounds(1000, 1000 * PRICE_FACTOR_BOUNDS.max)).toBe(true);
    expect(withinFactorBounds(1000, 1000 * PRICE_FACTOR_BOUNDS.max + 0.01)).toBe(true);
    expect(withinFactorBounds(1000, 1000 * PRICE_FACTOR_BOUNDS.max + 0.5)).toBe(false);
    expect(withinFactorBounds(1000, 1000 * PRICE_FACTOR_BOUNDS.min - 0.5)).toBe(false);
    expect(withinFactorBounds(0, 0)).toBe(true);
    expect(withinFactorBounds(0, 1)).toBe(false);
    expect(withinFactorBounds(1000, Number.NaN)).toBe(false);
    // The inventory's largest sums (hundreds of billions of lei, long decimals) stay comparable.
    expect(withinFactorBounds(719784248021.2539609822731051512969, 719784248021.25)).toBe(true);
  });
});

describe("the inventory's twins", () => {
  const contracts = {
    price_base_year: base, above_value_cap: "4", above_value_cap_value: "12660728916.49",
    above_value_cap_value_real: (12660728916.49 * PRICE_FACTOR_BOUNDS.max).toFixed(2),
    title_classified_included_value: "719784248021.2539609822731051512969", title_classified_included_value_real: "719784248021.25",
  };

  it("accepts an observation whose sums each have a plausible twin and the code's base year", () => {
    expect(coverageTwinProblems("contracts", contracts)).toEqual([]);
    expect(coverageTwinProblems("da", { price_base_year: base, supplier_is_authority_value: "0", supplier_is_authority_value_real: "0" })).toEqual([]);
    // A sum the observation does not hold needs no twin.
    expect(coverageTwinProblems("da", { price_base_year: base })).toEqual([]);
  });

  it("names every sum of the site's inventory", () => {
    expect(COVERAGE_REAL_SUMS.da).toEqual(["supplier_is_authority_value"]);
    expect([...COVERAGE_REAL_SUMS.contracts].sort()).toEqual(["above_value_cap_counted_value", "above_value_cap_value",
      "title_classified_included_value", "title_classified_value", "value_held_under_cap_value", "winner_is_authority_value"]);
  });

  it("refuses another base year, a missing one and a missing observation", () => {
    expect(coverageTwinProblems("contracts", { ...contracts, price_base_year: String(PRICE_BASE_YEAR - 1) })).toHaveLength(1);
    const { price_base_year: _dropped, ...withoutBase } = contracts;
    expect(coverageTwinProblems("contracts", withoutBase)).toHaveLength(1);
    expect(coverageTwinProblems("contracts", undefined)).toEqual(["contracts: no observation"]);
    expect(coverageTwinProblems("contracts", [])).toEqual(["contracts: no observation"]);
  });

  it("refuses a sum without a twin, a twin without a sum, a twin that is not money and one outside the factors", () => {
    const { above_value_cap_value_real: _twin, ...withoutTwin } = contracts;
    expect(coverageTwinProblems("contracts", withoutTwin)).toHaveLength(1);
    const { above_value_cap_value: _sum, ...withoutSum } = contracts;
    expect(coverageTwinProblems("contracts", withoutSum)).toHaveLength(1);
    expect(coverageTwinProblems("contracts", { ...contracts, above_value_cap_value_real: "12660728916.491" })).toHaveLength(1);
    expect(coverageTwinProblems("contracts", { ...contracts, above_value_cap_value_real: 12660728916.49 })).toHaveLength(1);
    expect(coverageTwinProblems("contracts", { ...contracts, above_value_cap_value_real: (12660728916.49 * PRICE_FACTOR_BOUNDS.max * 2).toFixed(2) })).toHaveLength(1);
    expect(coverageTwinProblems("da", { price_base_year: base, supplier_is_authority_value: "19205.19", supplier_is_authority_value_real: "0" })).toHaveLength(1);
  });
});
