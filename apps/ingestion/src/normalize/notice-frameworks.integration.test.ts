import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildNoticeFrameworks, contractKind, contractKindBySource, createDb, type DbSql } from "@seap/db";
import { runMarts } from "./marts.js";
import { validateContractPopulation } from "../monitoring/validate.js";

// Owner, 27 November 2026 (contract-reporting-8, migration 0120): a publication without a SEAP contract type that its
// own notice's total leaves out, beside call-offs, is the framework those call-offs were ordered under. A hospital's
// „Contract loturile 44, 26, 27” at 404 mil. lei stood beside 145 call-offs of 9,3 mil. in all, and both were counted.
// Owner, 23 December 2026 (contract-reporting-9, migration 0135): the same in a notice whose call-offs carry no mark
// either. The publications its total leaves out are named by each lot's first and largest publication and kept only
// when the notice's offers confirm them (CFR, „Traverse din beton”: a framework of 447,9 mil. lei beside call-offs of
// 32,2 mil., every title a plain one).
// Runs only against a dedicated, migrated seap_test_* database; rows are removed afterwards.
const url = process.env.TEST_DATABASE_URL;
if (url && !/^seap_test_[a-z0-9_]+$/i.test(new URL(url).pathname.slice(1))) throw new Error("Notice framework fixtures require a dedicated seap_test_* database");

const authority = "991290001", supplier = "991290002";
const notice = (n: number) => 991292000 + n;
const contract = (n: number) => String(991291000 + n);
const fixtureCpv = "99909902-0";

