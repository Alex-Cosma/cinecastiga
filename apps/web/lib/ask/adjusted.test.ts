import { describe, expect, it } from "vitest";
import type { DbSql } from "@seap/db";
import { PRICE_BASE_YEAR, PRICE_FACTORS } from "../price-index";
import { adjusting, forgetAdjustedColumns, mart, martAs, readingKey, recordValue, sourceMart, sourceValueColumn, withAdjusted } from "./adjusted";

/*
 * Without a database: a fake `sql` renders each fragment as text (identifiers quoted, parameters numbered), and
 * answers the one query an adjusted run asks of the catalog: the marts' columns.
 */
const COLUMNS: Record<string, string[]> = {
  da_transactions: ["sicap_da_id", "authority_id", "closing_value", "finalization_date"],
  contract_transactions: ["contract_id", "authority_id", "closing_value", "finalization_date"],
  agg_months: ["src", "y", "m", "v", "n", "mx"],
  agg_entity_year: ["role", "eid", "y", "v", "n"],
  entity_profile: ["entity_id", "role", "total_ron_split"],
  entity_flags: ["entity_id", "role", "total_ron", "log_total_ron", "score", "total_ron_real", "price_base_year", "log_total_ron_real"],
};
/** The base year the profiles' stored sums were computed for, as the probe reads it. */
let storedBase: number | null = PRICE_BASE_YEAR;
type Part = { strings?: string[]; values?: unknown[]; id?: string; array?: unknown[] };
const fake = Object.assign(
  (first: TemplateStringsArray | string, ...values: unknown[]) => typeof first === "string"
    ? { id: first }
    : Object.assign(Promise.resolve(Object.entries(COLUMNS).flatMap(([t, cs]) => cs.map((c) => ({ t, c, lo: storedBase, hi: storedBase, nulls: storedBase === null ? 3 : 0 })))), { strings: [...first], values }),
  { array: (values: unknown[]) => ({ array: [...values] }) },
) as unknown as DbSql;
function render(fragment: unknown): string {
  let n = 0;
  const walk = (x: unknown): string => {
    const f = x as Part;
    if (f && Array.isArray(f.strings)) return f.strings.reduce((out, s, i) => out + s + (i < f.values!.length ? walk(f.values![i]) : ""), "");
    if (f && typeof f === "object" && typeof f.id === "string") return `"${f.id}"`;
    return `$${++n}`;
  };
  return walk(fragment).replace(/\s+/g, " ").trim();
}

describe("outside an adjusted run", () => {
  it("names the marts as it always did and reads the record's own value", () => {
    expect(adjusting()).toBe(false);
    expect(readingKey()).toBe("");
    expect(render(mart(fake, "agg_months"))).toBe("marts.agg_months");
    expect(render(martAs(fake, "contract_transactions"))).toBe("marts.contract_transactions");
    expect(render(sourceMart(fake, "da_transactions"))).toBe("marts.da_transactions");
    expect(render(recordValue(fake))).toBe("d.closing_value");
    expect(render(sourceValueColumn(fake))).toBe("");
  });
});

describe("inside an adjusted run", () => {
  it("reads a transaction mart through its twin: the value by its year's factor, the source's value beside it", async () => {
    forgetAdjustedColumns();
    await withAdjusted(fake, async () => {
      expect(adjusting()).toBe(true);
      expect(readingKey()).not.toBe("");
      const text = render(martAs(fake, "da_transactions"));
      expect(text).toMatch(/^\(select t\."sicap_da_id", t\."authority_id", t\."closing_value" \* \(case left\(t\.finalization_date, 4\) when \$1 then \$2::numeric/);
      expect(text).toContain(`else 1 end) as "closing_value", t."closing_value" as "closing_value_src", t."finalization_date" from marts.da_transactions t) "da_transactions"`);
      // One `when` per year before the base year, none for the base year or after it.
      expect(text.match(/ when \$/g)).toHaveLength(PRICE_FACTORS.length);
      expect(PRICE_FACTORS.every(([year]) => year < PRICE_BASE_YEAR)).toBe(true);
      expect(render(recordValue(fake))).toBe("d.closing_value_src");
      expect(render(sourceValueColumn(fake))).toBe(", closing_value_src");
    });
    expect(adjusting()).toBe(false);
  });
  it("adjusts every value column of a rollup by its own year and keeps the others", async () => {
    await withAdjusted(fake, async () => {
      const text = render(mart(fake, "agg_months"));
      expect(text).toContain(`t."v" * (case t.y when`);
      expect(text).toContain(`as "v", t."v" as "v_src", t."n", t."mx" * (case t.y when`);
      expect(text).toContain(`as "mx", t."mx" as "mx_src" from marts.agg_months t)`);
    });
  });
  it("rebuilds the marts without a year from the ones that keep it", async () => {
    await withAdjusted(fake, async () => {
      expect(render(martAs(fake, "agg_national"))).toMatch(/^\(select src, sum\(v \* \(case y when .* from marts\.agg_national_mix group by src\) "agg_national"$/);
      expect(render(mart(fake, "agg_top_entities"))).toContain("from marts.agg_entity_year group by role, eid)");
      expect(render(mart(fake, "agg_map_county"))).toContain("from marts.agg_map_year where county is not null group by county)");
      expect(render(mart(fake, "entity_profile"))).toContain(`coalesce(x.v, 0) as total_ron_split from marts.entity_profile t left join (`);
    });
  });
  it("reads the risk profiles' stored sums, the SEAP sum beside them, and leaves the score alone", async () => {
    forgetAdjustedColumns();
    await withAdjusted(fake, async () => {
      expect(render(mart(fake, "entity_flags"))).toBe(
        `(select t."entity_id", t."role", t."total_ron_real" as "total_ron", t."total_ron" as "total_ron_src", t."log_total_ron_real" as "log_total_ron", t."score", t."total_ron_real", t."price_base_year", t."log_total_ron_real" from marts.entity_flags t)`);
    });
  });
  it("refuses the profiles' stored sums of another base year, or none: the answer then says „neajustat”", async () => {
    for (const stale of [PRICE_BASE_YEAR - 1, null]) {
      storedBase = stale;
      forgetAdjustedColumns();
      await withAdjusted(fake, async () => {
        expect(() => mart(fake, "entity_flags")).toThrow(/base year/);
        // The marts that keep the year are adjusted all the same.
        expect(render(mart(fake, "agg_months"))).toContain(`as "v_src"`);
      });
    }
    storedBase = PRICE_BASE_YEAR;
    forgetAdjustedColumns();
  });
  it("keeps the source's values for what decides which entities are counted", async () => {
    await withAdjusted(fake, async () => {
      expect(render(sourceMart(fake, "contract_transactions"))).toBe("(select t.*, t.closing_value as closing_value_src from marts.contract_transactions t)");
    });
  });
});
