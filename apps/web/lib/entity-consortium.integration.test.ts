import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type DbSql } from "@seap/db";
import { getEntityPartnersPaged, getEntitySubjects, getEntityTxCounts, getEntityYears } from "./marts";
import { getEntityTransactions, getEntityTxFacet } from "./entity-tx";
import type { FilterState } from "./table-filters/types";

// Entity page, beginner pass (22 Oct 2026): consortium shares are labelled and
// "Pe scurt" groups exactly the KPI selection by CPV division. Shaped on the
// Buzău contract 108758: 381.909.792,16 lei split between 3 winners.
const url = process.env.TEST_DATABASE_URL;
if (url && !/^seap_test_[a-z0-9_]+$/i.test(new URL(url).pathname.slice(1))) throw new Error("Entity consortium fixtures require a dedicated seap_test_* database");

const authority = "992260001", winnerA = "992260002", winnerB = "992260003", winnerC = "992260004", solo = "992260005";
const consortium = "992261001", single = "992261002";

describe.skipIf(!url)("entity page consortium labels and summary (isolated PostgreSQL)", () => {
  let sql: DbSql;
  const globals = globalThis as unknown as { __seapSql?: DbSql };
  beforeAll(async () => {
    sql = createDb(url).sql;
    const [existing] = await sql`select count(*)::int n from marts.contract_transactions`;
    if (Number(existing?.n) !== 0) throw new Error("Expected an empty migrated test database");
    globals.__seapSql = sql;
    await sql`insert into core.cpv_codes(code,name_ro,revision,division) values
      ('45000000-7','Lucrări de construcţii','Rev.2','45'),('90000000-7','Servicii de evacuare a apelor reziduale','Rev.2','90')
      on conflict do nothing`;
    const ct = (supplier: string, name: string, value: string) => sql`insert into marts.contract_transactions
      (contract_id,supplier_id,contract_no,authority_id,authority_name,supplier_name,cpv_code,cpv_name,closing_value,contract_value_full,n_winners,finalization_date)
      values (${consortium},${supplier},'108758',${authority},'MUNICIPIUL TEST',${name},'45453000-7','Lucrări de reparații',${value},'381909792.16',3,'2025-07-16')`;
    await ct(winnerA, "CONCELEX", "127303264.06");
    await ct(winnerB, "Concelex Engineering S.R.L", "127303264.05");
    await ct(winnerC, "CONSTRUCTII ERBASU S.A.", "127303264.05");
    await sql`insert into marts.contract_transactions
      (contract_id,supplier_id,contract_no,authority_id,authority_name,supplier_name,cpv_code,closing_value,contract_value_full,n_winners,finalization_date)
      values (${single},${solo},'200',${authority},'MUNICIPIUL TEST','RER SUD','90511000-2','300000000','300000000',1,'2023-02-06')`;
    await sql`insert into marts.da_transactions(sicap_da_id,authority_id,supplier_id,authority_name,supplier_name,cpv_code,closing_value,finalization_date) values
      (992262001,${authority},${solo},'MUNICIPIUL TEST','RER SUD','90511000-2',1000.5,'2024-03-01'),
      (992262002,${authority},${winnerA},'MUNICIPIUL TEST','CONCELEX',null,500,'2024-03-02'),
      (992262003,${authority},${solo},'MUNICIPIUL TEST','RER SUD','90511000-2',2500000,'2024-03-03')`;
  });
  afterAll(async () => {
    if (!sql) return;
    delete globals.__seapSql;
    await sql`delete from marts.contract_transactions where contract_id in (${consortium},${single})`;
    await sql`delete from marts.da_transactions where sicap_da_id between 992262001 and 992262003`;
    await sql`delete from core.cpv_codes where code in ('45000000-7','90000000-7')`;
    await sql.end();
  });

  it("returns a contract with several winners with its whole value and the other winners", async () => {
    // Without the table's grouping (the CSV): one row per winner, each with the whole contract beside its share.
    const { rows } = await getEntityTransactions(authority, "authority", { filters: { tip: { kind: "options", values: ["contracte"] } }, pageSize: 10 });
    const share = rows.filter((r) => r.sicapDaId === consortium);
    expect(share).toHaveLength(3);
    expect(share.find((r) => r.partnerId === winnerC)).toMatchObject({ closingValue: 127303264.05, contractValueFull: 381909792.16, nWinners: 3 });
    // By value, the contract of 381,9 million stands before the single winner's 300 million, on every row of it.
    expect(rows.map((r) => r.sicapDaId)).toEqual([consortium, consortium, consortium, single]);
    expect(rows.find((r) => r.sicapDaId === single)).toMatchObject({ nWinners: 1, coWinners: [] });
    const supplierView = await getEntityTransactions(winnerA, "supplier", { filters: {}, pageSize: 10 });
    expect(supplierView.rows.find((r) => r.src === "contract")).toMatchObject({
      nWinners: 3, contractValueFull: 381909792.16, contractValueFullExact: "381909792.16",
      coWinners: [{ id: winnerB, name: "Concelex Engineering S.R.L" }, { id: winnerC, name: "CONSTRUCTII ERBASU S.A." }],
    });
    expect(supplierView.rows.find((r) => r.src === "da")).toMatchObject({ nWinners: null, contractValueFull: null, coWinners: [] });
  });

  it("lists an institution's contract once, at its whole value, whichever winner a filter names", async () => {
    const table = (filters: FilterState, more: { sort?: "value" | "date"; dir?: "asc" | "desc"; page?: number; pageSize?: number } = {}) =>
      getEntityTransactions(authority, "authority", { filters, pageSize: 10, wholeConsortia: true, ...more });
    const contracts: FilterState = { tip: { kind: "options", values: ["contracte"] } };
    const all = await table(contracts);
    expect(all.total).toBe(2);
    expect(all.rows.map((r) => [r.sicapDaId, r.contractValueFull])).toEqual([[consortium, 381909792.16], [single, 300000000]]);
    expect(all.rows[0]).toMatchObject({ partnerId: winnerA, coWinners: [{ id: winnerB, name: "Concelex Engineering S.R.L" }, { id: winnerC, name: "CONSTRUCTII ERBASU S.A." }] });
    // A page never repeats or drops the contract.
    const paged = [await table(contracts, { pageSize: 1, page: 1 }), await table(contracts, { pageSize: 1, page: 2 }), await table(contracts, { pageSize: 1, page: 3 })];
    expect(paged.map((p) => p.rows.map((r) => r.sicapDaId))).toEqual([[consortium], [single], []]);
    expect((await table(contracts, { dir: "asc" })).rows.map((r) => r.sicapDaId)).toEqual([single, consortium]);
    // The value filter reads the whole contract: no winner's share of 127 million passes for the contract.
    expect((await table({ valoare: { kind: "range", min: 350000000, max: null } })).rows.map((r) => r.sicapDaId)).toEqual([consortium]);
    expect((await table({ valoare: { kind: "range", min: 100000000, max: 200000000 } })).total).toBe(0);
    // The third winner alone still brings the whole row, named first.
    const third = await table({ partener: { kind: "pick", values: [winnerC] } });
    expect(third.total).toBe(1);
    expect(third.rows[0]).toMatchObject({ sicapDaId: consortium, partnerId: winnerC, contractValueFull: 381909792.16, coWinners: [{ id: winnerA, name: "CONCELEX" }, { id: winnerB, name: "Concelex Engineering S.R.L" }] });
    // The funnels count contracts: every winner of the contract is offered once, the months hold it once.
    const partners = await getEntityTxFacet(authority, "authority", "partener", contracts);
    expect(partners.kind === "pick" && Object.fromEntries(partners.options.map((o) => [o.value, o.n]))).toEqual({ [winnerA]: 1, [winnerB]: 1, [winnerC]: 1, [solo]: 1 });
    const months = await getEntityTxFacet(authority, "authority", "data", contracts);
    expect(months.kind === "dates" && months.months).toEqual([{ month: "2023-02", n: 1 }, { month: "2025-07", n: 1 }]);
    const values = await getEntityTxFacet(authority, "authority", "valoare", contracts);
    expect(values.kind === "range" && [values.min, values.max, values.bins.reduce((n, b) => n + b.n, 0)]).toEqual([300000000, 381909792.16, 2]);
    // A firm's own funnel spreads whole contract values too.
    const own = await getEntityTxFacet(winnerB, "supplier", "valoare", {});
    expect(own.kind === "range" && [own.min, own.max]).toEqual([381909792.16, 381909792.16]);
  });

  it("breaks an institution's total down by firm at the shares, and gives a firm its own numbers per institution", async () => {
    // A breakdown: the parts add up to the institution's total, and a row with equal shares in it is known.
    const { rows } = await getEntityPartnersPaged(authority, "authority", 1, 10);
    expect(Object.fromEntries(rows.map((r) => [r.partnerId, r.nConsortium]))).toEqual({ [solo]: 0, [winnerA]: 1, [winnerB]: 1, [winnerC]: 1 });
    expect(rows.map((r) => [r.partnerId, r.totalRon])).toEqual([[solo, 300001000.5], [winnerA, 127303764.06], [winnerB, 127303264.05], [winnerC, 127303264.05]]);
    expect(rows.reduce((cents, r) => cents + Math.round(r.totalRon * 100), 0)).toBe(68191129266);
    expect(rows.every((r) => r.jointRon === undefined && r.ofTop === undefined)).toBe(true);
    // A firm's own: the direct acquisition it won alone plus the whole contract won with two others.
    const buyers = await getEntityPartnersPaged(winnerA, "supplier", 1, 10);
    expect(buyers.rows).toEqual([expect.objectContaining({ partnerId: authority, n: 2, nConsortium: 1, totalRon: 381910292.16, jointRon: 381909792.16, ofTop: 1 })]);
  });

  it("counts a contract once for the institution and reads a firm's two facts from its rows", async () => {
    const [buyer, firm, alone] = await Promise.all([getEntityTxCounts(authority, "authority"), getEntityTxCounts(winnerA, "supplier"), getEntityTxCounts(solo, "supplier")]);
    // Four winner rows, two contracts; the institution's total is the shares added up.
    expect(buyer).toMatchObject({ nDa: 2, nCt: 4, nContracts: 2, nJoint: 3, valueExact: "681911292.66", jointPart: "381909792.16", nHeld: 0 });
    // The firm: 500 lei alone, and the contract's whole 381,9 million with other winners.
    expect(firm).toMatchObject({ nDa: 1, nCt: 1, nJoint: 1, valueExact: "127303764.06", jointPart: "127303264.06", jointFull: "381909792.16", ownExact: "381910292.16" });
    // A firm that always won alone: its own total is its sum.
    expect(alone).toMatchObject({ nJoint: 0, jointPart: "0", jointFull: "0", valueExact: "300001000.5", ownExact: "300001000.5" });
    const years = await getEntityYears(winnerA, "supplier");
    expect(years.years).toEqual([
      { year: 2024, nDa: 1, valueDa: "500.00", nCt: 0, valueCt: "0", nContracts: 0, nJoint: 0, jointPart: "0", jointFull: "0" },
      { year: 2025, nDa: 0, valueDa: "0", nCt: 1, valueCt: "127303264.06", nContracts: 1, nJoint: 1, jointPart: "127303264.06", jointFull: "381909792.16" },
    ]);
    expect((await getEntityYears(authority, "authority")).years.find((y) => y.year === 2025)).toMatchObject({ nCt: 3, nContracts: 1, nJoint: 3 });
  });

  it("filters a firm's table by how it won, each choice the ledger row's records and value", async () => {
    const won = (how: string): FilterState => ({ castigatori: { kind: "options", values: [how] } });
    const [firm, alone] = await Promise.all([getEntityTxCounts(winnerA, "supplier"), getEntityTxCounts(solo, "supplier")]);
    // With other winners: the firm's row of the contract, at the contract's whole value.
    const joint = await getEntityTransactions(winnerA, "supplier", { filters: won("altii"), pageSize: 10 });
    expect(joint.total).toBe(firm.nJoint);
    expect(joint.rows.map((r) => [r.src, r.nWinners, r.contractValueFullExact])).toEqual([["contract", 3, firm.jointFull]]);
    // Alone: its direct acquisition; the two choices are all its records.
    const single = await getEntityTransactions(winnerA, "supplier", { filters: won("singura"), pageSize: 10 });
    expect(single.total).toBe(firm.nDa + firm.nCt - firm.nJoint);
    expect(single.rows.map((r) => [r.src, r.closingValueExact])).toEqual([["da", "500"]]);
    expect(await getEntityTxFacet(winnerA, "supplier", "castigatori", {})).toEqual({ kind: "options", more: false, options: [
      { value: "altii", label: "cu alți câștigători", n: 1 }, { value: "singura", label: "singură", n: 1 }] });
    // Under the type filter a direct acquisition is never with others; the type's funnel follows the choice.
    expect(await getEntityTxFacet(winnerA, "supplier", "castigatori", { tip: { kind: "options", values: ["directe"] } }))
      .toMatchObject({ options: [{ value: "singura", n: 1 }] });
    expect(await getEntityTxFacet(winnerA, "supplier", "tip", won("altii"))).toMatchObject({ options: [{ value: "contracte", n: 1 }] });
    // A firm that always won alone: one option, so nothing to choose; „cu alți câștigători” keeps no record.
    expect(await getEntityTxFacet(solo, "supplier", "castigatori", {})).toMatchObject({ options: [{ value: "singura", n: alone.nDa + alone.nCt }] });
    expect((await getEntityTransactions(solo, "supplier", { filters: won("altii"), pageSize: 10 })).total).toBe(0);
    // The excluded direct acquisition is still read only when the type funnel chooses it.
    expect((await getEntityTransactions(solo, "supplier", { filters: won("singura"), pageSize: 10 })).total).toBe(2);
    expect((await getEntityTransactions(solo, "supplier", { filters: { ...won("singura"), tip: { kind: "options", values: ["excluse"] } }, pageSize: 10 })).total).toBe(1);
  });

  it("groups exactly the KPI selection by CPV division, with distinct consortium contracts", async () => {
    const [subjects, counts] = await Promise.all([getEntitySubjects(authority, "authority", 3, sql), getEntityTxCounts(authority, "authority")]);
    expect(subjects).toEqual({
      nConsortium: 1,
      divisions: [
        { code: "45", name: "Lucrări de construcţii", valueExact: "381909792.16", n: 3 },
        { code: "90", name: "Servicii de evacuare a apelor reziduale", valueExact: "300001000.5", n: 2 },
        { code: null, name: null, valueExact: "500", n: 1 },
      ],
    });
    // The 2.5 million lei DA is outside both the KPI and the summary.
    expect(counts.valueExact).toBe("681911292.66");
    const cents = subjects.divisions.reduce((total, d) => total + Math.round(Number(d.valueExact) * 100), 0);
    expect(cents).toBe(Math.round(Number(counts.valueExact) * 100));
    // A firm's domains are parts of its own total: the contract won with other winners at its whole value.
    expect(await getEntitySubjects(winnerB, "supplier", 1, sql)).toEqual({
      nConsortium: 1, divisions: [{ code: "45", name: "Lucrări de construcţii", valueExact: "381909792.16", n: 1 }],
    });
  });
});
