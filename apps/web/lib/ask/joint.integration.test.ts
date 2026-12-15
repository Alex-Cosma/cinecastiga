import { afterAll, describe, expect, it } from "vitest";
import { buildAskRollups, createDb, type DbSql } from "@seap/db";
import { runRows, runSpec, type BlockData, type DrillOpts } from "./compile";
import type { Grounding } from "./ground";
import { forgetJointCalendar } from "./joint";
import { forgetMartColumns } from "./mart-columns";
import { forgetJointRollup, forgetRollupsReady, jointRollupReady, rollupsReady } from "./rollups";
import type { AskSpec } from "./spec";
import { testDatabaseUrl, withAskFixture } from "./test-fixture";

/*
 * Contracts with several winners in Întreabă (owner, 15 December 2026; joint.ts): a record is the contract, once, at
 * its whole value with the other winners named; a count on the institutions' side counts it once; a firm's own total
 * is what it won alone plus the whole value of what it won with others, while a total over firms stays the sum of
 * the shares. Checked live and from the rollups, on a dedicated seap_test_* database, one transaction rolled back.
 *
 * Institutions 1 (Cluj) and 2 (Iași); firms 10 Alfa (seat Cluj), 11 Beta (seat Iași), 12 Gama (seat Cluj).
 *   DA 101   1 ← 10        10   (2025)        DA 102   2 ← 11        20   (2024)
 *   C 201    1 ← 10      1000                 C 202    1 ← 10, 11   600   (300 each)
 *   C 203    2 ← 10, 11, 12   900 (300 each)  C 204    2 ← 12        50
 * Sum of the shares 2,580; 2 direct acquisitions + 4 contracts = 6 records in 9 rows.
 */

const url = testDatabaseUrl("Joint contract fixtures");
const connection = url ? createDb(url, { max: 1 }) : null;
afterAll(async () => { forgetRollupsReady(); forgetJointRollup(); forgetJointCalendar(); forgetMartColumns(); await connection?.sql.end(); });

async function load(q: DbSql) {
  await q`insert into marts.national_stats (kind,year) values ('da',2024),('da',2025),('award',2025)`;
  await q`insert into core.entities (id, name_display, name_normalized) values
    (1,'Primaria Unu','primaria unu'),(2,'Spital Doi','spital doi'),(10,'Alfa SRL','alfa srl'),(11,'Beta SRL','beta srl'),(12,'Gama SRL','gama srl')`;
  await q`insert into marts.da_transactions (sicap_da_id,da_code,authority_id,authority_name,supplier_id,supplier_name,county,cpv_code,closing_value,finalization_date) values
    (101,'DA101',1,'Primaria Unu',10,'Alfa SRL','Cluj','33600000-6',10,'2025-03-01 10:00'),
    (102,'DA102',2,'Spital Doi',11,'Beta SRL','Iasi','33600000-6',20,'2024-04-01 10:00')`;
  await q`insert into marts.contract_transactions (contract_id,contract_no,authority_id,authority_name,supplier_id,supplier_name,county,cpv_code,closing_value,finalization_date,ca_notice_id,n_winners,contract_value_full) values
    (201,'C201',1,'Primaria Unu',10,'Alfa SRL','Cluj','45000000-7',1000,'2025-02-01',901,1,1000),
    (202,'C202',1,'Primaria Unu',10,'Alfa SRL','Cluj','45000000-7',300,'2025-05-01',902,2,600),
    (202,'C202',1,'Primaria Unu',11,'Beta SRL','Cluj','45000000-7',300,'2025-05-01',902,2,600),
    (203,'C203',2,'Spital Doi',10,'Alfa SRL','Iasi','45000000-7',300,'2025-06-01',903,3,900),
    (203,'C203',2,'Spital Doi',11,'Beta SRL','Iasi','45000000-7',300,'2025-06-01',903,3,900),
    (203,'C203',2,'Spital Doi',12,'Gama SRL','Iasi','45000000-7',300,'2025-06-01',903,3,900),
    (204,'C204',2,'Spital Doi',12,'Gama SRL','Iasi','45000000-7',50,'2025-07-01',904,1,50)`;
  // Each entity's profile as the marts build writes it (migration 0127 for the two parts of a firm's contracts with several winners).
  for (const role of ["authority", "supplier"] as const) {
    const id = role === "authority" ? q`authority_id` : q`supplier_id`;
    await q`insert into marts.entity_profile (entity_id, role, name_display, county, n_das, n_contracts, total_ron_split, joint_ron_part, joint_ron_full, n_contracts_joint)
      select g.id, ${role}, e.name_display, null, g.n_das, g.n_contracts, g.v, g.part, g.whole, g.nj from (
        select ${id} id, count(*) filter (where src = 'da')::int n_das, count(*) filter (where src = 'contracts')::int n_contracts, sum(cv) v,
               coalesce(sum(cv) filter (where nw > 1), 0) part, coalesce(sum(whole) filter (where nw > 1), 0) whole, count(*) filter (where nw > 1)::int nj from (
          select authority_id, supplier_id, 'da' src, closing_value cv, closing_value whole, 1 nw from marts.da_transactions
          union all select authority_id, supplier_id, 'contracts', closing_value, contract_value_full, n_winners from marts.contract_transactions
        ) x group by 1
      ) g join core.entities e on e.id = g.id`;
  }
  await q`update marts.entity_profile set seat_source = 'onrc', seat_county = case entity_id when 11 then 'Iasi' else 'Cluj' end where role = 'supplier'`;
  await q`update marts.entity_profile set county = case entity_id when 1 then 'Cluj' else 'Iasi' end where role = 'authority'`;
  await q`insert into marts.agg_national
    select src, coalesce(sum(cv), 0), count(*), coalesce(sum(cv), 0), count(*)
    from (select 'da'::text src, closing_value cv from marts.da_transactions union all select 'contracts', closing_value from marts.contract_transactions) x group by src`;
  forgetMartColumns(); forgetJointCalendar();
}

