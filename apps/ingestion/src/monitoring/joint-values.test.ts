import { describe, expect, it } from "vitest";
import { ASK_JOINT_TABLES, shadowSql, type DbSql } from "@seap/db";
import { JOINT_VALUE_CHECKS, jointVerdict, validateJointValues } from "./joint-values.js";

const counters = ["split_changed", "alone_mismatches"] as const;

describe("the verdict of a check on the sums of contracts with several winners", () => {
  it("passes when every counter is zero and something was compared", () => {
    expect(jointVerdict("joint_values_rollups", "scope", { checked: "182981", split_changed: "0", alone_mismatches: "0" }, counters, "checked"))
      .toMatchObject({ check: "joint_values_rollups", passed: true, scope: "scope" });
  });

  it("fails on one broken row, whichever counter it lands in", () => {
    expect(jointVerdict("c", "s", { checked: "10", split_changed: "0", alone_mismatches: "1" }, counters, "checked").passed).toBe(false);
    expect(jointVerdict("c", "s", { checked: "10", split_changed: "1", alone_mismatches: "0" }, counters, "checked").passed).toBe(false);
  });

  it("fails when a counter is missing or null: a query that compared nothing must not pass", () => {
    expect(jointVerdict("c", "s", { checked: "10", split_changed: "0" }, counters, "checked").passed).toBe(false);
    expect(jointVerdict("c", "s", { checked: "10", split_changed: "0", alone_mismatches: null }, counters, "checked").passed).toBe(false);
    expect(jointVerdict("c", "s", undefined, counters, "checked")).toMatchObject({ passed: false, details: { missing: "no result" } });
  });

  it("fails when nothing was checked, where the check says something must be", () => {
    expect(jointVerdict("c", "s", { checked: "0", split_changed: "0", alone_mismatches: "0" }, counters, "checked").passed).toBe(false);
    expect(jointVerdict("c", "s", { split_changed: "0", alone_mismatches: "0" }, counters, "checked").passed).toBe(false);
    // Without that demand (a table that may be empty) zero counters are enough.
    expect(jointVerdict("c", "s", { split_changed: "0", alone_mismatches: "0" }, counters).passed).toBe(true);
  });
});

/** A connection that records the text of every statement it is asked to run; fragments are rendered in place, values as `$`. */
function recording(columns: readonly string[]) {
  type Piece = { strings: readonly string[]; values: unknown[] };
  const render = (piece: Piece): string => piece.strings.reduce((out, text, i) => out + text + (i < piece.values.length ? value(piece.values[i]) : ""), "");
  const value = (v: unknown): string => (v && typeof v === "object" && "strings" in v ? render(v as Piece) : "$");
  const statements: string[] = [];
  const tag = (strings: readonly string[], ...values: unknown[]) => ({
    strings, values,
    then(resolve: (rows: unknown[]) => void) {
      const text = render({ strings, values });
      statements.push(text);
      // The probe of the columns: every table has every column asked for; anything else answers one empty row.
      resolve(text.includes("pg_attribute") ? [...ASK_JOINT_TABLES, "agg_top_entities", "agg_months", "agg_map_year", "agg_national", "entity_profile", "top_entities", "entity_top_partners"]
        .flatMap(t => columns.map(c => ({ t, c }))) : [{}]);
    },
  });
  return { q: Object.assign(tag, { array: (list: unknown) => list }) as unknown as DbSql, statements };
}
const EVERY_COLUMN = ["nc", "nc_plaf", "mx", "v_plaf", "n_contracts_joint", "joint_ron_full"];

describe("the statements of the checks", () => {
  it("fail every check, without reading a row, when a table lacks its columns", async () => {
    const { q, statements } = recording(EVERY_COLUMN.filter(column => column !== "nc"));
    const checks = await validateJointValues(q);
    expect(checks.map(check => [check.check, check.passed])).toEqual(JOINT_VALUE_CHECKS.map(check => [check, false]));
    expect((checks[0]!.details as { missing: string[] }).missing).toEqual(ASK_JOINT_TABLES.map(table => `${table}.nc`));
    expect(statements).toHaveLength(1);
  });

  // The shadow build validates through a connection that redirects the schemas named in the SQL text
  // (packages/db/src/shadow.ts); its role cannot read the live ones. A table named as `marts.` + an identifier
  // parameter would be cut in two and stay on the live schema.
  it("name every table whole, so the shadow build reads its own schemas", async () => {
    const { q, statements } = recording(EVERY_COLUMN);
    const checks = await validateJointValues(shadowSql(q));
    expect(checks.map(check => check.check)).toEqual([...JOINT_VALUE_CHECKS]);
    // The probe, six rollups, the profiles, the rankings, two largest-record statements.
    expect(statements.length).toBeGreaterThanOrEqual(11);
    for (const text of statements) {
      expect(text, text).not.toMatch(/(?<![\w$])(core|marts|reference)\./);
      expect(text, text).not.toMatch(/\.\s*\$/);
    }
    for (const table of [...ASK_JOINT_TABLES, "agg_top_entities", "agg_months", "agg_map_year", "entity_profile", "top_entities", "entity_top_partners", "contract_transactions"])
      expect(statements.some(text => text.includes(`marts_next.${table}`)), table).toBe(true);
    expect(statements[0]).toContain("to_regclass('marts_next.' || n.t)");
  });
});
