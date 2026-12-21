import { afterEach, describe, expect, it } from "vitest";
import type { DbSql } from "@seap/db";
import { getEntityPartnersPaged } from "./marts";
import { getEntityTransactions, getEntityTxFacet } from "./entity-tx";

const globalDb = globalThis as unknown as { __seapSql?: DbSql };
const previous = globalDb.__seapSql;
afterEach(() => { if (previous) globalDb.__seapSql = previous; else delete globalDb.__seapSql; });

function database() {
  const statements: { query: string; values: unknown[] }[] = [];
  class Fragment {
    constructor(public query: string, public values: unknown[] = []) {}
    then(resolve: (rows: unknown[]) => unknown) {
      if (this.query.includes("core.canonical_entity_id")) return Promise.resolve(resolve([{ id: this.values[0] }]));
      statements.push(this);
      return Promise.resolve(resolve(this.query.includes("count(*)::int c") ? [{ c: 2 }] : []));
    }
  }
  const sql = ((chunks: TemplateStringsArray | string, ...params: unknown[]) => {
    // sql("alias") is an identifier (contractKind uses it), not a statement.
    if (typeof chunks === "string") return new Fragment(`"${chunks}"`);
    const values: unknown[] = [];
    const query = chunks.reduce((result, part, i) => {
      if (i >= params.length) return result + part;
      const value = params[i];
      if (value instanceof Fragment) { values.push(...value.values); return result + part + value.query; }
      values.push(value); return result + part + "?";
    }, "");
    return new Fragment(query, values);
  }) as unknown as DbSql;
  Object.assign(sql, { array: (values: unknown[]) => values });
  globalDb.__seapSql = sql;
  return statements;
}