const CLUJ: Grounding = { county: { query: "Cluj", canonical: "Cluj" } };
const SEAT_CLUJ: Grounding = { seatCounty: { query: "Cluj", canonical: "Cluj" } };
const ALFA: Grounding = { supplier: { entityId: "10", nameDisplay: "Alfa SRL", query: "Alfa", county: null, alternatives: [] } };
const UNU: Grounding = { authority: { entityId: "1", nameDisplay: "Primaria Unu", query: "Unu", county: "Cluj", alternatives: [] } };
const all: AskSpec = { block: "stat", measure: "value", filters: {} };
const firms: AskSpec = { block: "table", measure: "value", dim: "supplier", topN: 10, filters: {} };
/** The same ranking without a number of places: paged, with the whole ranking's totals. */
const pagedFirms: AskSpec = { block: "table", measure: "value", dim: "supplier", filters: {} };
const withFilters = (filters: AskSpec["filters"]): AskSpec => ({ ...firms, filters });
/** Both years named: the same records, read from the selection's own path instead of the stored national marts (empty before a build). */
const BOTH = { yearFrom: 2024, yearTo: 2025 };

const answer = async (q: DbSql, spec: AskSpec, g: Grounding = {}): Promise<BlockData> => {
  const r = await runSpec(q, spec, g);
  if ("error" in r) throw new Error(r.error);
  return r.data;
};
const list = async (q: DbSql, spec: AskSpec, g: Grounding = {}, opts: DrillOpts = {}) => {
  const r = await runRows(q, spec, g, 0, { limit: 100, sort: "value", ...opts });
  if ("error" in r) throw new Error(r.error);
  return r;
};
const keys = (rows: { src: string; refId: string | null; supplierId: string | null; value: number }[]) => rows.map((r) => `${r.src}:${r.refId}:${r.supplierId}:${r.value}`);
const num = (value: string | undefined): number | undefined => value === undefined ? undefined : Number(value);
const table = (d: BlockData) => { if (d.block !== "table") throw new Error(d.block); return d; };

