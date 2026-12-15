import { afterAll, expect, it } from "vitest";
import { createDb, type DbSql } from "@seap/db";
import { getEntityExportData } from "./entity-data";
import { readExportOptions } from "./options";

// The entity export's reading (owner, 6 December 2026). Runs only against a dedicated, migrated seap_test_* database;
// the fixture lives in one transaction that is rolled back.
const url = process.env["TEST_DATABASE_URL"];
if (url && !/^seap_test_[a-z0-9_]+$/i.test(new URL(url).pathname.slice(1))) throw new Error("Export fixtures require a dedicated seap_test_* database");
const connection = url ? createDb(url) : null;
afterAll(async () => { await connection?.sql.end({ timeout: 5 }); });
const options = (query: string) => { const p = new URLSearchParams(query); return readExportOptions((k) => p.get(k), new Date("2026-12-06T10:00:00Z")); };

it.skipIf(!connection)("reads the page's populations, orders by the amount as a number, and keeps to the period", async () => {
  const rollback = new Error("rollback fixture");
  await expect(connection!.sql.begin(async (tx) => {
    // The reader takes the pool's type; inside the fixture it reads through the transaction.
    const q = tx as unknown as DbSql;
    const authority = "993290001", a = "993290002", b = "993290003", c = "993290004";
    await q`insert into core.entities(id,name_display,name_normalized,cui_canonical,cui_valid,county,country_code) values
      (${authority},'PRIMARIA DE PROBA','primaria de proba','1234567',true,'GJ','RO'),
      (${a},'FIRMA A','firma a',null,false,null,'RO'),(${b},'FIRMA B','firma b',null,false,null,'RO'),(${c},'FIRMA C','firma c',null,false,null,'RO')`;
    // [id, firm, value, day]: read as text, 98000 sorts above 980000 and 9800 above both.
    const purchases: [number, string, string, string][] = [
      [9931, a, "9800", "2026-03-01"], [9932, b, "98000", "2026-02-01"], [9933, c, "980000", "2025-06-01"],
      [9934, a, "500", "2021-05-05"],          // outside a period of 2025–2026
      [9935, b, "2500000", "2026-04-01"],      // above the 2 million lei limit: in no total
      [9936, b, "0", "2026-04-02"],            // no positive value: in no total
    ];
    for (const [id, firm, value, day] of purchases)
      await q`insert into marts.da_transactions(sicap_da_id,da_code,authority_id,authority_name,supplier_id,supplier_name,cpv_name,closing_value,finalization_date,da_flags,value_suspect,package)
        values (${id},${"DA" + id},${authority},'PRIMARIA DE PROBA',${firm},${firm === a ? "FIRMA A" : firm === b ? "FIRMA B" : "FIRMA C"},'Papetărie',${value},${day},'{}',false,false)`;
    // A contract of 3 million lei with two winners: each firm's row carries its half.
    for (const firm of [a, b])
      await q`insert into marts.contract_transactions(contract_id,supplier_id,authority_id,authority_name,supplier_name,cpv_name,procedure_type,closing_value,contract_value_full,n_winners,finalization_date)
        values (99391,${firm},${authority},'PRIMARIA DE PROBA',${firm === a ? "FIRMA A" : "FIRMA B"},'Lucrări de construcţii','Licitatie deschisa','1500000','3000000',2,'2026-06-22')`;
    await q`insert into marts.contracts_outside_totals(contract_id,supplier_id,authority_id,authority_name,supplier_name,title,value_ron,n_winners,contract_date,kind)
      values (99392,${a},${authority},'PRIMARIA DE PROBA','FIRMA A','Acord Cadru','760983',1,'2026-09-02','contract_framework'),
        (99393,${b},${authority},'PRIMARIA DE PROBA','FIRMA B','Acord-cadru carburanți','90000',2,'2024-01-10','framework'),
        (99393,${c},${authority},'PRIMARIA DE PROBA','FIRMA C','Acord-cadru carburanți','90000',2,'2024-01-10','framework')`;

    const all = (await getEntityExportData(authority, "authority", options("cu=parteneri,inregistrari,afara"), q))!;
    expect(all).toMatchObject({ name: "PRIMARIA DE PROBA", cui: "1234567", county: "GJ", role: "authority" });
    // An institution's total is unchanged; its contract with two winners is one record, at its whole value.
    expect(all.summary).toEqual({ nDa: 4, nCt: 1, nContracts: 1, value: 4088300, valueDa: 1088300, valueCt: 3000000, partners: 3, alone: 1088300, joint: 3000000, nJoint: 1 });
    // Between its firms the contract stays divided equally, and the rows that hold a share say so.
    expect(all.partners.map((p) => [p.name, p.value, p.n, p.estimated])).toEqual([["FIRMA B", 1598000, 2, true], ["FIRMA A", 1510300, 3, true], ["FIRMA C", 980000, 1, false]]);
    expect(all.partners.reduce((s, p) => s + p.share, 0)).toBeCloseTo(1, 6);
    expect(all.records.map((r) => r.value)).toEqual([3000000, 980000, 98000, 9800, 500]);
    expect(all.records[0]).toMatchObject({ src: "contract", partner: "FIRMA A", others: ["FIRMA B"], nWinners: 2, procedure: "Licitatie deschisa", date: "2026-06-22" });
    expect(all.outside).toMatchObject({ total: 2, rows: [{ title: "Acord Cadru", kind: "contract_framework", value: 760983, nPartners: 1 }, { kind: "framework", value: 90000, nPartners: 2 }] });

    const period = (await getEntityExportData(authority, "authority", options("cu=parteneri,inregistrari,afara&din=2025&pana=2026&ordine=data&randuri=10"), q))!;
    expect(period.summary).toMatchObject({ nDa: 3, nCt: 1, value: 4087800, partners: 3 });
    expect(period.records.map((r) => r.date)).toEqual(["2026-06-22", "2026-03-01", "2026-02-01", "2025-06-01"]);
    expect(period.outside).toMatchObject({ total: 1, rows: [{ title: "Acord Cadru" }] });

    // The firm's side of the same records: what it won alone and, whole, the contract won with another winner.
    const firm = (await getEntityExportData(a, "supplier", options("cu=parteneri,inregistrari"), q))!;
    expect(firm.summary).toMatchObject({ nDa: 2, nCt: 1, value: 3010300, alone: 10300, joint: 3000000, nJoint: 1 });
    expect(firm.partners.map((p) => [p.name, p.value, p.joint, p.share, p.estimated])).toEqual([["PRIMARIA DE PROBA", 3010300, 3000000, 0, false]]);
    expect(firm.records[0]).toMatchObject({ src: "contract", value: 3000000, partner: "PRIMARIA DE PROBA", others: ["FIRMA B"], nWinners: 2 });
    expect(firm.cui).toBeNull();
    // An entity that does not exist.
    expect(await getEntityExportData("999999999999", "supplier", options(""), q)).toBeNull();
    throw rollback;
  })).rejects.toBe(rollback);
});
