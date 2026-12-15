import { afterAll, describe, expect, it } from "vitest";
import { createDb, type DbSql } from "@seap/db";
import { runRows, runSpec, type BlockData } from "./compile";
import { evidenceCsv, sumDecimalStrings } from "./evidence";
import { withExclusion } from "./filters/exclusions";
import { forgetMartColumns } from "./mart-columns";
import type { NetworkData } from "./network-shared";
import type { SankeyData } from "./sankey-shared";
import type { Grounding } from "./ground";
import type { AskSpec } from "./spec";
import { ENGINE_MARTS_TABLES, testDatabaseUrl, withAskFixture } from "./test-fixture";
import { forgetJointRollup } from "./rollups";

/*
 * F4, the relations (plan §4.8, §4.9, §6.2): network-2's groups are a
 * partition of the whole relation and their values add to the total; a group
 * does not move with the channel or the domain; a partner left out is in no
 * group; the official signals sit on a relation; the sources of a group and of
 * a row are their records (answer = sources = CSV); an old link without the
 * network's key lists the same partners and figures as before network-2.
 * sankey-2: its domains two CPV digits below the chosen one, the firms that
 * shared a contract, and the seat and an exclusion with the same records as
 * its sources. A dedicated seap_test_* database, one transaction rolled back.
 */

const url = testDatabaseUrl("F4 relation fixtures");
const connection = url ? createDb(url, { max: 1 }) : null;
afterAll(async () => { forgetMartColumns(); await connection?.sql.end(); });

type Engine = Awaited<ReturnType<typeof runSpec>>;
const data = (r: Engine): BlockData => { if ("error" in r) throw new Error(r.error); return r.data; };
const network = (r: Engine): NetworkData => { const d = data(r); if (d.block !== "network") throw new Error("network expected"); return d; };
const flow = (r: Engine): SankeyData => { const d = data(r); if (d.block !== "sankey") throw new Error("sankey expected"); return d; };
const drawer = async (q: DbSql, spec: AskSpec, scope?: NonNullable<Parameters<typeof runRows>[4]>["scope"]) => {
  const r = await runRows(q, spec, BUYER, 0, { limit: 100, ...(scope ? { scope } : {}) });
  if ("error" in r) throw new Error(r.error);
  return r;
};
const ids = (d: NetworkData, list: keyof NetworkData["lists"]) => d.lists[list].rows.map((r) => r.entityId).sort();
/** The fixture's institution in the centre, as the engine grounds it; a CPV code where the question has one. */
const BUYER: Grounding = { authority: { entityId: "1", nameDisplay: "Primaria Unu", alternatives: [] } } as unknown as Grounding;
const WORKS: Grounding = { ...BUYER, cpv: { term: "45", prefixes: ["45"], method: "code", matchedNames: [] } } as unknown as Grounding;

/**
 * Primaria Unu (1, Cluj) and its firms, against the reference year 2024:
 * Alfa (10, Cluj) since 2021 and in 2024 — continuing; Beta (11, Iași) and Gama (12, Cluj) one contract of 2024
 * won together — new; Delta (13, foreign) in 2022 only — gone; Epsilon (14, Cluj) in 2023 and 2025 — continuing;
 * Zeta (15, Cluj) in 2019 only — gone. Spital Doi (2, Iași) buys from Alfa too; a DA above the 2M ceiling and a
 * zero stay out. Signals: a split of 1 with Epsilon, a shared representative of Beta at 1, Delta's dependence (its
 * pair 90% of the signal's total) and Alfa's (12% of it: not on this relation).
 */
