import { describe, expect, it } from "vitest";
import type { DbSql } from "@seap/db";
import { PRICE_BASE_YEAR, PRICE_FACTORS, PRICE_REAL_SCALE } from "@seap/domain";
import { PRICE_BASE_YEAR_COMMENT, REAL_TWIN_COMMENT, priceBaseYearSql, realRoundSql, realValueSql, yearTextSql } from "./price-real.js";

/** A tagged template that keeps the text and the values, as postgres.js fragments nest: enough to read the SQL back. */
type Fragment = { text: string; values: unknown[] };
function tag(chunks: TemplateStringsArray, ...values: unknown[]): Fragment {
  const out: Fragment = { text: "", values: [] };
  chunks.forEach((chunk, i) => {
    out.text += chunk;
    if (i >= values.length) return;
    const value = values[i];
    if (value && typeof value === "object" && "text" in value && "values" in value) {
      out.text += (value as Fragment).text;
      out.values.push(...(value as Fragment).values);
    } else {
      out.text += `$${out.values.push(value)}`;
    }
  });
  return out;
}
const q = tag as unknown as DbSql;
const read = (fragment: unknown) => fragment as Fragment;

describe("the SQL of a sum stored at the base year's prices", () => {
  it("multiplies the value by the factor of the record's own year, and by 1 for any other year or none", () => {
    const fragment = read(realValueSql(q, q`ct.closing_value`, q`left(ct.finalization_date, 4)`));
    expect(fragment.text.startsWith("(ct.closing_value * (case left(ct.finalization_date, 4) when $1 then $2::numeric")).toBe(true);
    expect(fragment.text.endsWith(" else 1 end))")).toBe(true);
    // One (year, factor) pair for every year before the base, with the site's own numeric factors.
    expect(fragment.values).toEqual(PRICE_FACTORS.flatMap(([year, factor]) => [String(year), factor.toFixed(6)]));
    expect(fragment.values).not.toContain(String(PRICE_BASE_YEAR));
  });

  it("rounds a sum once, to the ban", () => {
    const fragment = read(realRoundSql(q, q`sum(vr)`));
    expect(fragment.text).toBe("round(sum(vr), $1::int)");
    expect(fragment.values).toEqual([PRICE_REAL_SCALE]);
    expect(PRICE_REAL_SCALE).toBe(2);
  });

  it("stamps the code's base year and reads a year as the marts write it", () => {
    expect(read(priceBaseYearSql(q))).toEqual({ text: "$1::int", values: [PRICE_BASE_YEAR] });
    expect(read(yearTextSql(q, q`finalization_date`)).text).toBe("to_char(finalization_date, 'YYYY')");
  });

  it("describes the columns without naming a schema, which the shadow build would rewrite, or a quote", () => {
    for (const comment of [REAL_TWIN_COMMENT, PRICE_BASE_YEAR_COMMENT]) {
      expect(comment).not.toMatch(/\b(core|marts|reference)\./);
      expect(comment).not.toContain("'");
    }
  });
});
