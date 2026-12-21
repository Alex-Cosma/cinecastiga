import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type DbSql } from "@seap/db";
import { approveDaValueProposals, daValueReviewList, daValueWaiting, decideDaValue, validSource } from "./da-value-admin";

// Owner, 21 December 2026 (migration 0132): a direct acquisition leaves the totals only by an administrator's decision,
// with the kind of evidence and a written reason; the list shows the last run's review beside the decisions as they stand.
const url = process.env.TEST_DATABASE_URL;
if (url && !/^seap_test_[a-z0-9_]+$/i.test(new URL(url).pathname.slice(1))) throw new Error("Value decision fixtures require a dedicated seap_test_* database");

const authority = "991290001", supplier = "991290002";
const BIG = "991290011", NOTICE = "-991290012", SMALL = "991290013", TWIN = "-991290014";

describe.skipIf(!url)("an administrator's decisions on the value of a direct acquisition (isolated PostgreSQL)", () => {
  let sql: DbSql;
  const clean = async () => {
    await sql`delete from app.da_value_decisions where sicap_da_id in (${BIG},${NOTICE},${SMALL},${TWIN})`;
    await sql`delete from marts.da_value_review where sicap_da_id in (${BIG},${NOTICE},${SMALL},${TWIN})`;
    await sql`delete from core.direct_acquisitions where sicap_da_id in (${BIG},${NOTICE},${SMALL},${TWIN})`;
    await sql`delete from core.entities where id in (${authority},${supplier})`;
  };
  beforeAll(async () => {
    sql = createDb(url).sql;
    await clean();
    await sql`insert into core.entities(id,name_display,name_normalized,cui_valid,country_code) values
      (${authority},'Școala Exemplu','scoala exemplu',false,'RO'),(${supplier},'Firma Exemplu','firma exemplu',false,'RO')`;
    await sql`insert into core.direct_acquisitions(sicap_da_id,da_code,authority_entity_id,supplier_entity_id,closing_value,estimated_value_ron,finalization_date,publication_date,state,award_notice_id,contract_object) values
      (${BIG},'DA1',${authority},${supplier},3000000,3000,'2025-03-01T09:00:00Z','2025-03-01T09:00:00Z','Oferta acceptata',null,null),
      (${NOTICE},'DAN991290012',${authority},${supplier},289000269,null,null,'2025-10-08T09:00:00Z','Publicat',991290012,'Servicii de asistență'),
      (${SMALL},'DA3',${authority},${supplier},900,900,'2025-04-01T09:00:00Z','2025-04-01T09:00:00Z','Oferta acceptata',null,null),
      (${TWIN},'DAN991290014',${authority},${supplier},289269,null,null,'2025-12-04T09:00:00Z','Publicat',991290014,'Servicii de asistență')`;
    // The last run's review: the two above 2,000,000 lei, the notice with its republication.
    await sql`insert into marts.da_value_review(sicap_da_id,value_ron,held,pair_n,pair_max,authority_best_year,supplier_best_turnover,estimate_ron,twin_da_id,twin_factor,first_seen_at) values
      (${BIG},3000000,false,2,289269,290169,null,3000,null,null,'epoch'),
      (${NOTICE},289000269,false,2,289269,290169,null,null,${TWIN},1000,now())`;
  });
  afterAll(async () => { if (sql) { await clean(); await sql.end(); } });
  const mine = async () => (await daValueReviewList(sql)).rows.filter((r) => [BIG, NOTICE, SMALL, TWIN].includes(r.id));

  it("lists the reviewed acquisitions with their evidence, the largest first", async () => {
    const rows = await mine();
    expect(rows.map((r) => r.id)).toEqual([NOTICE, BIG]);
    expect(rows[0]).toMatchObject({ offline: true, code: "DAN991290012", title: "Servicii de asistență", date: "2025-10-08", valueRon: "289000269", authority: "Școala Exemplu",
      supplier: "Firma Exemplu", reviewed: true, pairN: 2, pairMax: "289269", authorityBestYear: "290169", supplierBestTurnover: null, estimate: null,
      twin: { id: TWIN, factor: 1000, valueRon: "289269" }, correction: null, isNew: true, proposal: null, decision: null, reason: null, pending: false });
    expect(rows[1]).toMatchObject({ offline: false, date: "2025-03-01", estimate: "3000", twin: null, isNew: false });
  });

  it("takes an acquisition out only with the kind of evidence and a written reason", async () => {
    expect(await decideDaValue(NOTICE, { decision: "exclude", reason: "republished", note: " " }, "admin", sql)).toBe(false);
    expect(await decideDaValue(NOTICE, { decision: "exclude", reason: "altceva", note: "Motiv." }, "admin", sql)).toBe(false);
    expect(await decideDaValue(NOTICE, { decision: "exclude", reason: "republished", note: "Motiv.", evidenceId: "991299999" }, "admin", sql)).toBe(false);
    expect(await decideDaValue(NOTICE, { decision: "exclude", reason: "republished", note: "Motiv.", sourceUrl: "http://exemplu.ro" }, "admin", sql)).toBe(false);
    expect(await decideDaValue("991299999", { decision: "exclude", reason: "aberrant", note: "Motiv." }, "admin", sql)).toBe(false);
    expect(await decideDaValue(NOTICE, { decision: "exclude", reason: "republished", note: "  Republicată la 289.269 lei.  ", evidenceId: TWIN, sourceUrl: "https://exemplu.ro/buget" }, "admin", sql)).toBe(true);
    const [row] = await mine();
    // Decided now; the last run has not applied it yet.
    expect(row).toMatchObject({ id: NOTICE, decision: "exclude", reason: "republished", note: "Republicată la 289.269 lei.", evidenceId: TWIN, sourceUrl: "https://exemplu.ro/buget", decidedBy: "admin", pending: true });
    expect(validSource("https://exemplu.ro/a")).toBe(true);
    expect(validSource("https://user:pw@exemplu.ro")).toBe(false);
    expect(validSource("javascript:alert(1)")).toBe(false);
  });

  it("records that one stays, and withdraws a decision", async () => {
    expect(await decideDaValue(BIG, { decision: "keep", note: "" }, "admin", sql)).toBe(true);
    expect((await mine()).find((r) => r.id === BIG)).toMatchObject({ decision: "keep", reason: null, decidedBy: "admin", pending: true });
    expect(await daValueWaiting(sql)).toBeGreaterThanOrEqual(0);
    // Withdrawn: without a proposal the row goes; a second withdrawal finds nothing.
    expect(await decideDaValue(BIG, { decision: "clear" }, "admin", sql)).toBe(true);
    expect(await decideDaValue(BIG, { decision: "clear" }, "admin", sql)).toBe(false);
    expect((await mine()).find((r) => r.id === BIG)).toMatchObject({ decision: null, pending: false });
  });

  it("turns a proposal into the decision as written, and keeps the proposal when the decision is withdrawn", async () => {
    await sql`insert into app.da_value_decisions(sicap_da_id,proposal,reason,note,proposed_by) values
      (${SMALL},'exclude','aberrant','Propunere de probă.','analiză')`;
    // An acquisition under 2,000,000 lei with a proposal is listed although the last run did not review it.
    expect((await mine()).find((r) => r.id === SMALL)).toMatchObject({ reviewed: false, proposal: "exclude", decision: null, reason: "aberrant", note: "Propunere de probă.", pending: false });
    expect(await approveDaValueProposals([SMALL, BIG, "not-an-id"], "admin", sql)).toBe(1);
    expect((await mine()).find((r) => r.id === SMALL)).toMatchObject({ proposal: "exclude", decision: "exclude", reason: "aberrant", decidedBy: "admin" });
    expect(await approveDaValueProposals([SMALL], "admin", sql)).toBe(0);
    expect(await decideDaValue(SMALL, { decision: "clear" }, "admin", sql)).toBe(true);
    expect((await mine()).find((r) => r.id === SMALL)).toMatchObject({ proposal: "exclude", decision: null, note: "Propunere de probă." });
    // Kept against the proposal: the proposal's words stay for the record.
    expect(await decideDaValue(SMALL, { decision: "keep", note: "" }, "admin", sql)).toBe(true);
    expect((await mine()).find((r) => r.id === SMALL)).toMatchObject({ proposal: "exclude", decision: "keep", note: "Propunere de probă." });
  });
});
