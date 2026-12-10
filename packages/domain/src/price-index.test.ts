import { describe, expect, it } from "vitest";
import {
  CPI_ANNUAL, PRICE_BASE_YEAR, PRICE_FACTOR_SQL_SCALE, PRICE_FACTORS, PRICE_FIRST_YEAR, priceBaseCurrent, priceFactor, priceFactorSql,
} from "./price-index.js";

/** A tagged template that keeps the text and the values, as postgres.js fragments nest: enough to read the SQL back. */
type Fragment = { text: string; values: unknown[] };
function sql(chunks: TemplateStringsArray, ...values: unknown[]): Fragment {
  const out: Fragment = { text: "", values: [] };
  chunks.forEach((chunk, i) => {
    out.text += chunk;
    if (i >= values.length) return;
    const value = values[i];
    if (value && typeof value === "object" && "text" in value && "values" in value) {
      out.text += (value as Fragment).text;
      out.values.push(...(value as Fragment).values);
    } else {
      out.text += "?";
      out.values.push(value);
    }
  });
  return out;
}

describe("the price index shared by the site and by processing", () => {
  it("has an index for every year from the first to the base, with no gap", () => {
    for (let year = PRICE_FIRST_YEAR + 1; year <= PRICE_BASE_YEAR; year++) expect(CPI_ANNUAL[year], String(year)).toBeGreaterThan(0);
    expect(Object.keys(CPI_ANNUAL)).toHaveLength(PRICE_BASE_YEAR - PRICE_FIRST_YEAR);
  });

  it("compounds year by year: each factor is the next year's factor times the next year's index", () => {
    const factors = new Map(PRICE_FACTORS);
    for (const [year, factor] of PRICE_FACTORS) {
      const next = year + 1 === PRICE_BASE_YEAR ? 1 : factors.get(year + 1)!;
      expect(factor).toBeCloseTo(next * (CPI_ANNUAL[year + 1]! / 100), 12);
    }
    expect(priceFactor(PRICE_BASE_YEAR)).toBe(1);
    expect(priceFactor(PRICE_BASE_YEAR + 1)).toBe(1);
    expect(priceFactor(PRICE_FIRST_YEAR - 1)).toBe(1);
    expect(priceFactor(null)).toBe(1);
  });

  it("writes the same factors into a query, as numerics of a fixed scale, and 1 for any other year", () => {
    const fragment = priceFactorSql(sql, sql`left(d.finalization_date, 4)`) as Fragment;
    expect(fragment.text.startsWith("(case left(d.finalization_date, 4) when ? then ?::numeric")).toBe(true);
    expect(fragment.text.endsWith(" else 1 end)")).toBe(true);
    const pairs: [string, string][] = [];
    for (let i = 0; i < fragment.values.length; i += 2) pairs.push([String(fragment.values[i]), String(fragment.values[i + 1])]);
    expect(pairs).toEqual(PRICE_FACTORS.map(([year, factor]) => [String(year), factor.toFixed(PRICE_FACTOR_SQL_SCALE)]));
    // The base year and the year in progress are not in the list: they fall to `else 1`.
    expect(pairs.some(([year]) => Number(year) >= PRICE_BASE_YEAR)).toBe(false);
  });

  it("trusts a stored sum only when it was computed for the base year the code has now", () => {
    expect(priceBaseCurrent(PRICE_BASE_YEAR)).toBe(true);
    expect(priceBaseCurrent(String(PRICE_BASE_YEAR))).toBe(true);
    expect(priceBaseCurrent(PRICE_BASE_YEAR - 1)).toBe(false);
    expect(priceBaseCurrent(null)).toBe(false);
    expect(priceBaseCurrent(undefined)).toBe(false);
    expect(priceBaseCurrent("")).toBe(false);
  });
});
