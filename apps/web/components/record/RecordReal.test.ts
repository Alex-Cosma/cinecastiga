import { describe, expect, it } from "vitest";
import { recordRealWords } from "./record-real";
import { formatRon } from "../../lib/format";
import { priceFactor } from "../../lib/price-index";

describe("a record's amount at the base year's prices", () => {
  it("says the amount of an older year in the base year's lei", () => {
    expect(recordRealWords("44481998.64", "2020-05-26")).toBe(`≈ ${formatRon(44481998.64 * priceFactor(2020))} 2025`);
    expect(recordRealWords(432370.28, "2021-07-23 13:22")).toBe(`≈ ${formatRon(432370.28 * priceFactor(2021))} 2025`);
  });

  it("says nothing where the year changes nothing or the amount is missing", () => {
    // The base year, the year in progress, a record without a date.
    expect(recordRealWords("1000", "2025-03-01")).toBeNull();
    expect(recordRealWords("1000", "2026-03-01")).toBeNull();
    expect(recordRealWords("1000", null)).toBeNull();
    expect(recordRealWords(null, "2020-01-01")).toBeNull();
    expect(recordRealWords("0", "2020-01-01")).toBeNull();
    expect(recordRealWords("fără", "2020-01-01")).toBeNull();
  });
});