describe.skipIf(!url)("frameworks recorded as contracts, read from their notice (isolated PostgreSQL)", () => {
  let sql: DbSql;
  beforeAll(async () => {
    sql = createDb(url).sql;
    const [existing] = await sql`select count(*)::int n from core.contracts`;
    if (Number(existing?.n) !== 0) throw new Error("Expected an empty migrated test database");
    await sql`insert into core.entities(id,name_display,name_normalized,cui_valid,country_code) values
      (${authority},'Spitalul de test','spitalul de test',false,'RO'),(${supplier},'Furnizor','furnizor',false,'RO')`;
    await sql`insert into core.cpv_codes(code,name_ro,revision,division) values (${fixtureCpv},'Cod CPV de test','fixture','99')`;
    // The notices and the total SEAP wrote on each.
    const notices: [number, string | null][] = [[1, "100"], [2, "150"], [3, "100"], [4, "100"], [5, "200"], [6, "200"], [7, null]];
    for (const [n, total] of notices)
      await sql`insert into core.awards(raw_id,ca_notice_id,notice_no,authority_entity_id,cpv_code,ron_contract_value)
        values (${9912000 + n},${notice(n)},${"CANF" + n},${authority},${fixtureCpv},${total})`;
    const rows: [number, number, string, string, number | null][] = [
      // n, notice, value, title, SEAP's own contract type
      [1, 1, "500", "Contract loturile 44, 26, 27", null],          // left out of the total of 100: the framework
      [2, 1, "60", "Contract subsecvent nr. 1", null],
      [3, 1, "40", "Contract subsecvent nr. 2", null],
      [4, 2, "50", "Contract lot 3", null],                         // 150 = 100 of call-offs + 50: counted by SEAP too
      [5, 2, "100", "Contract subsecvent lot 3", null],
      [6, 3, "1", "Contract lot 9", null],                          // 1% of the total: too small for the total to tell
      [7, 3, "100", "Contract subsecvent lot 9", null],
      [8, 4, "500", "Contract lot 1", 1],                           // SEAP says contract: its type wins
      [9, 4, "100", "Contract subsecvent lot 1", 3],
      [10, 5, "200", "Acordul-cadru nr. 5 de furnizare reactivi", null], // the articulated spelling, at the start
      [11, 6, "200", "Furnizare reactivi conform acordului-cadru nr. 5", null], // elsewhere in the title: not read
      [12, 7, "300", "Contract lot 2", null],                       // the notice has no total: nothing to read
      [13, 7, "100", "Contract subsecvent lot 2", null],
    ];
    for (const [n, award, value, title, type] of rows) {
      await sql`insert into core.contracts(id,raw_id,ca_notice_contract_id,ca_notice_id,contract_no,contract_date,contract_value,currency,title,source_contract_type,contract_type_raw_id)
        values (${contract(n)},${n},${contract(n)},${notice(award)},${"C" + n},${`2024-0${1 + (n % 9)}-10T09:00:00Z`},${value},'RON',${title},${type},${type === null ? null : n})`;
    }
    // Notices that mark neither the framework nor its call-offs: the total SEAP wrote and the lowest offer it records.
    const unmarked: [number, string, string | null][] = [[8, "30", "500"], [9, "30", null], [10, "30", "400"], [11, "40", "300"], [12, "32", "500"], [13, "100", null], [14, "30", "500"], [15, "30", "500"]];
    for (const [n, total, offer] of unmarked)
      await sql`insert into core.awards(raw_id,ca_notice_id,notice_no,authority_entity_id,cpv_code,ron_contract_value,lowest_offer_value,highest_offer_value)
        values (${9912000 + n},${notice(n)},${"CANF" + n},${authority},${fixtureCpv},${total},${offer},${offer})`;
    const plain: [number, number, string, string, string, string, number | null][] = [
      // n, notice, value, title, lot, day, SEAP's own contract type
      [14, 8, "500", "Contract", "1. Lot", "2024-01-10", null],     // first and largest of its lot; 30 = the others; the offer is 500
      [15, 8, "10", "Contract", "1. Lot", "2024-03-10", null],
      [16, 8, "20", "Contract", "1. Lot", "2024-05-10", null],
      [17, 9, "500", "Contract", "1. Lot", "2024-01-10", null],     // the same in a notice that records no offer
      [18, 9, "10", "Contract", "1. Lot", "2024-03-10", null],
      [19, 9, "20", "Contract", "1. Lot", "2024-05-10", null],
      [20, 10, "500", "Contract", "1. Lot", "2024-01-10", null],    // the notice's offer says 400: not confirmed
      [21, 10, "10", "Contract", "1. Lot", "2024-03-10", null],
      [22, 10, "20", "Contract", "1. Lot", "2024-05-10", null],
      [23, 11, "300", "Contract", "2. Reactivi", "2024-02-10", null], // alone in its lot: named by the offer, as the largest of the notice
      [24, 11, "40", "Contract", "1. Consumabile", "2024-03-10", null],
      [25, 12, "500", "Contract", "1. Lot", "2024-01-10", null],    // the total is 32, the others add up to 30: not to the leu
      [26, 12, "10", "Contract", "1. Lot", "2024-03-10", null],
      [27, 12, "20", "Contract", "1. Lot", "2024-05-10", null],
      [28, 13, "100", "Contract", "1. Lot", "2024-01-10", null],    // a later contract on another lot that the total has not caught up with:
      [29, 13, "300", "Contract", "2. Lot", "2024-06-10", null],    // no lot has a first-and-largest, no offer: both stay contracts
      [30, 14, "500", "Contract", "1. Lot", "2024-01-10", 1],       // SEAP says contract: its type wins
      [31, 14, "10", "Contract", "1. Lot", "2024-03-10", null],
      [32, 14, "20", "Contract", "1. Lot", "2024-05-10", null],
      [33, 15, "500", "Traverse din beton", "1. Lot", "2024-01-10", null], // one call-off of two is marked: the rule of 27 November
      [34, 15, "10", "Contract subsecvent nr. 1", "1. Lot", "2024-03-10", null], // finds 10 against a total of 30 and reads nothing
      [35, 15, "20", "Contract de furnizare", "1. Lot", "2024-05-10", null],
    ];
    for (const [n, award, value, title, lot, day, type] of plain) {
      await sql`insert into core.contracts(id,raw_id,ca_notice_contract_id,ca_notice_id,contract_no,contract_date,contract_value,currency,title,lots_caption,source_contract_type,contract_type_raw_id)
        values (${contract(n)},${n},${contract(n)},${notice(award)},${"C" + n},${`${day}T09:00:00Z`},${value},'RON',${title},${lot},${type},${type === null ? null : n})`;
    }
    await sql`insert into core.contract_winners(contract_id,entity_id) select id,${supplier}::bigint from core.contracts where id between ${contract(1)} and ${contract(35)}`;
  });
  afterAll(async () => {
    if (!sql) return;
    await sql`delete from marts.contract_notice_frameworks`;
    await sql`delete from marts.contract_value_review where contract_nat_id between ${contract(1)} and ${contract(35)}`;
    await sql`delete from core.contracts where id between ${contract(1)} and ${contract(35)}`;
    await sql`delete from core.awards where ca_notice_id between ${notice(1)} and ${notice(15)}`;
    await sql`delete from core.cpv_codes where code=${fixtureCpv}`;
    await sql`delete from core.entities where id in (${authority},${supplier})`;
    await sql`delete from marts.data_coverage where dataset in ('da','contracts','ted','years')`;
    await sql`truncate marts.contract_transactions, marts.contract_transactions_held, marts.national_stats, marts.spend_by_type, marts.spend_by_cpv, marts.spend_by_county,
      marts.entity_profile, marts.entity_top_partners, marts.top_entities, marts.authority_concentration`;
    await sql.end();
  });

  const kinds = async () => Object.fromEntries((await sql`select c.ca_notice_contract_id::text id, ${contractKind(sql)} kind from core.contracts c order by c.id`)
    .map(r => [Number(r.id) - 991291000, r.kind]));

  it("before any run reads the notices, a publication is what its type or its title says", async () => {
    expect(await kinds()).toMatchObject({ 1: "contract", 2: "calloff", 8: "contract", 9: "calloff", 10: "contract" });
  });

  it("reads as frameworks the publications a notice's total leaves out, and a title that begins „Acordul-cadru”", async () => {
    expect(await sql.begin(q => buildNoticeFrameworks(q))).toEqual({ frameworks: 6, byNoticeTotal: 1, byTitle: 1, byNoticeOthers: 4, value: "2500" });
    expect((await sql`select contract_id::text id, rule, value_ron::text v, calloff_sum::text co, notice_total::text total from marts.contract_notice_frameworks order by 1`)
      .map(r => [r.id, r.rule, r.v, r.co, r.total])).toEqual([[contract(1), "notice_total", "500", "100", "100"], [contract(10), "title", "200", null, null],
        [contract(14), "notice_others", "500", "30", "30"], [contract(17), "notice_others", "500", "30", "30"], [contract(23), "notice_others", "300", "40", "40"],
        [contract(33), "notice_others", "500", "30", "30"]]);
    expect(await kinds()).toEqual({ 1: "framework", 2: "calloff", 3: "calloff", 4: "contract", 5: "calloff", 6: "contract", 7: "calloff", 8: "contract", 9: "calloff",
      10: "framework", 11: "contract", 12: "contract", 13: "calloff",
      14: "framework", 15: "contract", 16: "contract", 17: "framework", 18: "contract", 19: "contract", 20: "contract", 21: "contract", 22: "contract",
      23: "framework", 24: "contract", 25: "contract", 26: "contract", 27: "contract", 28: "contract", 29: "contract", 30: "contract", 31: "contract", 32: "contract",
      33: "framework", 34: "calloff", 35: "contract" });
    // The source alone still says contract: the identity snapshot and the call-off ceilings keep that reading.
    const [plain] = await sql`select ${contractKindBySource(sql)} kind from core.contracts c where c.id = ${contract(1)}`;
    expect(plain?.kind).toBe("contract");
  });

  it("is rewritten by every run: a notice whose total changes is read again", async () => {
    await sql`update core.awards set ron_contract_value = 600 where ca_notice_id = ${notice(1)}`;    // now 500 + 60 + 40
    expect((await sql.begin(q => buildNoticeFrameworks(q))).byNoticeTotal).toBe(0);
    await sql`update core.awards set ron_contract_value = 100.9 where ca_notice_id = ${notice(1)}`;  // within one percent
    expect((await sql.begin(q => buildNoticeFrameworks(q))).byNoticeTotal).toBe(1);
    await sql`update core.awards set ron_contract_value = 100 where ca_notice_id = ${notice(1)}`;
  });

  it("names nothing in an unmarked notice once its total, its offers or its publications say otherwise", async () => {
    const others = async () => (await sql.begin(q => buildNoticeFrameworks(q))).byNoticeOthers;
    await sql`update core.awards set ron_contract_value = 530 where ca_notice_id = ${notice(8)}`;      // the total now holds all three
    expect(await others()).toBe(3);
    await sql`update core.awards set ron_contract_value = 30, lowest_offer_value = 450, highest_offer_value = 520 where ca_notice_id = ${notice(8)}`; // 500 lies between the offers
    expect(await others()).toBe(4);
    await sql`update core.awards set lowest_offer_value = 500, highest_offer_value = 500 where ca_notice_id = ${notice(8)}`;
    await sql`update core.contracts set contract_value = 600 where id = ${contract(15)}`;              // a later publication of the lot is larger than its first
    expect(await others()).toBe(3);
    await sql`update core.contracts set contract_value = 10 where id = ${contract(15)}`;
    // The largest is no longer its lot's first. With an offer that confirms it, the largest is still the only answer;
    // in the notice without offers nothing confirms it.
    await sql`update core.contracts set contract_date = '2023-12-01T09:00:00Z' where id in (${contract(16)}, ${contract(19)})`;
    expect(await others()).toBe(3);
    expect((await sql`select contract_id::text id from marts.contract_notice_frameworks where rule = 'notice_others' order by 1`).map(r => r.id))
      .toEqual([contract(14), contract(23), contract(33)]);
    await sql`update core.contracts set contract_date = '2024-05-10T09:00:00Z' where id in (${contract(16)}, ${contract(19)})`;
    expect(await others()).toBe(4);
  });

  it("keeps a framework read this way out of the totals, its call-offs in, and the validation agrees", async () => {
    await runMarts(sql);
    const rows = await sql`select contract_id::text id, sum(closing_value)::text value from marts.contract_transactions group by 1 order by 1`;
    expect(rows.map(r => [Number(r.id) - 991291000, Number(r.value)])).toEqual([[2, 60], [3, 40], [4, 50], [5, 100], [6, 1], [7, 100], [8, 500], [9, 100], [11, 200], [12, 300], [13, 100],
      [15, 10], [16, 20], [18, 10], [19, 20], [20, 500], [21, 10], [22, 20], [24, 40], [25, 500], [26, 10], [27, 20], [28, 100], [29, 300], [30, 500], [31, 10], [32, 20],
      [34, 10], [35, 20]]);
    expect(await validateContractPopulation(sql)).toMatchObject({ eligible_missing: "0", excluded_included: "0", allocation_mismatches: "0" });
  }, 120_000);
});