async function load(q: DbSql) {
  await q`insert into marts.national_stats (kind,year) values ('da',2019),('da',2025),('award',2019),('award',2025)`;
  await q`insert into core.entities (id, name_display, name_normalized) values
    (1,'Primaria Unu','primaria unu'),(2,'Spital Doi','spital doi'),
    (10,'Alfa SRL','alfa srl'),(11,'Beta SRL','beta srl'),(12,'Gama SRL','gama srl'),(13,'Delta GmbH','delta gmbh'),(14,'Epsilon SRL','epsilon srl'),(15,'Zeta SRL','zeta srl')`;
  await q`insert into marts.da_transactions (sicap_da_id,da_code,authority_id,authority_name,supplier_id,supplier_name,county,cpv_code,closing_value,finalization_date) values
    (101,'DA101',1,'Primaria Unu',10,'Alfa SRL','Cluj','33600000-6',60000,'2021-03-01 10:00'),
    (102,'DA102',1,'Primaria Unu',10,'Alfa SRL','Cluj','33600000-6',70000,'2024-05-01 10:00'),
    (103,'DA103',1,'Primaria Unu',13,'Delta GmbH','Cluj','30190000-7',900,'2022-02-01 10:00'),
    (104,'DA104',1,'Primaria Unu',14,'Epsilon SRL','Cluj','30190000-7',300,'2023-06-01 10:00'),
    (105,'DA105',1,'Primaria Unu',14,'Epsilon SRL','Cluj','45000000-7',200,'2025-01-15 10:00'),
    (106,'DA106',1,'Primaria Unu',15,'Zeta SRL','Cluj','30190000-7',50,'2019-07-01 10:00'),
    (107,'DA107',2,'Spital Doi',10,'Alfa SRL','Iasi','33600000-6',1000,'2025-02-01 10:00'),
    (108,'DA108',1,'Primaria Unu',10,'Alfa SRL','Cluj','33600000-6',2500000,'2025-08-01 10:00'),
    (109,'DA109',1,'Primaria Unu',11,'Beta SRL','Cluj','33600000-6',0,'2025-08-02 10:00')`;
  await q`insert into marts.contract_transactions (contract_id,contract_no,authority_id,authority_name,supplier_id,supplier_name,county,cpv_code,closing_value,finalization_date,ca_notice_id,n_winners,contract_value_full) values
    (202,'C202',1,'Primaria Unu',11,'Beta SRL','Cluj','45233140-2',6000,'2024-09-01',902,2,12000),
    (202,'C202',1,'Primaria Unu',12,'Gama SRL','Cluj','45233140-2',6000,'2024-09-01',902,2,12000)`;
  for (const role of ["authority", "supplier"] as const) {
    const id = role === "authority" ? q`authority_id` : q`supplier_id`;
    await q`insert into marts.entity_profile (entity_id, role, name_display, county, n_das, n_contracts, total_ron_split)
      select g.id, ${role}, e.name_display, null, g.n_das, g.n_contracts, g.v from (
        select ${id} id, count(*) filter (where src = 'da')::int n_das, count(*) filter (where src = 'contracts')::int n_contracts, sum(cv) v from (
          select authority_id, supplier_id, 'da' src, closing_value cv from marts.da_transactions where closing_value > 0 and closing_value <= 2000000
          union all select authority_id, supplier_id, 'contracts', closing_value from marts.contract_transactions where closing_value > 0
        ) x where ${id} is not null group by 1
      ) g join core.entities e on e.id = g.id`;
  }
  // The institutions' county; the firms' seat (ONRC), Delta abroad (owner-seat-switch, F4).
  await q`update marts.entity_profile set county = case entity_id when 1 then 'Cluj' else 'Iasi' end where role = 'authority'`;
  await q`update marts.entity_profile set seat_county = case entity_id when 11 then 'Iasi' when 13 then null else 'Cluj' end,
    seat_source = case entity_id when 13 then 'foreign' else 'onrc' end, employees = case entity_id when 10 then 40 when 11 then 5 else null end
    where role = 'supplier'`;
  await q`insert into marts.flag_instances (id, flag_code, subject_type, entity_id, partner_id, severity, total_ron, period, evidence) values
    (1, 'da_split', 'pair', 1, 14, 1, 500, '2023', '{}'),
    (2, 'net_shared_admin', 'supplier', 11, 1, 1, null, 'all', '{}'),
    (3, 'da_dependence', 'supplier', 13, null, 1, 1000, 'all', '{}'),
    (4, 'da_dependence', 'supplier', 10, null, 1, 1000000, 'all', '{}'),
    (5, 'da_round', 'da', 1, 15, 1, 50, '2019', '{}')`;
  forgetMartColumns();
}