describe("entity source pagination", () => {
  it.each(["value", "date"] as const)("orders %s ties by channel, numeric record and winner", async (sort) => {
    const statements = database();
    await getEntityTransactions("123", "authority", { page: 3, pageSize: 10, sort, filters: { data: { kind: "dates", years: ["2025"], from: null, to: null } } });
    expect(statements).toHaveLength(2);
    const page = statements[0]!;
    expect(page.query).toContain("src asc, rid::bigint asc, cp_id asc nulls last");
    // By value, a contract stands where its whole value puts it, never one winner's share.
    expect(page.query).toContain(sort === "value" ? "order by record_value desc nulls last" : "order by finalization_date desc nulls last");
    expect(page.query).toContain("coalesce(t.contract_value_full, t.closing_value) record_value");
    expect(page.values.slice(-2)).toEqual([10, 20]);
    for (const { query, values } of statements) {
      expect(query).toContain("where t.authority_id = ? and coalesce(t.contract_value_full, t.closing_value) > 0");
      // The counted contracts only: the held ones and the direct acquisitions no total counts are the list under the
      // table (owner, 21 December 2026).
      expect(query).toContain("from marts.contract_transactions t left join core.contracts cc");
      expect(query).not.toContain("marts.contract_transactions_held");
      expect(query).not.toContain("t.closing_value is null or");
      expect(values).toContainEqual(["2025"]);
    }
  });
  it("reads an institution's table one row per contract, and its value filter on the whole contract", async () => {
    const statements = database();
    await getEntityTransactions("123", "authority", { pageSize: 10, wholeConsortia: true, filters: {
      valoare: { kind: "range", min: 1000000, max: null }, partener: { kind: "pick", values: ["77"] } } });
    expect(statements).toHaveLength(2);
    for (const { query } of statements) {
      // One row per contract, with all its winners beside it; the institution named where its index serves the read.
      expect(query).toContain("row_number() over (partition by x.contract_id order by x.supplier_id) member_no");
      expect(query).toContain("from marts.contract_transactions x where x.authority_id = ?");
      expect(query).toContain("where y.member_no = 1) t");
      // A chosen firm keeps the contracts it is one of the winners of.
      expect(query).toContain("t.winner_ids && ?::bigint[]");
      expect(query).toContain("coalesce(t.contract_value_full, t.closing_value) >= ?::numeric");
      // A direct acquisition keeps its own value and its one supplier.
      expect(query).toContain("t.supplier_id = any(?::bigint[])");
      expect(query).toContain("t.closing_value >= ?::numeric");
    }
    expect(statements[1]!.query).toContain("select count(*)::int c from (");
  });
  it("reads a firm's table from its own rows, the value filter still on the whole contract", async () => {
    const statements = database();
    await getEntityTransactions("123", "supplier", { pageSize: 10, wholeConsortia: true, filters: { valoare: { kind: "range", min: null, max: 5000 } } });
    for (const { query } of statements) {
      expect(query).not.toContain("member_no");
      expect(query).toContain("where t.supplier_id = ? and coalesce(t.contract_value_full, t.closing_value) > 0");
      expect(query).toContain("coalesce(t.contract_value_full, t.closing_value) <= ?::numeric");
    }
  });
  it("has no channel for what the totals leave out: the old type „excluse” reads nothing", async () => {
    // Since 21 December 2026 the direct acquisitions without a value or above the bound are the list under the table.
    const statements = database();
    expect(await getEntityTransactions("123", "supplier", { filters: { tip: { kind: "options", values: ["excluse"] } } })).toEqual({ rows: [], total: 0 });
    expect(statements).toHaveLength(0);
    await getEntityTransactions("123", "supplier", { filters: {} });
    for (const { query } of statements) expect(query).toContain("t.closing_value > 0 and t.closing_value <= ?");
  });
  it("filters signals on each channel by what its Semnale column shows", async () => {
    const statements = database();
    await getEntityTransactions("123", "authority", { filters: { semnale: { kind: "options", values: ["da_round", "un_ofertant"] } } });
    const query = statements[0]!.query;
    expect(query).toContain("t.da_flags && ?::text[]");
    expect(query).toContain("t.is_single_bidder is true");
  });
  it("counts a funnel's options without the rows' names and names only the ones shown", async () => {
    const statements = database();
    await getEntityTxFacet("123", "authority", "partener", { data: { kind: "dates", years: ["2021"], from: null, to: null } });
    // the counting query never reads a name; an empty answer needs no names
    expect(statements[0]!.query).toContain("group by v");
    expect(statements[0]!.query).not.toContain("supplier_name");
    expect(statements[0]!.values).toContainEqual(["2021"]);
    // An institution's funnel counts contracts and offers every winner of each.
    expect(statements[0]!.query).toContain("(unnest(t.winner_ids))::text v");
    expect(statements[0]!.query).toContain("where y.member_no = 1) t");
  });
  it("searches an institution's supplier funnel among all the winners, and offers only the ones that match", async () => {
    const statements = database();
    await getEntityTxFacet("123", "authority", "partener", {}, { term: "erbasu" });
    expect(statements[0]!.query).toContain("v::bigint in (select id from core.entities where name_normalized like ?)");
    expect(statements[0]!.query).not.toContain("t.supplier_id in (select id");
    const firm = database();
    await getEntityTxFacet("123", "supplier", "partener", {}, { term: "primaria" });
    expect(firm[0]!.query).toContain("t.authority_id in (select id from core.entities where name_normalized like ?)");
  });
  it("spreads the value funnel over whole contract values", async () => {
    const statements = database();
    await getEntityTxFacet("123", "supplier", "valoare", {});
    expect(statements[0]!.query).toContain("(coalesce(t.contract_value_full, t.closing_value))::float8 v");
    expect(statements[0]!.query).toContain("(t.closing_value)::float8 v");
  });
  it("keeps a firm's records won with other winners: contracts with several winners, no direct acquisition", async () => {
    const statements = database();
    await getEntityTransactions("123", "supplier", { pageSize: 10, filters: { castigatori: { kind: "options", values: ["altii"] } } });
    expect(statements).toHaveLength(2);
    for (const { query, values } of statements) {
      // A direct acquisition has one supplier: its channels are left out whole.
      expect(query).not.toContain("marts.da_transactions");
      expect(query).toContain("where t.supplier_id = ? and coalesce(t.contract_value_full, t.closing_value) > 0 and case when t.n_winners > 1 then ?::text else ?::text end = any(?::text[])");
      expect(values).toEqual(expect.arrayContaining(["altii", "singura", ["altii"]]));
    }
  });
  it("keeps a firm's records won alone: its direct acquisitions and its contracts with one winner", async () => {
    const statements = database();
    await getEntityTransactions("123", "supplier", { pageSize: 10, filters: { castigatori: { kind: "options", values: ["singura"] } } });
    for (const { query, values } of statements) {
      // The direct acquisitions in the total, unconditioned; the excluded ones stay for the type funnel to choose.
      expect(query).toContain("from marts.da_transactions t where t.supplier_id = ? and t.closing_value > 0 and t.closing_value <= ? union all");
      expect(query).not.toContain("t.closing_value is null or");
      expect(query).toContain("case when t.n_winners > 1 then ?::text else ?::text end = any(?::text[])");
      expect(values).toContainEqual(["singura"]);
    }
  });
  it("counts the two ways a firm won under the other filters, a direct acquisition always alone", async () => {
    const statements = database();
    await getEntityTxFacet("123", "supplier", "castigatori", { castigatori: { kind: "options", values: ["altii"] }, data: { kind: "dates", years: ["2024"], from: null, to: null } });
    const { query, values } = statements[0]!;
    // Its own choice does not narrow its count; the year does.
    expect(query).not.toContain("end = any(?::text[])");
    expect(query).toContain("and left(t.finalization_date, 4) = any(?::text[]) union all");
    expect(query).toContain("select ?::text v, null::text l, 1::float8 w from marts.da_transactions t");
    expect(query).toContain("select (case when t.n_winners > 1 then ?::text else ?::text end)::text v");
    expect(query).toContain("group by v");
    expect(values).toContainEqual(["2024"]);
    // An institution's table has no such column.
    database();
    await expect(getEntityTxFacet("123", "authority", "castigatori", {})).rejects.toThrow("unknown filter column");
  });
  it("counts the unidentified partner group even on a page past the end", async () => {
    const statements = database();
    const result = await getEntityPartnersPaged("123", "authority", 9, 10);
    expect(result).toEqual({ rows: [], total: 2 });
    expect(statements[0]?.query).toContain("order by t desc nulls last, pid asc nulls last");
    expect(statements[0]?.values.slice(-2)).toEqual([10, 80]);
    expect(statements[1]?.query).toContain("select count(*)::int c from (select pid from (");
    expect(statements[1]?.query).toContain("group by pid) partners");
    expect(statements[1]?.query).not.toContain("count(distinct pid)");
  });
});