/** What does not depend on the rollups' columns: the counts, the lists, the sums that add up. */
async function countsAndLists(q: DbSql, stage: string) {
  const at = (name: string) => `${stage}: ${name}`;
  // A count of records counts a contract once; the value is the sum of the shares, which is the contracts whole.
  const total = await answer(q, all);
  expect([at("total"), total.block === "stat" && total.stat]).toEqual([at("total"), { value: 2580, count: 6, byStream: expect.arrayContaining([{ src: "contracts", value: 2550, count: 4 }, { src: "da", value: 30, count: 2 }]) }]);
  const years = await answer(q, { ...all, block: "timeseries", filters: BOTH });
  expect([at("years"), years.block === "timeseries" && years.series.map((p) => [p.year, p.value, p.count])]).toEqual([at("years"), [[2024, 20, 1], [2025, 2560, 5]]]);
  const map = await answer(q, { ...all, block: "map", filters: BOTH });
  expect([at("map"), map.block === "map" && [...map.counties].sort((a, b) => a.county.localeCompare(b.county))])
    .toEqual([at("map"), [{ county: "Cluj", value: 1610, count: 3 }, { county: "Iasi", value: 970, count: 3 }]]);
  const domains = await answer(q, { ...all, block: "breakdown", filters: BOTH });
  expect([at("domains"), domains.block === "breakdown" && domains.slices.map((s) => [s.code, s.value, s.count])]).toEqual([at("domains"), [["45", 2550, 4], ["33", 30, 2]]]);
  // The largest record of a group is a contract's whole value, never a winner's share.
  if (domains.block === "breakdown" && domains.base?.[0]?.max !== undefined) expect([at("largest"), domains.base[0].max]).toEqual([at("largest"), 1000]);
  const buyers = table(await answer(q, { ...firms, dim: "authority", filters: BOTH }));
  expect([at("institutions"), buyers.rows.map((r) => [r.entityId, r.value, r.count, r.joint])]).toEqual([at("institutions"), [["1", 1610, 3, undefined], ["2", 970, 3, undefined]]]);
  const counties = table(await answer(q, { ...firms, dim: "county", filters: BOTH }));
  expect([at("counties"), counties.rows.map((r) => [r.name, r.value, r.count])]).toEqual([at("counties"), [["Cluj", 1610, 3], ["Iasi", 970, 3]]]);
  // A ranking of firms: whatever its rows are, the selection's total is the sum of the shares and its records the contracts.
  const ranking = table(await answer(q, { ...firms, filters: { yearFrom: 2025, yearTo: 2025 } }));
  expect([at("ranking's totals"), ranking.totals]).toEqual([at("ranking's totals"), { value: 2560, count: 5, entities: 3 }]);
  // A firm's records are its own: one per contract it won.
  expect([at("firms' records"), ranking.rows.map((r) => [r.entityId, r.count])]).toEqual([at("firms' records"), [["10", 4], ["11", 2], ["12", 2]]]);

  // The lists. Every record once, at its whole value, the other winners named; the list adds up to the answer.
  const records = await list(q, all);
  expect([at("list"), records.sourceTotal, num(records.sourceValue), num(records.shareValue)]).toEqual([at("list"), 6, 2580, undefined]);
  expect([at("list rows"), keys(records.rows)]).toEqual([at("list rows"), ["contracts:201:10:1000", "contracts:203:10:900", "contracts:202:10:600", "contracts:204:12:50", "da:102:11:20", "da:101:10:10"]]);
  expect(records.rows[1]).toMatchObject({ nWinners: 3, contractValueFull: "900", coWinners: [{ id: "11", name: "Beta SRL" }, { id: "12", name: "Gama SRL" }] });
  expect(records.rows[0]!.coWinners).toBeUndefined();
  // An institution's list: its contracts once (rows = distinct contracts + direct acquisitions).
  const ofBuyer = await list(q, { ...all, filters: { authorityId: 1 } }, UNU);
  expect([at("institution"), ofBuyer.sourceTotal, num(ofBuyer.sourceValue), keys(ofBuyer.rows)]).toEqual([at("institution"), 3, 1610, ["contracts:201:10:1000", "contracts:202:10:600", "da:101:10:10"]]);
  // A firm's list: its own rows, each contract whole, the others named; the sum is its own total.
  const ofFirm = await list(q, { ...all, filters: { supplierId: 10 } }, ALFA);
  expect([at("firm"), ofFirm.sourceTotal, num(ofFirm.sourceValue), num(ofFirm.shareValue), keys(ofFirm.rows)])
    .toEqual([at("firm"), 4, 2510, undefined, ["contracts:201:10:1000", "contracts:203:10:900", "contracts:202:10:600", "da:101:10:10"]]);
  expect(ofFirm.rows[2]!.coWinners).toEqual([{ id: "11", name: "Beta SRL" }]);
  expect(ofFirm.scopeNotes.join(" ")).toContain("ceilalți câștigători numiți");
  // Something of the firm selects the records (the seat): a contract is listed once when any winner is selected, whole;
  // the answer adds only the selected firms' shares, said beside the list's own sum.
  const seated = await list(q, withFilters({ seatCounty: "Cluj" }), SEAT_CLUJ);
  expect([at("seat"), seated.sourceTotal, num(seated.sourceValue), num(seated.shareValue)]).toEqual([at("seat"), 5, 2560, 1960]);
  expect([at("seat rows"), keys(seated.rows)]).toEqual([at("seat rows"), ["contracts:201:10:1000", "contracts:203:10:900", "contracts:202:10:600", "contracts:204:12:50", "da:101:10:10"]]);
  const seatedTotals = table(await answer(q, withFilters({ seatCounty: "Cluj" }), SEAT_CLUJ)).totals;
  expect([at("seat totals"), seatedTotals]).toEqual([at("seat totals"), { value: 1960, count: 5, entities: 2 }]);
  expect(seated.scopeNotes.join(" ")).toContain("dacă cel puțin un câștigător e în selecție");
  // A search of one winner's name finds the contract once, on that winner's row.
  const found = await list(q, all, {}, { search: "beta" });
  expect([at("search"), found.total, num(found.value), keys(found.rows)]).toEqual([at("search"), 3, 1520, ["contracts:203:11:900", "contracts:202:11:600", "da:102:11:20"]]);
  expect([at("search keeps the list"), found.sourceTotal, num(found.sourceValue)]).toEqual([at("search keeps the list"), 6, 2580]);
  // A bound on the value reads the whole purchase: the contract of three firms (900) is over 500, each share (300) is not.
  const over: AskSpec = { ...all, population: { operator: "and", groups: [{ operator: "and", conditions: [{ field: "value", op: "gte", value: "500" }] }] } };
  const big = await answer(q, over);
  expect([at("value bound"), big.block === "stat" && [big.stat.value, big.stat.count]]).toEqual([at("value bound"), [2500, 3]]);
  expect([at("value bound list"), (await list(q, over)).sourceTotal]).toEqual([at("value bound list"), 3]);
  const sized = await answer(q, { ...all, filters: { purchaseValueMin: 500 } });
  expect([at("size"), sized.block === "stat" && [sized.stat.value, sized.stat.count]]).toEqual([at("size"), [2500, 3]]);
  // In a county, with a period.
  const cluj = await answer(q, { ...all, filters: { county: "Cluj", yearFrom: 2025, yearTo: 2025 } }, CLUJ);
  expect([at("county"), cluj.block === "stat" && [cluj.stat.value, cluj.stat.count]]).toEqual([at("county"), [1610, 3]]);
  // What is computed on shares can still list what it computed: one row per winner, at the share (server-only).
  const perWinner = await list(q, all, {}, { perWinner: true });
  expect([at("per winner"), perWinner.sourceTotal, num(perWinner.sourceValue), perWinner.rows.length]).toEqual([at("per winner"), 9, 2580, 9]);
}

