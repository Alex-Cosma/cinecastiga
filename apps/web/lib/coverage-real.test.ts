import { describe, expect, it } from "vitest";
import type { Observation } from "./coverage";
import { coverageRealSum, coverageSumsReading } from "./coverage-real";
import { PRICE_BASE_YEAR } from "./price-index";

const plain: Observation = { available: "10", missing_date: "0", date_from: null, date_to: null };
const base = String(PRICE_BASE_YEAR);

describe("the inventory's sums at the base year's prices", () => {
  it("reads a twin only when it was computed for the base year the code has now", () => {
    const o: Observation = { ...plain, above_value_cap_value: "100.50", above_value_cap_value_real: "130.25", price_base_year: base };
    expect(coverageRealSum(o, "above_value_cap_value")).toBe("130.25");
    expect(coverageRealSum({ ...o, price_base_year: String(PRICE_BASE_YEAR - 1) }, "above_value_cap_value")).toBeNull();
    expect(coverageRealSum({ ...plain, above_value_cap_value: "100.50", above_value_cap_value_real: "130.25" }, "above_value_cap_value")).toBeNull();
    expect(coverageRealSum({ ...plain, above_value_cap_value: "100.50", price_base_year: base }, "above_value_cap_value")).toBeNull();
    expect(coverageRealSum({ ...o, above_value_cap_value_real: "n/a" }, "above_value_cap_value")).toBeNull();
  });

  it("an inventory calculated before the twins keeps every sum and says so", () => {
    expect(coverageSumsReading({ ...plain, supplier_is_authority_value: "19205.19" })).toBe("neajustat");
    expect(coverageSumsReading(plain)).toBe("none");
  });

  it("a card is adjusted only when every sum it holds has its twin: never some beside others", () => {
    const whole: Observation = { ...plain, price_base_year: base, above_value_cap_value: "1", above_value_cap_value_real: "2", winner_is_authority_value: "3", winner_is_authority_value_real: "4" };
    expect(coverageSumsReading(whole)).toBe("ajustat");
    const { winner_is_authority_value_real: _missing, ...partial } = whole;
    expect(coverageSumsReading(partial)).toBe("neajustat");
    expect(coverageSumsReading({ ...whole, price_base_year: "2024" })).toBe("neajustat");
    // the threshold is not a sum: it has no twin and asks for none
    expect(coverageSumsReading({ ...whole, value_cap: "1000000000" })).toBe("ajustat");
  });
});