const around: AskSpec = { block: "network", measure: "value", dim: "authority", filters: { authorityId: 1 } };
const since = (spec: AskSpec, partners?: "new" | "continuing" | "gone"): AskSpec => ({ ...spec, network: { ...spec.network, since: 2024, ...(partners ? { partners } : {}) } });

describe.runIf(Boolean(connection))("F4: the relations, network-2 and sankey-2 (dedicated rollback fixture)", () => {
  it("partitions the partners of the whole relation against the year, the groups adding to the total", async () => {
    await withAskFixture(connection!.sql, "f4_relations", load, async (q) => {
      const d = network(await runSpec(q, since(around), BUYER));
      expect([d.since, d.list]).toEqual([2024, "all"]);
      expect(ids(d, "all")).toEqual(["10", "11", "12", "13", "14", "15"]);
      expect([ids(d, "new"), ids(d, "continuing"), ids(d, "gone")]).toEqual([["11", "12"], ["10", "14"], ["13", "15"]]);
      // A partition: every partner once, the values adding to the total (the DA over the ceiling and the zero out).
      const parts = (["new", "continuing", "gone"] as const).map((g) => d.lists[g]);
      expect(parts.reduce((n, l) => n + l.partners, 0)).toBe(d.lists.all.partners);
      expect(parts.reduce((v, l) => v + l.value, 0)).toBe(d.lists.all.value);
      // The contract of two winners is one record of the institution, in „Toți” and in the group of its two firms.
      expect([d.lists.all.value, d.lists.all.count, d.lists.all.oneOff]).toEqual([143450, 7, 4]);
      expect([d.lists.new.count, d.lists.new.rows.map((r) => r.count)]).toEqual([1, [1, 1]]);
      // Its value is split between them, half each: the estimated shares (joint), and no firm's own reading of the answer.
      expect([d.lists.new.joint, d.own]).toEqual([12000, undefined]);
      // The row facts: the whole relation's years, the seat (abroad apart), the employees.
      expect(d.partners["14"]).toMatchObject({ first: 2023, last: 2025, years: [2023, 2025], county: "Cluj", signals: ["da_split"] });
      expect(d.partners["13"]).toMatchObject({ county: "Străinătate", signals: ["da_dependence"] });
      // Alfa: 130,000 of its 131,000 at Primaria Unu (99%, from 50,000 lei); its dependence signal is not this relation's (12%).
      expect(d.partners["10"]).toMatchObject({ employees: 40, signals: [] });
      expect(d.partners["10"]!.firmShare).toBeCloseTo(130000 / 131000, 6);
      expect(d.partners["15"]!.firmShare).toBeNull();
      expect(d.partners["11"]!.signals).toEqual(["net_shared_admin"]);
      // Each channel in the same selection on every channel (the strip's shares).
      expect(d.streams).toEqual({ da: { value: 131450, count: 6 }, contracts: { value: 12000, count: 1 } });
    });
  });

  it("reads a firm in the centre as its own numbers: its contracts at their whole value (owner, 15 December 2026)", async () => {
    // The firms' own reading waits on a build whose rollups hold the columns of contracts with several winners
    // (jointRollupReady): the fixture carries those rollups here, and only here.
    forgetJointRollup();
    await withAskFixture(connection!.sql, "f4_relations", load, async (q) => {
      // Beta won C202 (12,000) with Gama: around Beta the contract is whole, and said to be won with other winners.
      const BETA: Grounding = { supplier: { entityId: "11", nameDisplay: "Beta SRL", alternatives: [] } } as unknown as Grounding;
      const of = { measure: "value", dim: "supplier", filters: { supplierId: 11 } } as const;
      const d = network(await runSpec(q, since({ block: "network", ...of }), BETA));
      expect([d.own, d.lists.all.rows, d.lists.all.value, d.lists.all.joint, d.lists.all.count]).toEqual([true, [{ entityId: "1", value: 12000, count: 1, joint: 12000 }], 12000, 12000, 1]);
      expect(d.streams?.contracts).toEqual({ value: 12000, count: 1 });
      // „Toți” in a period reads the records it bounds, the same way.
      const bounded = network(await runSpec(q, { block: "network", ...of, filters: { ...of.filters, yearFrom: 2024, yearTo: 2024 } }, BETA));
      expect([bounded.relation, bounded.own, bounded.lists.all.value, bounded.lists.all.joint]).toEqual(["pending", true, 12000, 12000]);
      const f = flow(await runSpec(q, { block: "sankey", ...of }, BETA));
      expect([f.own, f.totals, f.joint, f.partners.map((p) => [p.entityId, p.value, p.joint]), f.rest]).toEqual([true, { value: 12000, count: 1, partners: 1, domains: 1 }, 12000, [["1", 12000, 12000]], undefined]);
      // Its records are the same contract, at the same value: answer = sources.
      const rows = await runRows(q, since({ block: "network", ...of }), BETA, 0, { limit: 100 });
      if ("error" in rows) throw new Error(rows.error);
      expect([rows.sourceTotal, Number(rows.sourceValue)]).toEqual([1, 12000]);
      // A firm that always won alone reads as before, with nothing won with others.
      const ALFA: Grounding = { supplier: { entityId: "10", nameDisplay: "Alfa SRL", alternatives: [] } } as unknown as Grounding;
      const alone = network(await runSpec(q, since({ block: "network", measure: "value", dim: "supplier", filters: { supplierId: 10 } }), ALFA));
      expect([alone.own, alone.lists.all.value, alone.lists.all.joint, alone.lists.all.count]).toEqual([true, 131000, 0, 3]);
      // Around the institution nothing changes but the firm's share of its winnings, own numbers on both sides. With a
      // second contract won with Gama (80,000), Beta has 92,000 here of the 102,000 it won in all: alone 10,000
      // elsewhere, and these two contracts whole (its profile holds the two parts once the build writes them).
      await q`insert into marts.contract_transactions (contract_id,contract_no,authority_id,authority_name,supplier_id,supplier_name,county,cpv_code,closing_value,finalization_date,ca_notice_id,n_winners,contract_value_full) values
        (203,'C203',1,'Primaria Unu',11,'Beta SRL','Cluj','45233140-2',40000,'2024-10-01',903,2,80000),
        (203,'C203',1,'Primaria Unu',12,'Gama SRL','Cluj','45233140-2',40000,'2024-10-01',903,2,80000)`;
      await q`update marts.entity_profile set total_ron_split = 56000, joint_ron_part = 46000, joint_ron_full = 92000 where role = 'supplier' and entity_id = 11`;
      const buyer = network(await runSpec(q, since(around), BUYER));
      expect([buyer.own, buyer.lists.all.value, buyer.lists.all.count, buyer.lists.new.rows.map((r) => [r.value, r.count])]).toEqual([undefined, 223450, 8, [[46000, 2], [46000, 2]]]);
      expect(buyer.partners["11"]!.firmShare).toBeCloseTo(92000 / 102000, 6);
      expect(buyer.partners["10"]!.firmShare).toBeCloseTo(130000 / 131000, 6);
    }, { marts: [...ENGINE_MARTS_TABLES, "agg_pair_year", "agg_entity_month", "agg_entity_year", "agg_entity_kind_year", "agg_entity_kind_month", "agg_pair_kind_year"] });
    forgetJointRollup();
  });

  it("keeps a partner's group whatever the channel and the domain, which only choose who is listed", async () => {
    await withAskFixture(connection!.sql, "f4_relations", load, async (q) => {
      // „Toți” on one channel or in a period is answered from the records it bounds; its whole relation is part=network's
      // (network-facts.ts: runSpec with networkWhole), asked once the answer is drawn.
      const whole = { networkWhole: true } as const;
      const direct = network(await runSpec(q, { ...since(around), dataset: "da" }, BUYER, whole));
      expect([ids(direct, "new"), ids(direct, "continuing"), ids(direct, "gone")]).toEqual([[], ["10", "14"], ["13", "15"]]);
      // Epsilon's works of 2025 are its only records in „45”: it stays continuing (first record of the relation: 2023).
      const works = network(await runSpec(q, { ...since(around), filters: { ...around.filters, cpvTerm: "45" } }, WORKS));
      expect([ids(works, "new"), ids(works, "continuing"), ids(works, "gone")]).toEqual([["11", "12"], ["14"], []]);
      expect(works.lists.continuing.value).toBe(200);
      // A period applies to „Toți” only; the groups are of the whole selection without it.
      const yearSpec: AskSpec = { ...around, filters: { ...around.filters, yearFrom: 2024, yearTo: 2024 } };
      const year = network(await runSpec(q, yearSpec, BUYER, whole));
      expect([year.since, ids(year, "all"), ids(year, "new")]).toEqual([2024, ["10", "11", "12"], ["11", "12"]]);
      expect(year.lists.all.value).toBe(82000);
      // The bounded answers (S4 review): the same „Toți”, rows and totals, with no group, year or signal until the whole relation.
      for (const [name, spec, full] of [["directe", { ...since(around), dataset: "da" }, direct], ["2024", yearSpec, year]] as [string, AskSpec, NetworkData][]) {
        const bounded = network(await runSpec(q, spec, BUYER));
        expect([name, bounded.relation, bounded.lists.all]).toEqual([name, "pending", full.lists.all]);
        expect([name, bounded.lists.new.partners, bounded.streams, bounded.partners["10"]?.years]).toEqual([name, 0, undefined, []]);
        expect([name, bounded.partners["10"]?.county, bounded.partners["10"]?.employees]).toEqual([name, full.partners["10"]?.county, full.partners["10"]?.employees]);
        expect(full.relation).toBeUndefined();
      }
    });
  });

  it("fixes a group's partners for a watch, then answers and lists sources on them, the live group only a movement (S5)", async () => {
    await withAskFixture(connection!.sql, "f4_relations", load, async (q) => {
      // Activation (options.members network-group): the group's partners, ids ascending.
      const frozen = await runSpec(q, since(around, "continuing"), BUYER, { freezeGroup: true });
      if ("error" in frozen) throw new Error(frozen.error);
      expect(frozen.groupMembers).toEqual(["10", "14"]);
      // A check: Alfa stays, Zeta (gone today) was fixed too; the answer lists the fixed partners wherever their years put them.
      const fixed = { role: "supplier" as const, ids: ["10", "15"], frozen: 2, frozenAt: "2026-10-29T10:00:00Z" };
      const run = await runSpec(q, since(around, "continuing"), BUYER, { fixedMembers: fixed });
      if ("error" in run) throw new Error(run.error);
      const d = network(run);
      expect([ids(d, "continuing"), ids(d, "all"), ids(d, "new"), d.members]).toEqual([["10", "15"], [], [], { list: "continuing", frozen: 2, frozenAt: fixed.frozenAt }]);
      expect(d.lists.continuing.value).toBe(130050);
      expect(run.movement).toEqual({ part: "continuing", members: 2, stayed: 1, live: 2 });
      // The sources are the fixed partners' records in the selection, from every year (answer = sources).
      const sources = await runRows(q, since(around, "continuing"), BUYER, 0, { limit: 100, fixedMembers: fixed });
      if ("error" in sources) throw new Error(sources.error);
      expect([sources.sourceTotal, Number(sources.sourceValue), sources.rows.map((r) => r.supplierId).sort()]).toEqual([3, 130050, ["10", "10", "15"]]);
      expect(sources.scopeNotes.some((n) => n.includes("Partenerii sunt cei fixați la activarea urmăririi (2 parteneri)"))).toBe(true);
      // Never on „Toți”, nor with the other role's members.
      expect(await runSpec(q, since(around), BUYER, { fixedMembers: fixed })).toHaveProperty("error");
      expect(await runSpec(q, since(around, "continuing"), BUYER, { fixedMembers: { ...fixed, role: "authority" } })).toHaveProperty("error");
      // A group whose fixed partners have no record left is an empty group, not a missing relation.
      const gone = network(await runSpec(q, since(around, "new"), BUYER, { fixedMembers: { ...fixed, ids: ["999"] } }));
      expect([gone.lists.new.partners, gone.members?.frozen]).toEqual([0, 2]);
    });
  });

  it("leaves a partner out of every group and total, and selects the partners with a signal on their relation", async () => {
    await withAskFixture(connection!.sql, "f4_relations", load, async (q) => {
      const out = network(await runSpec(q, { ...since(around), population: withExclusion(undefined, { field: "supplier", value: "10", label: "Alfa SRL" }) }, BUYER));
      expect([ids(out, "all"), ids(out, "continuing"), out.lists.all.value]).toEqual([["11", "12", "13", "14", "15"], ["14"], 13450]);
      const flagged = network(await runSpec(q, { ...since(around), network: { since: 2024, signals: true } }, BUYER));
      expect([ids(flagged, "all"), ids(flagged, "new"), ids(flagged, "continuing"), ids(flagged, "gone")]).toEqual([["11", "13", "14"], ["11"], ["14"], ["13"]]);
      expect(flagged.lists.all.value).toBe(7400);
      // The firm's seat against the institution's county: Beta (Iași) only; Delta abroad.
      const other = network(await runSpec(q, { ...since(around), filters: { ...around.filters, firmSeat: "other" } }, BUYER));
      expect(ids(other, "all")).toEqual(["11"]);
      const abroad = network(await runSpec(q, { ...since(around), filters: { ...around.filters, firmSeat: "abroad" } }, BUYER));
      expect(ids(abroad, "all")).toEqual(["13"]);
      // A Romanian firm nobody knows the seat of is in neither, and the answer says how many (final network §3.4).
      expect(other.unknownSeat).toBeUndefined();
      await q`update marts.entity_profile set seat_county = null where entity_id = 15 and role = 'supplier'`;
      const unknown = network(await runSpec(q, { ...since(around), filters: { ...around.filters, firmSeat: "same" } }, BUYER));
      expect([ids(unknown, "all"), unknown.unknownSeat]).toEqual([["10", "12", "14"], 1]);
      // A group counts the whole relation's records (Zeta, gone, still there); „Toți” in 2024 does not reach its 2019 record.
      expect(network(await runSpec(q, { ...since(around, "gone"), filters: { ...around.filters, firmSeat: "same" } }, BUYER)).unknownSeat).toBe(1);
      const year = network(await runSpec(q, { ...around, filters: { ...around.filters, firmSeat: "same", yearFrom: 2024, yearTo: 2024 } }, BUYER, { networkWhole: true }));
      expect(year.unknownSeat).toBeUndefined();
      expect(network(await runSpec(q, { ...since(around), filters: { ...around.filters, firmSeat: "abroad" } }, BUYER)).unknownSeat).toBeUndefined();
    });
  });

  it("lists the records of a group, of „Cu semnale” and of a row as their sources and CSV (answer = sources = CSV)", async () => {
    await withAskFixture(connection!.sql, "f4_relations", load, async (q) => {
      const cases: [string, AskSpec][] = [
        ["toți", since(around)], ["noi", since(around, "new")], ["continuă", since(around, "continuing")], ["nu mai apar", since(around, "gone")],
        ["cu semnale", { ...around, network: { since: 2024, signals: true } }], ["noi cu semnale", { ...around, network: { since: 2024, partners: "new", signals: true } }],
        ["noi, directe", { ...since(around, "new"), dataset: "da" }], ["alt județ", { ...since(around), filters: { ...around.filters, firmSeat: "other" } }],
      ];
      for (const [name, spec] of cases) {
        const d = network(await runSpec(q, spec, BUYER));
        const own = d.lists[d.list];
        const rows = await drawer(q, spec);
        // The answer divides the institution's money between the firms listed (C202: 6,000 each); its records are the
        // contracts, each once at its whole value (12,000), also when only one of its winners is listed (a signal, a seat).
        const recorded = own.joint > 0 ? own.value - own.joint + 12000 : own.value;
        expect([name, rows.sourceTotal, Number(rows.sourceValue)]).toEqual([name, own.count, recorded]);
        expect([name, Number(sumDecimalStrings(rows.rows.map((r) => r.valueExact)))]).toEqual([name, recorded]);
        expect([name, evidenceCsv(rows.rows).trim().split("\n").length]).toEqual([name, own.count + 1]);
        // A row's records: its own, in the selection (a group has no period: the whole relation's). A firm's row is its
        // estimated share of the institution's money; its records show each contract at its whole value (C202: 12,000).
        for (const row of own.rows) {
          const mine = await drawer(q, spec, { role: "supplier", entityIds: [row.entityId] });
          expect([name, row.entityId, mine.sourceTotal, Number(mine.sourceValue)]).toEqual([name, row.entityId, row.count, row.joint > 0 ? row.value - row.joint + 12000 : row.value]);
        }
      }
      const group = await drawer(q, since(around, "new"));
      expect(group.scopeNotes.join(" ")).toMatch(/Grupa „Noi” față de 2024/);
    });
  });

  it("answers an old link without the network's key with the partners and figures of before network-2 (14 rows, by value)", async () => {
    await withAskFixture(connection!.sql, "f4_relations", load, async (q) => {
      const d = network(await runSpec(q, around, BUYER));
      // The query of before network-2: the partners of the selection, by value, the first 14.
      const before = await q`
        select d.supplier_id::text id, sum(d.closing_value)::float8 v, count(*)::int n
        from (select authority_id, supplier_id, closing_value, 'da' src from marts.da_transactions union all
              select authority_id, supplier_id, closing_value, 'contracts' from marts.contract_transactions) d
        where d.closing_value > 0 and (d.src = 'contracts' or d.closing_value <= 2000000) and d.authority_id = 1 and d.supplier_id is not null
        group by 1 order by 2 desc, 1 limit 14` as unknown as { id: string; v: number; n: number }[];
      expect(d.lists.all.rows.slice(0, 14).map((r) => ({ id: r.entityId, v: r.value, n: r.count }))).toEqual(before);
      // The archive's last complete year: the fixture's coverage says none, so the year before its last (2025).
      expect(d.since).toBe(2024);
      // A year the archive has not completed is refused, never counted.
      const late = await runSpec(q, { ...around, network: { partners: "new", since: 2026 } }, BUYER);
      expect(late).toMatchObject({ error: "Anul 2026 nu e încheiat în date. Alege 2024 sau un an mai vechi." });
    });
  });

  it("draws the flow two CPV digits below the domain, with its shared contracts, and the sources of its seat and exclusions", async () => {
    await withAskFixture(connection!.sql, "f4_relations", load, async (q) => {
      const sankey: AskSpec = { block: "sankey", measure: "value", dim: "authority", filters: { authorityId: 1 } };
      const all = flow(await runSpec(q, sankey, BUYER));
      expect([all.stemLen, all.domains.map((d) => d.code)]).toEqual([2, ["33", "45", "30"]]);
      // The contract of two winners is one record of the institution and of its domain, and one of each of its firms.
      expect(all.totals).toEqual({ value: 143450, count: 7, partners: 6, domains: 3 });
      expect([all.domains.find((d) => d.code === "45")?.count, all.partners.filter((p) => p.joint > 0).map((p) => p.count)]).toEqual([2, [1, 1]]);
      expect(all.streams?.contracts).toEqual({ value: 12000, count: 1 });
      const beta = all.partners.find((p) => p.entityId === "11");
      expect([all.joint, all.own, beta?.with, beta?.withIds]).toEqual([12000, undefined, ["Gama SRL"], ["12"]]);
      expect(all.partners.find((p) => p.entityId === "14")).toMatchObject({ count: 2, domains: 2 });
      const works = flow(await runSpec(q, { ...sankey, filters: { ...sankey.filters, cpvTerm: "45" } }, WORKS));
      expect([works.stemLen, works.domains.map((d) => [d.code, d.count, d.single ?? null]), works.totals]).toEqual([4, [["4523", 1, "contracts"], ["4500", 1, "da"]], { value: 12200, count: 2, partners: 3, domains: 2 }]);
      for (const [name, spec] of [
        ["seat", { ...sankey, filters: { ...sankey.filters, firmSeat: "same" } }],
        ["exclusion", { ...sankey, population: withExclusion(undefined, { field: "cpv", value: "33", label: "Medicale" }) }],
        ["firm out", { ...sankey, population: withExclusion(undefined, { field: "supplier", value: "10", label: "Alfa SRL" }) }],
      ] as [string, AskSpec][]) {
        const d = flow(await runSpec(q, spec, BUYER));
        const rows = await drawer(q, spec);
        // As the network's: the flow holds the listed firms' shares, its records the contracts at their whole value.
        expect([name, rows.sourceTotal, Number(rows.sourceValue)]).toEqual([name, d.totals.count, d.joint > 0 ? d.totals.value - d.joint + 12000 : d.totals.value]);
      }
    });
  });
});