describe.runIf(Boolean(connection))("contracts with several winners in Întreabă (dedicated rollback fixture)", () => {
  it("counts a contract once, lists it once and whole, and gives a firm its own total, live and from the rollups", { timeout: 120_000 }, async () => {
    await withAskFixture(connection!.sql, "joint_contracts", load, async (q) => {
      forgetRollupsReady(); forgetJointRollup();
      expect([await rollupsReady(q), await jointRollupReady(q)]).toEqual([false, false]);
      await countsAndLists(q, "live");
      // Before a build has written the rollups' columns a firm's row is the sum of its shares, as it was (no `joint`).
      const before = table(await answer(q, withFilters(BOTH)));
      expect(before.rows.map((r) => [r.entityId, r.value, r.joint])).toEqual([["10", 1610, undefined], ["11", 620, undefined], ["12", 350, undefined]]);

      // The nightly build: the rollups with vj_part, vj_full, nj, nc, and the stored national ranking.
      await buildAskRollups(q);
      const { buildAggTopEntities } = await import("../../../ingestion/src/normalize/agg-top-entities");
      await buildAggTopEntities(q as unknown as Parameters<typeof buildAggTopEntities>[0]);
      forgetRollupsReady(); forgetJointRollup(); forgetJointCalendar();
      expect([await rollupsReady(q), await jointRollupReady(q)]).toEqual([true, true]);
      await countsAndLists(q, "rollups");

      // A firm's own total: alone + the whole value of what it won with others; the order follows it.
      const own = [["10", 2510, 1500, 4], ["11", 1520, 1500, 3], ["12", 950, 900, 2]];
      const rows = (d: BlockData) => table(d).rows.map((r) => [r.entityId, r.value, r.joint, r.count]);
      // The stored national ranking (agg_top_entities), the paged one (agg_entity_year), one sorted by name.
      expect(rows(await answer(q, firms))).toEqual(own);
      const paged = table(await answer(q, pagedFirms));
      expect([rows(paged), paged.totals]).toEqual([own, { value: 2580, count: 6, entities: 3 }]);
      const byName = await runSpec(q, pagedFirms, {}, { sort: "name", dir: "asc" });
      if ("error" in byName) throw new Error(byName.error);
      expect(rows(byName.data)).toEqual(own);
      // A period (the rollup's rows), a county (the rollup), a domain (live: no rollup ranks firms inside a domain).
      expect(rows(await answer(q, withFilters({ yearFrom: 2025, yearTo: 2025 })))).toEqual([["10", 2510, 1500, 4], ["11", 1500, 1500, 2], ["12", 950, 900, 2]]);
      expect(rows(await answer(q, withFilters({ county: "Cluj" }), CLUJ))).toEqual([["10", 1610, 600, 3], ["11", 600, 600, 1]]);
      const works = table(await answer(q, withFilters({ cpvTerm: "45" }), { cpv: { term: "45", prefixes: ["45"], matchedNames: [], method: "code" } }));
      expect([rows(works), works.totals]).toEqual([[["10", 2500, 1500, 3], ["11", 1500, 1500, 2], ["12", 950, 900, 2]], { value: 2550, count: 4, entities: 3 }]);
      // Firms by their seat, from their profiles' rollup: the rows are own totals, the total the selected firms' shares.
      const seated = table(await answer(q, withFilters({ seatCounty: "Cluj" }), SEAT_CLUJ));
      expect([rows(seated), seated.totals]).toEqual([[["10", 2510, 1500, 4], ["12", 950, 900, 2]], { value: 1960, count: 5, entities: 2 }]);
      // „Cine conduce?”: place 1 is the first firm by its own total.
      const leader = await answer(q, { block: "entity_card", measure: "value", dim: "supplier", rankBy: "value", filters: {} });
      expect(leader.block === "entity_card" && [leader.card.entityId, leader.card.value]).toEqual(["10", 2510]);

      // One firm's records: the total, each year and each institution are its own, with the part won with others.
      const one = await answer(q, { ...all, filters: { supplierId: 10 } }, ALFA);
      expect(one.block === "stat" && [one.stat.value, one.stat.joint, one.stat.count]).toEqual([2510, 1500, 4]);
      const series = await answer(q, { ...all, block: "timeseries", filters: { supplierId: 10 } }, ALFA);
      expect(series.block === "timeseries" && series.series.map((p) => [p.year, p.value, p.joint, p.count])).toEqual([[2025, 2510, 1500, 4]]);
      const clients = table(await answer(q, { ...firms, dim: "authority", filters: { supplierId: 10 } }, ALFA));
      expect([clients.rows.map((r) => [r.entityId, r.value, r.joint, r.count]), clients.totals]).toEqual([[["1", 1610, 600, 3], ["2", 900, 900, 1]], { value: 2510, count: 4, entities: 2 }]);
      const where = await answer(q, { ...all, block: "map", filters: { supplierId: 10 } }, ALFA);
      expect(where.block === "map" && [...where.counties].sort((a, b) => a.county.localeCompare(b.county))).toEqual([{ county: "Cluj", value: 1610, count: 3 }, { county: "Iasi", value: 900, count: 1 }]);
      // Institutions are sums of shares, as they were, with their contracts counted once.
      const buyers = table(await answer(q, { ...firms, dim: "authority" }));
      expect(buyers.rows.map((r) => [r.entityId, r.value, r.count, r.joint])).toEqual([["1", 1610, 3, undefined], ["2", 970, 3, undefined]]);
    });
  });
});
