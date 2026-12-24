import { afterAll, expect, it } from "vitest";
import { createDb } from "@seap/db";
import { buildTransactionMarts } from "./transaction-marts.js";

// „Pachet fără detalii” (owner, 3 December 2026). Runs only against a dedicated, migrated seap_test_* database; the
// fixture lives in one transaction that is rolled back.
const url = process.env["TEST_DATABASE_URL"];
if (url && !/^seap_test_[a-z0-9_]+$/i.test(new URL(url).pathname.slice(1))) throw new Error("Package fixtures require a dedicated seap_test_* database");
const connection = url ? createDb(url) : null;
afterAll(async () => { await connection?.sql.end({ timeout: 5 }); });

it.skipIf(!connection)("marks goods written as packages and counts them per institution and firm, without touching totals", async () => {
  const rollback = new Error("rollback fixture");
  await expect(connection!.sql.begin(async (q) => {
    const [a] = await q`insert into core.entities(name_display,name_normalized,county) values('Autoritate pachete','autoritate pachete','BZ') returning id`;
    const [s] = await q`insert into core.entities(name_display,name_normalized) values('Furnizor pachete','furnizor pachete') returning id`;
    // What each purchase is: [SEAP id, type, CPV, value, lines (name, unit, quantity)], and whether it is a package.
    const cases: [number, string | null, string, number, [string, string, number][], boolean][] = [
      [9101, "Furnizare", "30192700-8", 66007.26, [["Pachet 2 - Furnituri de birou", "pachet", 1]], true],
      [9102, "Furnizare", "30192700-8", 500, [["PACHETE papetarie", "bucata", 1]], true],
      [9103, "Furnizare", "44113910-7", 19145, [["Materiale antiderapante", "Pachet ", 1]], true],
      [9104, "Furnizare", "44113910-7", 800, [["Lot tabla", "lot", 1], ["Pachet scule", "buc", 1]], true],
      // A product sold by the piece, a set, a package bought more than once, a package beside a named product: not one.
      [9105, "Furnizare", "30192700-8", 300, [["Hartie copiator A4", "top", 20]], false],
      [9106, "Furnizare", "44512000-2", 244, [["Set de chei imbus", "set", 1]], false],
      [9107, "Furnizare", "30192700-8", 900, [["Pachet rechizite", "pachet", 3]], false],
      [9108, "Furnizare", "30192700-8", 700, [["Pachet rechizite", "pachet", 1], ["Lichid de parbriz 5L", "bucata", 50]], false],
      [9109, "Furnizare", "30192700-8", 150, [["Pachetizare colete", "bucata", 1]], false],
      // Services and works are not goods; a purchase without lines is not a package.
      [9110, "Servicii", "79952000-2", 1000, [["Pachet servicii organizare eveniment", "pachet", 1]], false],
      [9111, "Furnizare", "30192700-8", 400, [], false],
      // No type at the source: the CPV division says goods (30) or services (79).
      [9112, null, "30192700-8", 1200, [["Pachet birotica", "pachet", 1]], true],
      [9113, null, "79952000-2", 1300, [["Pachet servicii", "pachet", 1]], false],
      // A large one: marked and counted as any other (a direct acquisition of any size counts).
      [9114, "Furnizare", "30192700-8", 2500000, [["Pachet mobilier", "pachet", 1]], true],
    ];
    for (const code of new Set(cases.map((c) => c[2]))) await q`insert into core.cpv_codes(code,name_ro,revision,division) values(${code},'Categorie de test','2008',${code.slice(0, 2)}) on conflict do nothing`;
    for (const [sid, type, cpv, value, lines] of cases) {
      const [d] = await q`insert into core.direct_acquisitions(sicap_da_id,authority_entity_id,supplier_entity_id,closing_value,state,finalization_date,acquisition_type,cpv_code)
        values(${sid},${a!.id},${s!.id},${value},'Oferta acceptata','2026-09-20',${type},${cpv}) returning id`;
      let n = 0;
      for (const [name, unit, quantity] of lines) await q`insert into core.da_items(da_id,sicap_item_id,catalog_item_name,unit_raw,quantity) values(${d!.id},${sid * 10 + ++n},${name},${unit},${quantity})`;
    }
    const before = (await buildTransactionMarts(q)).daTransactions;
    expect(before).toBe(cases.length);
    const rows = await q`select sicap_da_id::int id, package from marts.da_transactions order by 1`;
    expect(Object.fromEntries(rows.map((r) => [r.id, r.package]))).toEqual(Object.fromEntries(cases.map((c) => [c[0], c[5]])));
    // Goods the totals count: 9101–9109, 9111, 9112 and 9114 (12 purchases); the packages among them: 9101–9104, 9112 and 9114.
    const goods = 66007.26 + 500 + 19145 + 800 + 300 + 244 + 900 + 700 + 150 + 400 + 1200 + 2500000, packages = 66007.26 + 500 + 19145 + 800 + 1200 + 2500000;
    for (const [role, id] of [["authority", a!.id], ["supplier", s!.id]] as const) {
      const [p] = await q`select year, goods_n, goods_value::float8 gv, package_n, package_value::float8 pv from marts.entity_packages where entity_id=${id} and role=${role}`;
      expect(p).toMatchObject({ year: 2026, goods_n: 12, package_n: 6 });
      expect(p!.gv).toBeCloseTo(goods, 2);
      expect(p!.pv).toBeCloseTo(packages, 2);
    }
    // The mark describes: every value is where it was.
    expect((await q`select v_all::float8 v from marts.agg_national where src='da'`)[0]!.v).toBeCloseTo(cases.reduce((sum, c) => sum + c[3], 0), 2);
    throw rollback;
  })).rejects.toBe(rollback);
});
