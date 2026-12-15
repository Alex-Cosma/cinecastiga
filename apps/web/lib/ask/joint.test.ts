import { describe, expect, it } from "vitest";
import type { DbSql } from "@seap/db";
import { calendarExtras, calendarSelection, extraKeySql, jointExtraSql, onePerContract, onePerContractOf, otherWinners, otherWinnersSql, type CalendarCtx } from "./joint";

/*
 * Without a database: a fake `sql` renders each fragment as text (identifiers quoted, parameters numbered). The
 * figures themselves are checked on a database by the integration tests of the answers (rollups, selection).
 */
type Part = { strings?: string[]; values?: unknown[]; id?: string };
const fake = ((first: TemplateStringsArray | string, ...values: unknown[]) => typeof first === "string" ? { id: first } : { strings: [...first], values }) as unknown as DbSql;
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

const everything: CalendarCtx & Record<string, unknown> = {
  county: null, purchaseKind: null, yearFrom: null, yearTo: null, monthFrom: null, monthTo: null, seriesMonths: null,
  plafond: "da-branch", cpvPrefixes: [], population: null, supplierId: null, kind: null, seatColumn: true, singleBidder: false, buyerIds: [],
};
/** A contract of three winners adds two rows beyond itself, one of two adds one. */
const calendar = [
  { y: "2024", m: "03", county: "Cluj", cpv2: "45", x: 2 },
  { y: "2024", m: "11", county: "Cluj", cpv2: "33", x: 1 },
  { y: "2025", m: "02", county: "Iasi", cpv2: "45", x: 4 },
  { y: "2025", m: "07", county: null, cpv2: null, x: 1 },
  { y: null, m: null, county: "Cluj", cpv2: "45", x: 3 },
];

describe("the rows a count holds beyond one per contract (joint.ts)", () => {
  it("reads only the rows of contracts with several winners, under the selection's own conditions", () => {
    const text = render(jointExtraSql(fake, fake`d.county = ${"Cluj"}`, fake`d.authority_id`));
    expect(text).toContain("from marts.contract_transactions c where c.n_winners > 1");
    expect(text).toContain("select d.authority_id k, (count(*) - count(distinct d.contract_id))::bigint x");
    expect(text).toMatch(/d where d\.county = \$1 group by 1$/);
    // The conditions read the source's value in both readings of an answer.
    expect(text).toContain("c.closing_value as closing_value_src");
  });
  it("writes each grouping as the live statement of the answer writes it", () => {
    expect(render(extraKeySql(fake, { by: "year" }))).toBe("substr(d.finalization_date, 1, 4)");
    expect(render(extraKeySql(fake, { by: "month" }))).toBe("substr(d.finalization_date, 1, 7)");
    expect(render(extraKeySql(fake, { by: "county" }))).toBe("nullif(d.county, '')");
    expect(render(extraKeySql(fake, { by: "year", part: "channel" }))).toBe("substr(d.finalization_date, 1, 4) || '|' || coalesce(d.src, '')");
    expect(render(extraKeySql(fake, { by: "month", part: "domain" }))).toBe("substr(d.finalization_date, 1, 7) || '|' || coalesce(substr(d.cpv_code, 1, 2), '')");
  });
});

describe("the calendar of those rows, kept per build", () => {
  it("answers a selection of a channel, a period, a buyer county and a kind of purchase, and no other", () => {
    expect(calendarSelection(everything)).not.toBeNull();
    for (const other of [{ supplierId: "7" }, { cpvPrefixes: ["336"] }, { kind: "spital" }, { singleBidder: true }, { population: { operator: "and", groups: [] } }, { aKeyOfALaterStage: 1 }])
      expect(calendarSelection({ ...everything, ...other })).toBeNull();
  });
  it("adds the rows up by the answer's grouping", () => {
    const all = calendarSelection(everything)!;
    expect(calendarExtras(calendar, all, { by: "total" }).total).toBe(11);
    const years = calendarExtras(calendar, all, { by: "year" });
    expect([years.of("2024"), years.of("2025"), years.of("2023"), years.of(null)]).toEqual([3, 5, 0, 3]);
    expect(calendarExtras(calendar, all, { by: "month" }).of("2025-02")).toBe(4);
    const counties = calendarExtras(calendar, all, { by: "county" });
    expect([counties.of("Cluj"), counties.of("Iasi"), counties.of(null)]).toEqual([6, 4, 1]);
    // A bar's part, as the live key writes it: the channel (always the contracts'), or the division.
    expect(calendarExtras(calendar, all, { by: "year", part: "channel" }).of("2024|contracts")).toBe(3);
    const domains = calendarExtras(calendar, all, { by: "year", part: "domain" });
    expect([domains.of("2024|45"), domains.of("2024|33"), domains.of("2025|")]).toEqual([2, 1, 1]);
  });
  it("keeps the rows of the selection only", () => {
    const of = (ctx: Partial<CalendarCtx>) => calendarExtras(calendar, calendarSelection({ ...everything, ...ctx })!, { by: "total" }).total;
    expect(of({ county: "Cluj" })).toBe(6);
    expect(of({ yearFrom: 2025, yearTo: 2025 })).toBe(5);
    // From and to a month, as the record conditions: a row without a date is in no period.
    expect(of({ yearFrom: 2024, monthFrom: 4, yearTo: 2025, monthTo: 2 })).toBe(5);
    expect(of({ purchaseKind: "lucrari" })).toBe(9);
    expect(of({ purchaseKind: "produse" })).toBe(1);
    expect(of({ seriesMonths: [1, 3] })).toBe(6);
  });
});

describe("one row per contract in a list", () => {
  it("keeps a contract's first selected winner, reading the list's conditions on its other rows", () => {
    const text = render(onePerContract(fake, fake`marts.rows`, fake`d.county = ${"Cluj"}`));
    expect(text).toBe("(d.n_winners is null or d.n_winners = 1 or (d.ref_id, d.supplier_id) in "
      + "(select d.ref_id, min(d.supplier_id) sid from marts.rows d where d.n_winners > 1 and d.county = $1 group by d.ref_id))");
    // Named once by a statement that looks them up in several places.
    expect(render(onePerContractOf(fake, "first_found"))).toBe('(d.n_winners is null or d.n_winners = 1 or (d.ref_id, d.supplier_id) in (select ref_id, sid from "first_found"))');
  });
  it("names the other winners of a contract, from the allocations the row comes from", () => {
    expect(render(otherWinnersSql(fake))).toContain("from marts.contract_transactions o where o.contract_id = d.ref_id and o.supplier_id <> d.supplier_id");
    expect(render(otherWinnersSql(fake, "contract_transactions_held"))).toContain("from marts.contract_transactions_held o");
    expect(otherWinners([{ id: "7", name: "ALFA SRL" }, { id: 8, name: "BETA SA" }, { name: " " }, null])).toEqual([{ id: "7", name: "ALFA SRL" }, { id: null, name: "BETA SA" }]);
    expect(otherWinners(null)).toEqual([]);
  });
});
