import { describe, expect, it } from "vitest";
import { adjustedValueSql } from "./price-adjusted-sql";
import { PRICE_FACTORS } from "./price-index";

/** A tag that writes the query out as text, its parameters in place. */
const text = (strings: TemplateStringsArray, ...values: unknown[]): string =>
  strings.reduce((all, part, i) => all + part + (i < values.length ? String(values[i]) : ""), "");

describe("a record's value at the base year's prices, inside a query", () => {
  const sql = adjustedValueSql(text, "closing_value", "substr(finalization_date,1,4)") as unknown as string;

  it("rounds to bani only where the record's year has a factor", () => {
    expect(sql).toMatch(/^\(case when \(case substr\(finalization_date,1,4\) .* else 1 end\) = 1 then closing_value else round\(closing_value \* \(case .* else 1 end\), 2\) end\)$/);
  });

  it("has one factor per year before the base year, and none for the base year or after", () => {
    for (const [year, factor] of PRICE_FACTORS) expect(sql).toContain(`when ${year} then ${factor.toFixed(6)}::numeric`);
    expect(sql).not.toContain("when 2025");
    expect(sql).not.toContain("when 2026");
  });
});
