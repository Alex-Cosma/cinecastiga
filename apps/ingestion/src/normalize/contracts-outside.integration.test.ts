import { afterAll, expect, it } from "vitest";
import { buildContractsOutsideTotals, buildNoticeFrameworks, createDb } from "@seap/db";

// „În afara totalurilor” (owner, 6 December 2026; migration 0122). Runs only against a dedicated, migrated seap_test_*
// database; the fixture lives in one transaction that is rolled back.
const url = process.env["TEST_DATABASE_URL"];
if (url && !/^seap_test_[a-z0-9_]+$/i.test(new URL(url).pathname.slice(1))) throw new Error("Outside-totals fixtures require a dedicated seap_test_* database");
const connection = url ? createDb(url) : null;
afterAll(async () => { await connection?.sql.end({ timeout: 5 }); });

it.skipIf(!connection)("lists frameworks and publications SEAP names in two ways, whole and per winner, and nothing the totals count", async () => {
  const rollback = new Error("rollback fixture");
  await expect(connection!.sql.begin(async (q) => {
    const authority = "992290001", first = "992290002", second = "992290003", notice = 992292001, cpv = "99909903-9";
    await q`insert into core.entities(id,name_display,name_normalized,cui_valid,country_code) values
      (${authority},'Spitalul de test','spitalul de test',false,'RO'),(${first},'Furnizor unu','furnizor unu',false,'RO'),(${second},'Furnizor doi','furnizor doi',false,'RO')`;
    await q`insert into core.cpv_codes(code,name_ro,revision,division) values (${cpv},'Cod CPV de test','fixture','99')`;
    await q`insert into core.awards(raw_id,ca_notice_id,notice_no,authority_entity_id,cpv_code,ron_contract_value,procedure_type)
      values (9922001,${notice},'CANO1',${authority},${cpv},'1000','Negociere fara publicare prealabila')`;
    // [id, value, title, SEAP's type, date, winners]; the comment says where each belongs.
    const rows: [number, string | null, string, number | null, string, string[]][] = [
      [1, "760983", "Acord Cadru", 1, "2026-09-01T21:00:00Z", [first]],              // type contract, title framework
      [2, "500", "Acord-cadru de furnizare", 2, "2026-03-10T09:00:00Z", [first, second]], // a framework with two firms
      [3, "40", "Acord cadru lot 2", 3, "2026-04-10T09:00:00Z", [first]],             // type call-off, title framework
      [4, "30", "Contract subsecvent nr. 4", 2, "2026-05-10T09:00:00Z", [first]],     // type framework, title call-off
      [5, "20", "Furnizare reactivi", 1, "2026-06-10T09:00:00Z", [first]],            // a contract: counted, not listed here
      [6, "10", "Contract subsecvent nr. 6", 3, "2026-06-11T09:00:00Z", [first]],     // a call-off: counted, not listed here
      [7, null, "Acord-cadru fără valoare", 2, "2026-06-12T09:00:00Z", [first]],      // no value: nothing to show
      [8, "70", "Acord-cadru câștigat de instituție", 2, "2026-06-13T09:00:00Z", [authority]], // its own winner: no supplier
      [9, "80", "Act aditional nr. 1", 1, "2026-06-14T09:00:00Z", [first]],           // an addendum: not listed here
    ];
    for (const [n, value, title, type, date, winners] of rows) {
      const id = String(992291000 + n);
      await q`insert into core.contracts(id,raw_id,ca_notice_contract_id,ca_notice_id,contract_no,contract_date,contract_value,currency,title,source_contract_type,contract_type_raw_id)
        values (${id},${n},${id},${notice},${"C" + n},${date},${value},'RON',${title},${type},${n})`;
      for (const w of winners) await q`insert into core.contract_winners(contract_id,entity_id) values (${id},${w})`;
    }
    await buildNoticeFrameworks(q);
    expect(await buildContractsOutsideTotals(q)).toEqual({ rows: 5, frameworks: 2, review: 3 });
    const listed = await q`select (contract_id - 992291000)::int n, supplier_id::text supplier, kind, value_ron::text value, n_winners, contract_date, nat_id::text nat,
        authority_name, supplier_name, title, cpv_name, procedure_type, notice_no
      from marts.contracts_outside_totals where authority_id = ${authority} order by contract_id, supplier_id`;
    expect(listed.map((r) => [r.n, r.supplier, r.kind, r.value, r.n_winners])).toEqual([
      [1, first, "contract_framework", "760983", 1],
      // The ceiling whole on each firm's row, never a share.
      [2, first, "framework", "500", 2],
      [2, second, "framework", "500", 2],
      [3, first, "calloff_framework", "40", 1],
      [4, first, "framework_calloff", "30", 1],
    ]);
    // The day in Romania (21:00 UTC on 1 September is 2 September there), and what a row needs to be read.
    expect(listed[0]).toMatchObject({ contract_date: "2026-09-02", nat: "992291001", authority_name: "Spitalul de test", supplier_name: "Furnizor unu",
      title: "Acord Cadru", cpv_name: "Cod CPV de test", procedure_type: "Negociere fara publicare prealabila", notice_no: "CANO1" });
    // Written again whole.
    expect((await buildContractsOutsideTotals(q)).rows).toBe(5);
    throw rollback;
  })).rejects.toBe(rollback);
});
