import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type DbSql } from "@seap/db";
import { getEntityOutside, getEntityOutsideFacet } from "./entity-outside";
import type { FilterState } from "./table-filters/types";

/*
 * „În afara totalurilor” on real PostgreSQL (owner, 21 December 2026): one list from three sources (frameworks and
 * publications under review, contracts whose value is held, direct acquisitions no total counts), each row with its
 * reason, filtered and counted by the records table's engine. Fictive rows on a dedicated seap_test_* database, removed
 * afterwards.
 */

const url = process.env.TEST_DATABASE_URL;
if (url && !/^seap_test_[a-z0-9_]+$/i.test(new URL(url).pathname.slice(1))) throw new Error("Outside list fixtures require a dedicated seap_test_* database");

const A = "992280001", ALFA = "992280002", BETA = "992280003";
const reasons = (...values: string[]): FilterState => ({ motiv: { kind: "options", values } });

describe.skipIf(!url)("the list outside the totals (isolated PostgreSQL)", () => {
  let sql: DbSql;
  const clean = async () => {
    await sql`delete from marts.contracts_outside_totals where contract_id between 992281001 and 992281009`;
    await sql`delete from marts.contract_transactions_held where contract_id between 992281001 and 992281009`;
    await sql`delete from marts.da_outside_totals where abs(sicap_da_id) between 992282001 and 992282009`;
    await sql`delete from core.entities where id in (${A}, ${ALFA}, ${BETA})`;
  };
  beforeAll(async () => {
    sql = createDb(url).sql;
    await clean();
    await sql`insert into core.entities (id, name_display, name_normalized) values
      (${A}, 'PRIMARIA TEST', 'primaria test'), (${ALFA}, 'ALFA SRL', 'alfa srl'), (${BETA}, 'Beta Topografie SRL', 'beta topografie srl')`;
    await sql`insert into core.cpv_codes (code, name_ro, revision, division) values
      ('71351810-4', 'Servicii de topografie', 'Rev.2', '71'), ('45000000-7', 'Lucrări de construcţii', 'Rev.2', '45') on conflict do nothing`;
    // A framework with two firms (one row per firm in the mart) and a publication SEAP names in two ways.
    const outside = (contract: number, supplier: string, name: string, kind: string, value: number, date: string, winners: number) => sql`
      insert into marts.contracts_outside_totals (contract_id, supplier_id, nat_id, ca_notice_id, authority_id, authority_name, supplier_name, title, cpv_code,
        cpv_name, procedure_type, value_ron, n_winners, contract_date, kind)
      values (${contract}, ${supplier}, ${contract + 1000}, 77, ${A}, 'PRIMARIA TEST', ${name}, 'Acord-cadru lucrări', '45000000-7', 'Lucrări de construcţii',
        'Licitatie deschisa', ${value}, ${winners}, ${date}, ${kind})`;
    await outside(992281001, ALFA, "ALFA SRL", "framework", 9_000_000, "2024-03-01", 2);
    await outside(992281001, BETA, "Beta Topografie SRL", "framework", 9_000_000, "2024-03-01", 2);
    await outside(992281002, ALFA, "ALFA SRL", "contract_framework", 500_000, "2023-06-10", 1);
    // A contract whose value is held as a probable mistake.
    await sql`insert into marts.contract_transactions_held (contract_id, supplier_id, authority_id, authority_name, supplier_name, cpv_code, cpv_name,
        procedure_type, closing_value, contract_value_full, n_winners, finalization_date)
      values (992281003, ${BETA}, ${A}, 'PRIMARIA TEST', 'Beta Topografie SRL', '71351810-4', 'Servicii de topografie', 'Licitatie deschisa',
        3000000000, 3000000000, 1, '2025-01-15')`;
    // Direct acquisitions: one without a value, one taken out by a decision, two notices that repeat a record.
    const da = (id: number, supplier: string, name: string, reason: string, value: number | null, date: string, extra: { ref?: number; contract?: number; note?: string } = {}) => sql`
      insert into marts.da_outside_totals (sicap_da_id, authority_id, supplier_id, authority_name, supplier_name, title, cpv_code, cpv_name, value_ron,
        record_date, offline, reason, ref_da_id, ref_contract_nat_id, note)
      values (${id}, ${A}, ${supplier}, 'PRIMARIA TEST', ${name}, ${`Obiect ${id}`}, '71351810-4', 'Servicii de topografie', ${value}, ${date}, ${id < 0}, ${reason},
        ${extra.ref ?? null}, ${extra.contract ?? null}, ${extra.note ?? null})`;
    await da(992282001, ALFA, "ALFA SRL", "no_value", 0, "2022-02-02");
    await da(992282002, BETA, "Beta Topografie SRL", "aberrant", 79_000_000, "2025-05-05", { note: "720 de scaune la 79 mil. lei." });
    await da(-992282003, ALFA, "ALFA SRL", "catalog_twin", 4000, "2025-09-09", { ref: 992282009 });
    await da(-992282004, BETA, "Beta Topografie SRL", "contract_twin", 8000, "2025-10-10", { contract: 555 });
  });
  afterAll(async () => { if (sql) { await clean(); await sql.end(); } });

  const list = (role: "authority" | "supplier", id: string, page: Parameters<typeof getEntityOutside>[2] = {}) => getEntityOutside(id, role, page, sql);

  it("lists an institution's records outside the totals newest first, a contract once with all its firms", async () => {
    const { rows, total, all } = await list("authority", A);
    expect([total, all]).toEqual([7, 7]);
    expect(rows.map((r) => [r.date, r.src, r.reason, r.parties.map((p) => p.name)])).toEqual([
      ["2025-10-10", "da", "contract_twin", ["Beta Topografie SRL"]],
      ["2025-09-09", "da", "catalog_twin", ["ALFA SRL"]],
      ["2025-05-05", "da", "aberrant", ["Beta Topografie SRL"]],
      ["2025-01-15", "contract", "value_held", ["Beta Topografie SRL"]],
      ["2024-03-01", "contract", "framework", ["ALFA SRL", "Beta Topografie SRL"]],
      ["2023-06-10", "contract", "contract_framework", ["ALFA SRL"]],
      ["2022-02-02", "da", "no_value", ["ALFA SRL"]],
    ]);
    // What a reason points at, and the administrator's written reason.
    expect(rows[0]).toMatchObject({ rid: "-992282004", offline: true, refContractNatId: "555", refDaId: null, valueRon: 8000 });
    expect(rows[1]).toMatchObject({ refDaId: "992282009", refContractNatId: null });
    expect(rows[2]).toMatchObject({ note: "720 de scaune la 79 mil. lei.", offline: false, title: "Obiect 992282002" });
    expect(rows[4]).toMatchObject({ rid: "992281001", natId: "992282001", caNoticeId: "77", nWinners: 2, valueRon: 9000000, cpvCode: "45000000-7" });
    expect(rows[3]).toMatchObject({ valueRon: 3000000000, title: null, cpvName: "Servicii de topografie" });
  });

  it("filters by every column and sorts by value", async () => {
    const total = async (filters: FilterState) => (await list("authority", A, { filters })).total;
    expect(await total(reasons("framework", "value_held"))).toBe(2);
    expect(await total(reasons("aberrant"))).toBe(1);
    expect(await total({ data: { kind: "dates", years: ["2025"], from: null, to: null } })).toBe(4);
    // A chosen firm keeps the framework it is one of the firms of, named first on the row.
    const beta = await list("authority", A, { filters: { partener: { kind: "pick", values: [BETA] } } });
    expect(beta.total).toBe(4);
    expect(beta.rows.find((r) => r.reason === "framework")?.parties.map((p) => p.name)).toEqual(["Beta Topografie SRL", "ALFA SRL"]);
    expect(await total({ cpv: { kind: "pick", values: ["45000000-7"] } })).toBe(2);
    expect(await total({ valoare: { kind: "range", min: 1_000_000, max: null } })).toBe(3);
    // A filter keeps `all`, the entity's whole list, apart from what it leaves.
    expect(await list("authority", A, { filters: reasons("no_value") })).toMatchObject({ total: 1, all: 7 });
    const byValue = await list("authority", A, { sort: "value", dir: "desc", pageSize: 3 });
    expect(byValue.rows.map((r) => r.reason)).toEqual(["value_held", "aberrant", "framework"]);
    expect((await list("authority", A, { page: 2, pageSize: 5 })).rows.map((r) => r.reason)).toEqual(["contract_framework", "no_value"]);
  });

  it("counts each funnel under the other filters", async () => {
    const motiv = await getEntityOutsideFacet(A, "authority", "motiv", { data: { kind: "dates", years: ["2025"], from: null, to: null } }, {}, sql);
    expect(motiv.kind === "options" && Object.fromEntries(motiv.options.map((o) => [o.label, o.n]))).toEqual({
      "Eroare probabilă": 1, "Sumă aberantă": 1, "Repetă o achiziție din catalog": 1, "La fel ca un contract": 1,
    });
    const firms = await getEntityOutsideFacet(A, "authority", "partener", reasons("framework"), {}, sql);
    expect(firms.kind === "pick" && firms.options.map((o) => [o.label, o.n])).toEqual([["ALFA SRL", 1], ["Beta Topografie SRL", 1]]);
    const found = await getEntityOutsideFacet(A, "authority", "partener", {}, { term: "topografie" }, sql);
    expect(found.kind === "pick" && found.options.map((o) => [o.label, o.n])).toEqual([["Beta Topografie SRL", 4]]);
  });

  it("lists a firm's own rows, each with its institution", async () => {
    const { rows, total } = await list("supplier", ALFA);
    expect(total).toBe(4);
    expect(rows.map((r) => [r.reason, r.parties.map((p) => p.name)])).toEqual([
      ["catalog_twin", ["PRIMARIA TEST"]], ["framework", ["PRIMARIA TEST"]], ["contract_framework", ["PRIMARIA TEST"]], ["no_value", ["PRIMARIA TEST"]],
    ]);
    expect((await list("supplier", "992289999")).all).toBe(0);
  });
});