describe("contracts with several winners in the entity table", () => {
  function jointDatabase(ownId: string) {
    const statements: string[] = [];
    const page = [
      { src: "contract", rid: "607956", cp_id: "2065404", cp_name: "Concelex Engineering S.R.L", closing_value: "127303264.05", contract_value_full: "381909792.16", record_value: "381909792.16", n_winners: 3, da_flags: [], financial_kind: "framework" },
      { src: "da", rid: "55", cp_id: "9", cp_name: "FIRMA", closing_value: "100", contract_value_full: null, record_value: "100", n_winners: null, da_flags: [] },
    ];
    const members = [
      { cid: "607956", sid: "2065404", supplier_name: "Concelex Engineering S.R.L" },
      { cid: "607956", sid: "2124463", supplier_name: "CONSTRUCTII ERBASU S.A." },
      { cid: "607956", sid: "2126729", supplier_name: "CONCELEX" },
    ];
    class Fragment {
      constructor(public query: string) {}
      then(resolve: (rows: unknown[]) => unknown) {
        if (this.query.includes("core.canonical_entity_id")) return Promise.resolve(resolve([{ id: ownId }]));
        statements.push(this.query);
        if (this.query.includes("count(*)::int c")) return Promise.resolve(resolve([{ c: 2 }]));
        if (this.query.includes("supplier_id::text sid")) return Promise.resolve(resolve(members));
        if (this.query.includes("directAcquisitionName")) return Promise.resolve(resolve([{ id: "55", title: "Hârtie copiator A4" }]));
        return Promise.resolve(resolve(this.query.includes("limit") ? page : []));
      }
    }
    const sql = ((chunks: TemplateStringsArray | string, ...params: unknown[]) => typeof chunks === "string" ? new Fragment(`"${chunks}"`) :
      new Fragment(chunks.reduce((q, part, i) => q + part + (i < params.length ? (params[i] instanceof Fragment ? (params[i] as Fragment).query : "?") : ""), ""))) as unknown as DbSql;
    Object.assign(sql, { array: (values: unknown[]) => values });
    globalDb.__seapSql = sql;
    return statements;
  }

  it("makes an institution's contract one row: its first winner, the others beside it, the whole value kept exact", async () => {
    const statements = jointDatabase("2144364");
    const { rows, total } = await getEntityTransactions("2144364", "authority", { filters: {}, pageSize: 10, wholeConsortia: true });
    // The page, its count, the contracts' winners and the direct acquisitions' titles (UX audit Z5-06).
    expect(statements).toHaveLength(4);
    expect(statements[2]).toContain("where contract_id = any(");
    expect(statements[3]).toContain("where d.sicap_da_id = any(");
    expect(total).toBe(2);
    expect(rows[0]).toMatchObject({
      partnerId: "2065404", partnerName: "Concelex Engineering S.R.L", nWinners: 3,
      contractValueFull: 381909792.16, contractValueFullExact: "381909792.16",
      coWinners: [{ id: "2124463", name: "CONSTRUCTII ERBASU S.A." }, { id: "2126729", name: "CONCELEX" }],
    });
    expect(rows[0]?.financialKind).toBe("framework");
    expect(statements[0]).toContain("\"cc\".source_contract_type");
    expect(rows[1]).toMatchObject({ src: "da", partnerId: "9", nWinners: null, contractValueFull: null, coWinners: [], financialKind: null, title: "Hârtie copiator A4" });
    expect(rows[0]?.title).toBeNull();
  });

  it("names first the firm the supplier filter asked for, whichever winner it is", async () => {
    jointDatabase("2144364");
    const { rows } = await getEntityTransactions("2144364", "authority", { filters: { partener: { kind: "pick", values: ["2126729"] } }, pageSize: 10, wholeConsortia: true });
    expect(rows[0]).toMatchObject({ partnerId: "2126729", partnerName: "CONCELEX", coWinners: [{ id: "2065404", name: "Concelex Engineering S.R.L" }, { id: "2124463", name: "CONSTRUCTII ERBASU S.A." }] });
  });

  it("names on a firm's row every winner but the firm, all of them, and keeps the firm's share for the files", async () => {
    jointDatabase("2065404");
    const { rows } = await getEntityTransactions("2065404", "supplier", { filters: {}, pageSize: 10, wholeConsortia: true });
    expect(rows[0]).toMatchObject({
      partnerId: "2065404", closingValue: 127303264.05, contractValueFull: 381909792.16,
      coWinners: [{ id: "2124463", name: "CONSTRUCTII ERBASU S.A." }, { id: "2126729", name: "CONCELEX" }],
    });
  });
});
