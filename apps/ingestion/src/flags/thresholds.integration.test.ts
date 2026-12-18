import { afterAll, describe, expect, it } from "vitest";
import { createDb, type DbSql } from "@seap/db";
import { DA_CEILING_SEED_ROWS } from "@seap/domain";
import { daSlicingSelectSql } from "./radiografie.js";
import { confirmedSingleBidAwardsSql, noCompetitionAwardsSql } from "./competition.js";
import { daThresholdDateSql, daThresholdKeySql } from "./thresholds.js";

/** SELECT-only fixtures. No inserts, schema changes, or derived-data rebuilds. */
const { sql } = createDb();
afterAll(() => sql.end());
const limits = { minValue: 1_000_000, maxValue: 1_000_000_000, severityReference: 10_000_000 };
const thresholds = (q: DbSql) => q`select * from jsonb_to_recordset(${JSON.stringify(DA_CEILING_SEED_ROWS.map((r) => ({
  key: r.key, valid_from: `${r.validFrom}T00:00:00Z`, valid_to: r.validTo ? `${r.validTo}T00:00:00Z` : null, value_num: r.valueNum,
})))}::jsonb) as r(key text, valid_from timestamptz, valid_to timestamptz, value_num numeric)`;

describe("threshold and competition SQL (read-only fixtures)", () => {
  it("uses initiation-date proxy, Romanian civil dates and explicit types, leaving unknown unclassified", async () => {
    await sql.begin("read only", async (tx) => {
      const q = tx as unknown as DbSql;
      const cases = [
        { id: 1, cpv: "45000000-7", typ: null, publication: "2022-09-09T12:00:00Z", finalization: "2022-09-11T12:00:00Z" },
        { id: 2, cpv: "44110000-4", typ: "Lucrari", publication: "2022-09-10T12:00:00Z", finalization: "2022-09-11T12:00:00Z" },
        { id: 3, cpv: null, typ: null, publication: null, finalization: "2022-09-10T12:00:00Z" },
        { id: 4, cpv: "45000000-7", typ: "Unknown", publication: null, finalization: "2022-09-10T12:00:00Z" },
        { id: 5, cpv: "45000000-7", typ: null, publication: "2022-09-09T21:00:00Z", finalization: "2022-09-10T12:00:00Z" },
        { id: 6, cpv: "03111800-9", typ: null, publication: null, finalization: "2016-05-25T12:00:00Z" },
      ];
      const date = daThresholdDateSql(q, q`d.publication`, q`d.finalization`);
      const key = daThresholdKeySql(q, q`d.cpv`, q`d.typ`);
      const rows = await q`
        with th as (${thresholds(q)}), d as (
          select * from jsonb_to_recordset(${JSON.stringify(cases)}::jsonb)
            as r(id int, cpv text, typ text, publication timestamptz, finalization timestamptz)
        ) select d.id, th.value_num::text ceiling from d
          left join th on th.key = ${key} and (th.valid_from at time zone 'UTC')::date <= ${date}
            and (th.valid_to is null or (th.valid_to at time zone 'UTC')::date > ${date})
        order by d.id
      `;
      expect(rows.map((r) => r["ceiling"])).toEqual(["450200", "900400", null, null, "900400", null]);
    });
  });

  it("uses the largest applicable window ceiling and excludes wrong types, unknowns and above-ceiling purchases", async () => {
    await sql.begin("read only", async (tx) => {
      const q = tx as unknown as DbSql;
      let id = 0;
      const fixtures: Record<string, unknown>[] = [];
      const add = (supplier: number, dates: string[], value: number, cpv = "03111800-9", typ: string | null = null) => {
        for (const d of dates) fixtures.push({ sicap_da_id: ++id, authority_id: 1, supplier_id: supplier,
          supplier_name: `Supplier ${supplier}`, cpv_code: cpv, cpv_name: "Fixture", acquisition_type: typ,
          publication_date: `${d}T10:00:00Z`, finalization_date: `${d} 12:00`, closing_value: value, value_suspect: false });
      };
      const crossEra = ["2022-09-01", "2022-09-05", "2022-09-11"];
      add(10, crossEra, 100_000); // 300k exceeds the higher 270120 ceiling.
      add(11, crossEra, 80_000); // 240k must NOT be compared with September 1's lower ceiling.
      const old = ["2020-01-01", "2020-01-02", "2020-01-03"];
      add(12, old, 100_000, "45000000-7"); // Works: 300k <450200, not goods ceiling135060.
      add(13, old, 200_000, "45000000-7"); // Works:600k >450200.
      add(14, old, 50_000, "00000000-0"); // Unknown CPV and no explicit type.
      add(15, old, 50_000, "03111800-9", "Unsupported");
      add(16, old.slice(0, 2), 60_000); add(16, old.slice(2), 140_000); // Third purchase is already over its ceiling.
      add(17, old.slice(0, 2), 60_000); add(17, old.slice(2), 60_000, "03111800-9", "Lucrari"); // Do not mix types.
      add(18, ["2018-06-01", "2018-06-02", "2018-06-03"], 44_200); //132600 >132519 before June4.
      const rows = await q`
        with fixtures as (
          select * from jsonb_to_recordset(${JSON.stringify(fixtures)}::jsonb) as r(
            sicap_da_id bigint, authority_id bigint, supplier_id bigint, supplier_name text, cpv_code text,
            cpv_name text, acquisition_type text, publication_date text, finalization_date text,
            closing_value numeric, value_suspect boolean, award_notice_id bigint)
        ), acquisitions as (
          select sicap_da_id, cpv_code, acquisition_type, publication_date::timestamptz publication_date,
            (finalization_date || '+00')::timestamptz finalization_date from fixtures
        ), thresholds as (${thresholds(q)})
        select * from (${daSlicingSelectSql(q, { transactions: q`fixtures`, acquisitions: q`acquisitions`, thresholds: q`thresholds` })}) slices
      `;
      const bySupplier = new Map(rows.map((r) => [String(r["supplier_id"]), r]));
      expect([...bySupplier.keys()].sort()).toEqual(["10", "13", "18"]);
      expect(String(bySupplier.get("10")?.["ceiling"])).toBe("270120");
      expect(String(bySupplier.get("10")?.["sum_window"])).toBe("300000");
      expect(String(bySupplier.get("13")?.["ceiling"])).toBe("450200");
      expect(String(bySupplier.get("18")?.["ceiling"])).toBe("132519");
    });
  });

  const singleBid = (q: DbSql, awards: Record<string, unknown>[], contracts: Record<string, unknown>[], competition: Record<string, unknown>[]) => q`
    with awards as (select * from jsonb_to_recordset(${JSON.stringify(awards)}::jsonb) as r(
      id bigint, ca_notice_id bigint, state_date timestamptz, procedure_type text, ron_contract_value numeric,
      cpv_code text, lowest_offer_value numeric, highest_offer_value numeric, authority_entity_id bigint, notice_no text)),
    contracts as (select * from jsonb_to_recordset(${JSON.stringify(contracts)}::jsonb) as r(
      id bigint, raw_id bigint, ca_notice_id bigint, ca_notice_contract_id bigint, contract_no text, title text,
      source_contract_type int, contract_type_raw_id bigint, amount_status text, amount_raw_id bigint,
      value_ron numeric, currency text, contract_value numeric, contract_date timestamptz)),
    competition as (select * from jsonb_to_recordset(${JSON.stringify(competition)}::jsonb) as r(
      contract_id bigint, ted_lot_result_id bigint, match_score real, tenders_received int, is_single_bidder boolean))
    select * from (${confirmedSingleBidAwardsSql(q, limits, { awards: q`awards`, contracts: q`contracts`, competition: q`competition` })}) single_bid
  `;
  /** Contract without an archived SEAP type or money audit: legacy title rules and RON currency. */
  const legacyContract = (id: number, notice: number, value: number | null = 500_000, title = "Contract de lucrari"): Record<string, unknown> => ({
    id, raw_id: id, ca_notice_id: notice, ca_notice_contract_id: id + 1000, contract_no: `C${id}`, title,
    source_contract_type: null, contract_type_raw_id: null, amount_status: null, amount_raw_id: null,
    value_ron: null, currency: value === null ? null : "RON", contract_value: value });

  it("does not infer a single tender from equal prices, unknown counts, invalid counts or weak matches", async () => {
    await sql.begin("read only", async (tx) => {
      const q = tx as unknown as DbSql;
      const counts = [1, 2, null, 1, 0, 1, 1];
      const awards = counts.map((_, i) => ({ id: i + 1, ca_notice_id: i + 100,
        state_date: "2026-01-01T00:00:00Z", procedure_type: "Licitatie deschisa",
        ron_contract_value: 2_000_000, cpv_code: "45000000-7", lowest_offer_value: 2_000_000, highest_offer_value: 2_000_000 }));
      const contracts = awards.map((r) => legacyContract(r.id, r.ca_notice_id));
      contracts.push(legacyContract(8, 100)); // Additional unknown lot in first notice.
      const competition = counts.map((n, i) => ({ contract_id: i + 1, ted_lot_result_id: i + 500,
        match_score: i === 3 ? 0.85 : i === 6 ? 0.9 : 0.95, tenders_received: n, is_single_bidder: i === 5 ? false : n === 1 }));
      const rows = await singleBid(q, awards, contracts, competition);
      expect(rows.map((r) => String(r["id"])).sort()).toEqual(["1", "7"]);
      const evidence = rows.find((r) => String(r["id"]) === "1")!["evidence"] as { confirmed_contract_count: number; value_scope: string; value: number; notice_value: number; contracts: { contract_id: string }[] };
      expect(evidence.confirmed_contract_count).toBe(1);
      expect(evidence.value_scope).toBe("notice");
      expect(evidence.value).toBe(2_000_000);
      expect(evidence.notice_value).toBe(2_000_000);
      expect(evidence.contracts.map((c) => c.contract_id)).toEqual(["1001"]);
    });
  });

  // Audit F23: SEAP's award list carries 0 for about one notice in six. A 0 or
  // missing notice value is unknown, not "below 1 million"; it falls back to
  // the cited contracts/call-offs, never to framework ceilings or addenda.
  it("treats a 0 or missing notice value as unknown and falls back to cited contracts, not ceilings", async () => {
    await sql.begin("read only", async (tx) => {
      const q = tx as unknown as DbSql;
      const notice = (id: number, value: number | null) => ({ id, ca_notice_id: id + 100, state_date: "2026-01-01T00:00:00Z",
        procedure_type: "Licitatie deschisa", ron_contract_value: value, cpv_code: "45000000-7",
        lowest_offer_value: null, highest_offer_value: null });
      const typed = (id: number, award: number, type: number, value: number | null, title = "Contract") => ({
        ...legacyContract(id, award + 100, value, title), source_contract_type: type, contract_type_raw_id: id,
        amount_status: value === null ? "missing_value" : "ron", amount_raw_id: id, value_ron: value,
        currency: "RON", contract_value: value });
      const awards = [notice(11, 0), notice(12, 0), notice(13, null), notice(14, 0), notice(15, 9_263_922.09),
        notice(16, 0), notice(17, 0), notice(18, 0), notice(19, 500_000)];
      const contracts: Record<string, unknown>[] = [
        typed(21, 11, 1, 1_500_000), // Identified contract: the notice becomes evaluable.
        typed(22, 12, 2, 606_640_000, "Acord-cadru"), // Ceiling only: stays unevaluated.
        legacyContract(23, 113, 600_000), legacyContract(24, 113, 500_000, "Contract subsecvent nr. 2"),
        legacyContract(25, 113, 50_000_000, "Acord – cadru servicii"), // Cited, never the fallback.
        typed(26, 14, 1, 900_000), // Below the floor.
        typed(27, 15, 1, 22_551_839), // Positive notice value is kept; the excess is recorded.
        typed(28, 16, 1, 1_200_000), typed(29, 16, 1, null), // Unknown RON value counted, not guessed.
        legacyContract(30, 117, 1_200_000, "Act aditional nr. 1"), // An addendum is not a new order.
        typed(31, 18, 1, 1_500_000_000), // Above the plausibility cap.
        typed(32, 19, 1, 5_000_000), // A positive notice value is the source value, even when smaller.
      ];
      const competition = contracts.map((c, i) => ({ contract_id: c["id"], ted_lot_result_id: 900 + i,
        match_score: 0.95, tenders_received: 1, is_single_bidder: true }));
      const rows = await singleBid(q, awards, contracts, competition);
      const byId = new Map(rows.map((r) => [String(r["id"]), r]));
      expect([...byId.keys()].sort()).toEqual(["11", "13", "15", "16"]);
      const ev = (id: string) => byId.get(id)!["evidence"] as Record<string, unknown>;
      expect(ev("11")).toMatchObject({ value: 1_500_000, value_scope: "confirmed_contracts", notice_value: 0,
        cited_contracts_value: 1_500_000, cited_reportable_value: 1_500_000, cited_unknown_value_count: 0 });
      expect(Number(byId.get("11")!["severity"])).toBeCloseTo(0.15);
      expect(ev("13")).toMatchObject({ value: 1_100_000, value_scope: "confirmed_contracts", notice_value: null,
        cited_contracts_value: 51_100_000, cited_reportable_value: 1_100_000, confirmed_contract_count: 3 });
      expect(ev("15")).toMatchObject({ value: 9_263_922.09, value_scope: "notice", notice_value: 9_263_922.09,
        cited_contracts_value: 22_551_839 });
      expect(ev("16")).toMatchObject({ value: 1_200_000, value_scope: "confirmed_contracts",
        cited_contracts_value: 1_200_000, cited_unknown_value_count: 1 });
      // Audit F14: the evidence records what the notice holds.
      expect(ev("11")["notice_contracts"]).toBe("contract");
      expect(ev("13")["notice_contracts"]).toBe("mixed");
    });
  });

  const noCompetition = (q: DbSql, awards: Record<string, unknown>[], contracts: Record<string, unknown>[]) => q`
    with awards as (select * from jsonb_to_recordset(${JSON.stringify(awards)}::jsonb) as r(
      id bigint, ca_notice_id bigint, state_date timestamptz, procedure_type text, ron_contract_value numeric, cpv_code text,
      authority_entity_id bigint, notice_no text)),
    contracts as (select * from jsonb_to_recordset(${JSON.stringify(contracts)}::jsonb) as r(
      id bigint, raw_id bigint, ca_notice_id bigint, ca_notice_contract_id bigint, contract_no text, title text,
      source_contract_type int, contract_type_raw_id bigint, amount_status text, amount_raw_id bigint,
      value_ron numeric, currency text, contract_value numeric, contract_date timestamptz))
    select * from (${noCompetitionAwardsSql(q, limits, { awards: q`awards`, contracts: q`contracts` })}) no_competition
  `;

  // Audit F14 (option A): award_no_competition stays one signal per published
  // notice. A framework and its call-off under separate notices are two signals
  // at the same value and severity; each records what its notice holds, by the
  // shared contract classification (SEAP type, else the legacy title rule).
  it("keeps one negotiated-procedure signal per notice and records what the notice holds", async () => {
    await sql.begin("read only", async (tx) => {
      const q = tx as unknown as DbSql;
      const notice = (id: number, value: number, procedure = "Negociere fara publicare prealabila") => ({ id, ca_notice_id: id + 100,
        state_date: "2022-12-26T10:00:00Z", procedure_type: procedure, ron_contract_value: value, cpv_code: "35000000-4" });
      const typed = (id: number, award: number, type: number, title: string) => ({
        ...legacyContract(id, award + 100, 1_000, title), source_contract_type: type, contract_type_raw_id: id });
      const awards = [notice(1, 454_992_000), notice(2, 454_992_000), notice(3, 2_000_000), notice(4, 3_000_000),
        notice(5, 2_000_000), notice(6, 500_000), notice(7, 2_000_000, "Licitatie deschisa"), notice(8, 5_000_000)];
      const contracts = [
        typed(11, 1, 2, "Acord cadru"), // ceiling only
        typed(12, 2, 3, "Contract subsecvent nr.1/2022 la Acordul cadru"), // its call-off, own notice
        typed(13, 3, 1, "Contract de furnizare"),
        typed(14, 4, 1, "Contract de furnizare"), typed(15, 4, 2, "Acord-cadru"), // several kinds
        // notice 5 publishes no contract
        typed(16, 6, 1, "Contract"), // below the floor
        typed(17, 7, 1, "Contract"), // another procedure
        legacyContract(18, 108, 5_000_000, "Acord – cadru servicii"), // no SEAP type: title rule
      ];
      const rows = await noCompetition(q, awards, contracts);
      const byId = new Map(rows.map((r) => [String(r["id"]), r]));
      expect([...byId.keys()].sort()).toEqual(["1", "2", "3", "4", "5", "8"]);
      const held = Object.fromEntries([...byId].map(([id, r]) => [id, (r["evidence"] as Record<string, unknown>)["notice_contracts"]]));
      expect(held).toEqual({ "1": "framework", "2": "calloff", "3": "contract", "4": "mixed", "5": "none", "8": "framework" });
      // The ceiling-only notice keeps its signal, value and severity.
      expect(byId.get("1")!["evidence"]).toMatchObject({ value: 454_992_000, procedure: "Negociere fara publicare prealabila" });
      expect(Number(byId.get("1")!["severity"])).toBe(1);
      expect(Number(byId.get("2")!["severity"])).toBe(1);
    });
  });

  // Owner decision of 21 October 2026 (rf-2026.15). SEAP republishes an award
  // notice under the same number when it adds call-offs (new caNoticeId, new
  // contract ids, new state date; e.g. CAN1042407: 10.07 and 25.09.2026, first
  // contract 15.06.2021). The versions of one notice give one appearance, on the
  // latest version meeting the rule, dated by the first plausible contract
  // across all versions; without one, by the first version.
  it("counts an award notice once across its SEAP versions and dates it by its first contract", async () => {
    await sql.begin("read only", async (tx) => {
      const q = tx as unknown as DbSql;
      const version = (id: number, authority: number | null, no: string, stateDate: string, value = 2_000_000, procedure = "Negociere fara publicare prealabila") => ({
        id, ca_notice_id: id + 100, state_date: stateDate, procedure_type: procedure, ron_contract_value: value, cpv_code: "35000000-4",
        authority_entity_id: authority, notice_no: no });
      const dated = (id: number, award: number, date: string, title = "Contract de furnizare"): Record<string, unknown> => ({
        ...legacyContract(id, award + 100, 1_000, title), contract_date: date });
      const awards = [
        version(1, 7, "CAN1042407", "2026-07-10T12:00:04Z"), version(2, 7, "CAN1042407", "2026-09-25T10:07:13Z"),
        version(3, 8, "CAN1042407", "2023-03-01T10:00:00Z"), // same number, another authority: another notice
        version(4, 9, "CAN2", "2019-12-31T23:30:00Z"), version(5, 9, "CAN2", "2022-05-05T10:00:00Z"), // no contracts
        version(6, 10, "CAN3", "2024-01-01T10:00:00Z"), version(7, 10, "CAN3", "2025-01-01T10:00:00Z", 50_000), // latest under the floor
        version(8, null, "CAN4", "2024-02-01T10:00:00Z"), version(9, null, "CAN4", "2024-03-01T10:00:00Z"), // no authority: not grouped
      ];
      const contracts = [
        dated(11, 1, "2021-06-14T21:00:00Z"), // 15.06.2021 in Bucharest
        dated(12, 2, "2021-06-14T21:00:00Z"), dated(13, 2, "2026-09-19T21:00:00Z", "Contract subsecvent nr. 7"),
        dated(14, 2, "2000-01-19T22:00:00Z"), // implausible source date: never the period
        dated(15, 3, "2022-12-31T22:00:00Z"), // 01.01.2023 in Bucharest, not 2022
        dated(16, 4, "2000-01-19T22:00:00Z"), // only an implausible date: falls back to the first version
        dated(17, 7, "2023-12-19T22:00:00Z"), // a version that does not meet the rule still dates the notice
        dated(18, 8, "2024-01-15T10:00:00Z"), dated(19, 9, "2024-02-15T10:00:00Z"),
      ];
      const rows = await noCompetition(q, awards, contracts);
      const byId = new Map(rows.map((r) => [String(r["id"]), r]));
      // Before rf-2026.15: nine appearances, CAN1042407 twice under 2026.
      expect([...byId.keys()].sort()).toEqual(["2", "3", "5", "6", "8", "9"]);
      const ev = (id: string) => byId.get(id)!["evidence"] as Record<string, unknown>;
      expect(byId.get("2")!["period"]).toBe("2021");
      expect(ev("2")).toMatchObject({ period_source: "first_contract", first_contract_date: "2021-06-15",
        first_version_date: "2026-07-10", version_date: "2026-09-25", notice_versions: 2, value: 2_000_000 });
      expect(byId.get("3")!["period"]).toBe("2023");
      expect(ev("3")).toMatchObject({ period_source: "first_contract", first_contract_date: "2023-01-01", notice_versions: 1 });
      expect(byId.get("5")!["period"]).toBe("2020");
      expect(ev("5")).toMatchObject({ period_source: "notice_version", first_contract_date: null,
        first_version_date: "2020-01-01", version_date: "2022-05-05", notice_versions: 2 });
      expect(byId.get("6")!["period"]).toBe("2023");
      expect(ev("6")).toMatchObject({ period_source: "first_contract", first_contract_date: "2023-12-20", notice_versions: 2 });
      expect([byId.get("8")!["period"], byId.get("9")!["period"]]).toEqual(["2024", "2024"]);
      expect(ev("9")).toMatchObject({ notice_versions: 1, first_contract_date: "2024-02-15" });
      expect(rows.every((r) => r["flag_code"] === "award_no_competition" && r["subject_type"] === "award")).toBe(true);

      // award_single_bid follows the same rule.
      const open = awards.slice(0, 2).map((a) => ({ ...a, procedure_type: "Licitatie deschisa" }));
      const cited = contracts.filter((c) => [11, 12].includes(Number(c["id"])));
      const single = await singleBid(q, open, cited, cited.map((c, i) => ({ contract_id: c["id"], ted_lot_result_id: 700 + i,
        match_score: 0.95, tenders_received: 1, is_single_bidder: true })));
      expect(single.map((r) => [String(r["id"]), r["period"]])).toEqual([["2", "2021"]]);
      expect(single[0]!["evidence"]).toMatchObject({ period_source: "first_contract", first_contract_date: "2021-06-15",
        version_date: "2026-09-25", notice_versions: 2, confirmed_contract_count: 1 });
    });
  });
});
