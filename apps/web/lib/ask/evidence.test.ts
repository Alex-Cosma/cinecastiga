import { describe, expect, it } from "vitest";
import type { DbSql } from "@seap/db";
import { runRows, runSpec, CONTRACT_CAP_CAVEAT, DA_PLAFOND_CAVEAT, DRILLABLE_BLOCKS, type DrillRow } from "./compile";
import { BLOCKS, type AskSpec } from "./spec";
import { evidenceCsv, evidenceLinks, formatEvidenceAmount, riskBucketScore, sumDecimalStrings, validateEvidenceScope } from "./evidence";
import { evidenceOptions } from "./evidence-request";
import type { Grounding } from "./ground";

const grounding: Grounding = { authority: { entityId: "123", nameDisplay: "Spitalul X", query: "Spitalul X", county: "Cluj", alternatives: [] } };

/** SQL tag harness records parameterized statements without needing a mutable DB fixture. */
function database(profileValue = "30.01") {
  const statements: string[] = [];
  const values: unknown[] = [];
  class Fragment {
    constructor(public text: string) {}
    then(resolve: (value: unknown[]) => unknown) {
      statements.push(this.text);
      if (this.text.includes("marts.national_stats")) return Promise.resolve(resolve([{ year: 2020 }, { year: 2026 }]));
      if (this.text.includes("marts.agg_national")) {
        const match = this.text.match(/where src = \?(\d+)/);
        const stream = match ? values[Number(match[1]) - 1] : "all";
        const aggregate = [{ src: "da", v: "20.01", n: "2" }, { src: "contracts", v: "30.02", n: "3" }];
        return Promise.resolve(resolve(aggregate.filter((r) => stream === "all" || r.src === stream)));
      }
      if (this.text.includes("group by d.state")) return Promise.resolve(resolve([
        { state: "Oferta acceptata", n: "2", v: "20.01", fn: "1", fv: "10.005", date_from: "2020-01-01", date_to: "2026-02-02" },
        { state: "Oferta refuzata", n: "1", v: "10", fn: "0", fv: "0", date_from: "2021-01-01", date_to: "2025-02-02" },
      ]));
      if (this.text.includes("coalesce(sum(n_das)")) return Promise.resolve(resolve([{ n: "1", records: "3", v: profileValue }]));
      // distribution-2: the entity placed in its group (peer-groups.ts readPeerFocal), with a profile.
      if (this.text.includes("ef.entity_id::text id, ef.name_display, ef.county county, ef.n_das, ef.n_flags, ef.cri, ef.flags,")) return Promise.resolve(resolve([
        { id: "123", name_display: "Spitalul X", county: "Cluj", n_das: 12, n_flags: 1, cri: "0.2", flags: ["da_split"], score: 20, score_raw: 20, score_parts: { da_split: { x: 1 } } },
      ]));
      if (this.text.includes("select entity_id, name_display, role")) return Promise.resolve(resolve([
        { entity_id: "123", name_display: "Spitalul X", role: "authority", n_das: 3, total_ron: profileValue, cri: "0.2", flags: ["da_split"] },
      ]));
      return Promise.resolve(resolve([]));
    }
  }
  const tag = ((chunks: TemplateStringsArray | string, ...params: unknown[]) => typeof chunks === "string" ? new Fragment(chunks) : new Fragment(chunks.reduce((query, text, i) => {
    const value = params[i];
    if (i >= params.length) return query + text;
    if (value instanceof Fragment) return query + text + value.text;
    values.push(value);
    return query + text + `?${values.length}`;
  }, ""))) as unknown as DbSql;
  Object.assign(tag, {
    array: (items: unknown[]) => { values.push(items); return new Fragment("?array"); },
    begin: async (_options: string, fn: (tx: DbSql) => Promise<unknown>) => fn(tag),
    unsafe: async () => [],
  });
  return { sql: tag, statements, values };
}
const stat: AskSpec = { block: "stat", dataset: "da", measure: "value", filters: { authorityId: 123 } };

describe("source arithmetic and export", () => {
  it("sums unrounded numeric values without binary floats or safe-integer loss", () => {
    expect(sumDecimalStrings(["9007199254740993.01", "0.02", "-0.01"])).toBe("9007199254740993.02");
    expect(sumDecimalStrings(["0.333333333333333333", "0.333333333333333333", "0.333333333333333333"])).toBe("0.999999999999999999");
    expect(sumDecimalStrings(["-1.001", "1.001"])).toBe("0.000");
    expect(formatEvidenceAmount("9007199254740993.0100")).toBe("9.007.199.254.740.993,01 lei");
    expect(formatEvidenceAmount("-0.0100")).toBe("-0,01 lei");
    expect(formatEvidenceAmount("0.333333333333333333")).toBe("0,33 lei");
    expect(formatEvidenceAmount("0.333333333333333333", true)).toBe("0,333333333333333333 lei");
    expect(formatEvidenceAmount("-99.999")).toBe("-100,00 lei");
  });
  it("never invents a SEAP source URL for a missing notice ID", () => {
    expect(evidenceLinks({ src: "contracts", refId: "99", caNoticeId: null, tedPubnum: null }).seap).toBeNull();
    expect(evidenceLinks({ src: "contracts", refId: "99", caNoticeId: "42", tedPubnum: "123-2026" }).seap).toContain("ca-notices/view-c/42");
    expect(evidenceLinks({ src: "da", refId: "42", caNoticeId: null, tedPubnum: null }).seap).toContain("direct-acquisition/view/42");
  });
  it("exports original numeric precision, a contract's whole value with its other winners, state and direct links while neutralizing formula text", () => {
    // One line per contract (15 December 2026): the whole value, the first winner in `furnizor`, the others by name.
    const row: DrillRow = { daCode: '=HYPERLINK("x")', date: "2026-01-01", authorityId: "1", authority: "\t=2+2", supplierId: "2", supplier: "Firma, SA", county: "Cluj", cpvName: "Servicii", cpvCode: "12345678-9", value: 1000000.3333333334, valueExact: "1000000.333333333333333333", src: "contracts", refId: "3", caNoticeId: "4", tedPubnum: null, estimatedValueRon: null, valueSuspect: false, state: null, nWinners: 3, contractValueFull: "1000000.333333333333333333", shareExact: "333333.444444444444444444", coWinners: [{ id: "5", name: 'Firma "B", SRL' }, { id: null, name: "Firma C SA" }] };
    const alone: DrillRow = { ...row, daCode: "DA1", authority: "Spitalul X", supplier: "=Firma D", src: "da", refId: "9", caNoticeId: null, valueExact: "3250", value: 3250, state: "Oferta acceptata", nWinners: null, contractValueFull: null };
    delete alone.coWinners;
    const csv = evidenceCsv([row, alone]);
    const [header, first, second] = csv.replace(/^\uFEFF/, "").split("\r\n");
    expect(csv).toContain('"\'=HYPERLINK(""x"")"');
    expect(csv).toContain('"\'\t=2+2"');
    expect(csv).toContain(",1000000.333333333333333333,");
    expect(csv).toContain('"3",3,"Firma ""B"", SRL; Firma C SA","5; ",333333.444444444444444444,');
    expect(csv).toContain("ca-notices/view-c/4");
    expect(csv).toContain("stare,sursa");
    // The entity table's column names (lib/entity-tx-csv.ts): the whole value, then the winners and the estimated part.
    expect(header!.endsWith(",valoare_ron,stare,sursa,id_sursa,numar_castigatori,alti_castigatori,id_alti_castigatori,parte_egala_estimata_ron,link_seap,link_ted")).toBe(true);
    expect(header).not.toContain("valoare_contract_integral");
    // A record with one winner: the columns are there, empty; a name that starts a formula is neutralised as any text.
    expect(second).toContain('"9",,"","",,');
    // A row stored at one winner's share (a capture) states that part; one without the share leaves the column empty.
    expect(evidenceCsv([{ ...row, valueExact: "333333.444444444444444444", shareExact: undefined as never }])).toContain('"5; ",333333.444444444444444444,');
    expect(second).toContain('"\'=Firma D"');
    expect(evidenceCsv([{ ...row, coWinners: [{ id: "5", name: "=SUM(A1)" }] }])).toContain('"\'=SUM(A1)"');
  });
});

describe("source selection validation", () => {
  it("has a source path for all thirteen blocks", () => expect(new Set(DRILLABLE_BLOCKS)).toEqual(new Set(BLOCKS)));
  it("rejects unknown, malformed and ambiguous restrictions instead of returning a broader list", () => {
    expect(validateEvidenceScope({ entityIds: ["123"] })).toHaveProperty("error");
    expect(validateEvidenceScope({ entityIds: ["123);DROP"], role: "authority" })).toHaveProperty("error");
    expect(validateEvidenceScope({ riskBucket: { from: 0.2, to: 0.9 } })).toHaveProperty("error");
    expect(validateEvidenceScope({ cpvPrefixes: ["12%"] })).toHaveProperty("error");
    expect(validateEvidenceScope({ unknown: true })).toHaveProperty("error");
    expect(evidenceOptions({ sort: "constructor" })).toHaveProperty("error");
    // the whole purchase: a contract of several winners by its full value (/cauta „cele mai mari achiziții”)
    expect(evidenceOptions({ sort: "whole", dir: "desc" })).toMatchObject({ sort: "whole", dir: "desc" });
  });
  it("accepts exact IDs, complements, county groups and endpoint years", () => {
    const scope = { role: "supplier", excludeEntityIds: ["9007199254740993"], excludeCpvPrefixes: ["45"], county: "Cluj", years: [2020, 2026] };
    expect(validateEvidenceScope(scope)).toEqual(scope);
    expect(validateEvidenceScope({ riskBucket: { from: 0.2, to: 0.3 } })).not.toHaveProperty("error");
  });
  it("accepts a band of the risk score (distribution-3) and keeps an old link's tenth of the index and number of criteria", () => {
    expect(validateEvidenceScope({ score: { from: 20, to: 29 } })).toEqual({ score: { from: 20, to: 29 } });
    expect(validateEvidenceScope({ score: { from: 0, to: 0 } })).toEqual({ score: { from: 0, to: 0 } });
    for (const score of [{ from: 30, to: 20 }, { from: -1, to: 9 }, { from: 90, to: 101 }, { from: 2.5, to: 9 }, { from: "20", to: 29 }, { from: 20 }, { from: 20, to: 29, k: 1 }, [20, 29], null])
      expect(validateEvidenceScope({ score })).toEqual({ error: "Interval de scor invalid." });
    expect(validateEvidenceScope({ criteria: 2 })).toEqual({ criteria: 2 });
    expect(validateEvidenceScope({ criteria: 6 })).toEqual({ error: "Număr de criterii invalid." });
    // The same percents: the first tenth is a score of 0 (none from 1 to 19), the last keeps 100.
    expect([{ from: 0, to: 0.1 }, { from: 0.2, to: 0.3 }, { from: 0.9, to: 1 }].map(riskBucketScore)).toEqual([{ from: 0, to: 9 }, { from: 20, to: 29 }, { from: 90, to: 100 }]);
  });
  it("accepts several counties (a county trend's group), at most 42, trimmed once each", () => {
    expect(validateEvidenceScope({ counties: [" Cluj", "Iași", "Cluj"] })).toEqual({ counties: ["Cluj", "Iași"] });
    for (const counties of [[], [""], ["x".repeat(101)], [7], "Cluj", Array.from({ length: 43 }, (_, i) => `J${i}`)])
      expect(validateEvidenceScope({ counties })).toEqual({ error: "Județe invalide în selecție." });
  });
  it("accepts a verification's lines (fact_check-2): the contracts in association, the tenders with one offer, only as true", () => {
    expect(validateEvidenceScope({ consortium: true, years: [2024] })).toEqual({ consortium: true, years: [2024] });
    expect(validateEvidenceScope({ singleBid: true })).toEqual({ singleBid: true });
    for (const value of [false, "true", 1, null]) {
      expect(validateEvidenceScope({ consortium: value })).toEqual({ error: "Selecție de surse invalidă." });
      expect(validateEvidenceScope({ singleBid: value })).toEqual({ error: "Selecție de surse invalidă." });
    }
  });
});

describe("source query regression", () => {
  it.each(["all", "da", "contracts"] as const)("unrestricted %s totals use the matching source aggregate without scanning transactions", async (dataset) => {
    const db = database();
    const result = await runSpec(db.sql, { block: "stat", dataset, measure: "value", filters: {} }, {});
    expect(result).toMatchObject({ data: { block: "stat", stat: dataset === "all" ? { count: 5, value: 50.03 } : dataset === "da" ? { count: 2, value: 20.01 } : { count: 3, value: 30.02 } } });
    expect(db.statements.some((q) => q.includes("marts.agg_national"))).toBe(true);
    // The sums never read the records. A count of contracts takes out the rows beyond one per contract (joint.ts): one
    // grouped read of the contracts with several winners, kept per build of the mart; nothing of the direct acquisitions.
    const records = db.statements.filter((q) => (q.includes("marts.da_transactions") || q.includes("marts.contract_transactions")) && !q.includes("pg_relation_filenode"));
    expect(records.every((q) => q.includes("c.n_winners > 1") && q.includes("count(distinct c.contract_id)") && !q.includes("marts.da_transactions"))).toBe(true);
    if (dataset === "da") expect(records).toEqual([]);
    if (dataset !== "all") expect(result).not.toHaveProperty("data.stat.byStream");
  });
  // Regression (audit F01, 21 Oct 2026): a count question used the unbounded
  // population, so "câte" and "cât valorează" showed two RON totals for the
  // same selection (Comuna Tărcău 3.31 mld vs 58.4 mil. lei, from one DA typed
  // at 3,249,000,000 lei). Both measures now share the DA plausibility bound.
  it.each(["all", "da"] as const)("count-measure national %s totals read the same columns as value totals", async (dataset) => {
    const db = database();
    const result = await runSpec(db.sql, { block: "stat", dataset, measure: "count", filters: {} }, {});
    const query = db.statements.find((q) => q.includes("marts.agg_national"));
    expect(query).toContain("v_plaf v, n_plaf n");
    expect(query).not.toContain("v_all");
    const caveats = (result as { caveats: string[] }).caveats.join(" ");
    expect(caveats).toContain("intră în totaluri la orice valoare");
    expect(caveats).toContain("acceptate în catalog și cele offline");
  });
  it.each(["timeseries", "map", "table"] as const)("unfiltered count %s reads the bounded aggregate columns", async (block) => {
    const db = database();
    await runSpec(db.sql, { block, dataset: "all", measure: "count", dim: "authority", topN: 10, filters: {} }, {});
    const query = db.statements.find((q) => /marts\.agg_(years|map_county|top_entities)/.test(q))!;
    expect(query).toContain("v_plaf v, n_plaf n");
    expect(query).not.toContain("n_all");
  });
  // Regression (audit F09, 21 Oct 2026): "Canalele sunt disjuncte, deci suma e
  // corectă" while 1 mld.+ contracts (CNAIR, CFR, Cluj-Napoca metro) were absent.
  it.each(["all", "contracts", "da"] as const)("%s answers and their sources disclose the contract value cap only when contracts are included", async (dataset) => {
    const spec: AskSpec = { ...stat, dataset };
    const result = await runSpec(database().sql, spec, grounding);
    const caveats = (result as { caveats: string[] }).caveats;
    const rows = await runRows(database().sql, spec, grounding, 0);
    const notes = (rows as { scopeNotes: string[] }).scopeNotes;
    expect(caveats.includes(CONTRACT_CAP_CAVEAT)).toBe(dataset !== "da");
    expect(notes.includes(CONTRACT_CAP_CAVEAT)).toBe(dataset !== "da");
    expect(caveats.join(" ")).not.toContain("suma e corectă");
    expect(CONTRACT_CAP_CAVEAT).toContain("1 miliard lei");
  });
  // Regression (audit F25, 21 Oct 2026): every DA answer called the excluded
  // records "erori de introducere", contradicting /metodologie. Since the bound of 2 mil. lei was lifted (owner,
  // 21 December 2026) the caveat says what counts and how one acquisition can leave the totals.
  it.each(["all", "da"] as const)("%s answers say a direct acquisition counts at any size and leaves only by a decision", async (dataset) => {
    const result = await runSpec(database().sql, { ...stat, dataset }, grounding);
    const caveats = (result as { caveats: string[] }).caveats;
    expect(caveats).toContain(DA_PLAFOND_CAVEAT);
    expect(caveats.join(" ")).not.toMatch(/erori de introducere|excluse ca erori/);
    expect(DA_PLAFOND_CAVEAT).toContain("la orice valoare");
    expect(DA_PLAFOND_CAVEAT).toContain("scoase prin decizie");
    expect(DA_PLAFOND_CAVEAT).not.toContain("2 milioane");
  });
  it("drops the contract cap caveat from direct-acquisition-only historical profiles", async () => {
    const result = await runSpec(database().sql, { block: "entity_card", dataset: "all", measure: "value", rankBy: "risk", filters: {} }, {});
    const caveats = (result as { caveats: string[] }).caveats;
    expect(caveats.join(" ")).toContain("profiluri istorice de achiziții directe");
    expect(caveats).not.toContain(CONTRACT_CAP_CAVEAT);
  });
  it("filtered count stats and their sources count a direct acquisition of any size and say so", async () => {
    const countStat: AskSpec = { ...stat, measure: "count" };
    const db = database();
    const result = await runSpec(db.sql, countStat, grounding);
    const query = db.statements.find((q) => q.includes("marts.da_transactions"))!;
    expect(query).not.toMatch(/d\.closing_value <= \?\d+/);
    expect(db.values).not.toContain(2_000_000);
    expect((result as { caveats: string[] }).caveats.join(" ")).toContain("intră în totaluri la orice valoare");
    const sources = database();
    const rows = await runRows(sources.sql, countStat, grounding, 0);
    expect(sources.statements.find((q) => q.includes("group by d.state"))).not.toMatch(/d\.closing_value <= \?\d+/);
    expect((rows as { scopeNotes: string[] }).scopeNotes.join(" ")).not.toContain("2 milioane");
  });
  const homepageCount: AskSpec = { block: "stat", dataset: "da", measure: "count", filters: {}, population: { operator: "and", groups: [{ operator: "and", conditions: [{ field: "value", op: "lte", value: "2000000" }] }] } };
  // A link saved while the home page's count stated the bound of 2 mil. lei: read as the national count, no condition.
  it("reads a saved homepage count with the lifted DA bound as the national count, in the aggregate and the source rows", async () => {
    const db = database();
    await runSpec(db.sql, homepageCount, {});
    expect(db.statements.find(q => q.includes("marts.agg_national"))).toContain("v_plaf v, n_plaf n");
    expect(db.statements.some(q => q.includes("marts.da_transactions"))).toBe(false);
    const sources = database();
    await runRows(sources.sql, homepageCount, {}, 0);
    expect(sources.statements.some(q => /closing_value <= \?\d+::numeric/.test(q))).toBe(false);
    expect(sources.values).not.toContain("2000000");
  });
  it.each([
    { ...homepageCount, filters: { authorityId: 123 } },
    { ...homepageCount, dataset: "contracts" as const },
    { ...homepageCount, minimumRecords: { role: "supplier" as const, count: 2 } },
    ...["1999999", "2000000.01"].map(value => ({ ...homepageCount, population: { operator: "and" as const, groups: [{ operator: "and" as const, conditions: [{ field: "value" as const, op: "lte" as const, value }] }] } })),
    { ...homepageCount, population: { operator: "and" as const, groups: [{ operator: "and" as const, conditions: [{ field: "value" as const, op: "lte" as const, value: "2000000" }, { field: "value" as const, op: "gte" as const, value: "100" }] }] } },
  ])("does not replace another population with the homepage aggregate: %j", async spec => {
    const db = database();
    await runSpec(db.sql, spec, {});
    expect(db.statements.some(q => q.includes("marts.agg_national"))).toBe(false);
  });
  it("a filtered stat never substitutes an unrestricted national aggregate", async () => {
    const db = database();
    await runSpec(db.sql, stat, grounding);
    expect(db.statements.some((q) => q.includes("marts.agg_national"))).toBe(false);
    expect(db.statements.some((q) => q.includes("marts.da_transactions"))).toBe(true);
  });
  it("does not start a database scan after the source request has been abandoned", async () => {
    const db = database();
    const controller = new AbortController(); controller.abort();
    await expect(runRows(db.sql, stat, grounding, 0, { signal: controller.signal })).rejects.toThrow();
    expect(db.statements).toEqual([]);
  });
  it("keeps full totals distinct from locally filtered sums and passes search literally as a parameter", async () => {
    const db = database();
    const result = await runRows(db.sql, stat, grounding, 0, { search: "50%_' OR 1=1--", state: "Oferta acceptata" });
    expect(result).toMatchObject({ sourceTotal: 3, sourceValue: "30.01", total: 1, value: "10.005", accepted: { count: 2, value: "20.01" } });
    const query = db.statements.find((s) => s.includes("group by d.state"))!;
    expect(query).toContain("strpos(lower(unaccent(concat_ws");
    expect(query).not.toContain("OR 1=1");
    expect(db.values).toContain("50%_' or 1=1--");
  });
  it("profile evidence matches accepted positive historical CRI records and checks reconciliation", async () => {
    const db = database();
    const spec: AskSpec = { block: "distribution", dataset: "da", measure: "value", filters: { authorityId: 123 } };
    const result = await runRows(db.sql, spec, grounding, 0, { scope: { role: "authority", entityIds: ["123"] } });
    expect(result).toMatchObject({ profile: true, profileCount: 1, profileReconciled: true });
    const query = db.statements.find((s) => s.includes("group by d.state"))!;
    expect(query).toContain("core.direct_acquisitions da");
    // The profile's population (rf-2026.27): what the totals count, the offline acquisitions too.
    expect(query).toContain("da.award_notice_id is null and da.state = 'Oferta acceptata'");
    expect(query).toContain("da.award_notice_id is not null and da.state = 'Publicat' and da.catalog_twin_da_id is null");
    expect(query.replace(/\s+/g, " ")).toContain("and da.closing_value > 0 and not coalesce(da.sicap_da_id = any (array(select o.sicap_da_id from marts.da_outside_totals o");
    expect(query).not.toContain("d.closing_value > 0");
    expect(query).not.toContain("marts.da_transactions");
    expect(query).not.toContain("substr(d.finalization_date");
  });
  it("does not claim reconciliation when imported rows differ from the aggregate snapshot", async () => {
    const db = database("30.02");
    const result = await runRows(db.sql, { ...stat, block: "entity_card", dim: "authority", filters:{} }, {}, 0);
    expect(result).toMatchObject({ profileReconciled: false });
  });
  it("selects an old link's tenth of the index as the band of the score with the same percents, on the profiles' population minimum", async () => {
    const db = database();
    await runRows(db.sql, { ...stat, block: "distribution" }, grounding, 0, { scope: { riskBucket: { from: 0.2, to: 0.3 } } });
    const query = db.statements.find((s) => s.includes("group by d.state"))!;
    const band = query.match(/ef\.score between \?(\d+) and \?(\d+)/);
    expect(band && [db.values[Number(band[1]) - 1], db.values[Number(band[2]) - 1]]).toEqual([20, 29]);
    expect(query).not.toContain("width_bucket");
    expect(query).toContain("ef.n_das >=");
    expect(db.values).toContain(10);
  });
  it("selects a bar of distribution-3 by its band of the score, an old bar of distribution-2 by its criteria, only on a distribution", async () => {
    const bar = database();
    await runRows(bar.sql, { ...stat, block: "distribution" }, grounding, 0, { scope: { score: { from: 90, to: 100 } } });
    const query = bar.statements.find((s) => s.includes("group by d.state"))!;
    const band = query.match(/ef\.score between \?(\d+) and \?(\d+)/);
    expect(band && [bar.values[Number(band[1]) - 1], bar.values[Number(band[2]) - 1]]).toEqual([90, 100]);
    const old = database();
    await runRows(old.sql, { ...stat, block: "distribution" }, grounding, 0, { scope: { criteria: 2 } });
    expect(old.statements.find((s) => s.includes("group by d.state"))).toMatch(/ef\.n_flags = \?\d+/);
    expect(await runRows(database().sql, stat, grounding, 0, { scope: { score: { from: 20, to: 29 } } }))
      .toEqual({ error: "Intervalul de risc se aplică distribuției." });
  });
  it("trend sources contain only the endpoint years, even if month filters are present", async () => {
    const db = database();
    await runRows(db.sql, { ...stat, block: "trend", dim: "authority", filters: { authorityId: 123, yearFrom: 2020, yearTo: 2026, monthFrom: 8 } }, grounding, 0);
    const query = db.statements.find((s) => s.includes("group by d.state"))!;
    // The answer's own condition (trendYearsPredicate), not the period's.
    expect(query).toMatch(/substr\(d.finalization_date,1,4\) in/);
    expect(query).not.toContain("substr(d.finalization_date, 1, 7)");
  });
  it("per-capita, category and partner exclusions match the aggregate's eligible population", async () => {
    const perCap = database();
    await runRows(perCap.sql, { ...stat, block: "table", dim: "authority", measure: "value_per_capita" }, grounding, 0);
    expect(perCap.statements.find((s) => s.includes("group by d.state"))).toContain("d.authority_id = any(");
    const flow = database();
    await runRows(flow.sql, { ...stat, block: "sankey" }, grounding, 0, { scope: { role: "supplier", excludeEntityIds: ["456"], excludeCpvPrefixes: ["45"] } });
    const query = flow.statements.find((s) => s.includes("group by d.state"))!;
    expect(query).toContain("d.supplier_id is not null");
    expect(query).toContain("d.cpv_code is not null");
    expect(query).toContain("not (d.supplier_id = any");
    expect(query).toContain("not coalesce(d.cpv_code like any");
    // An evolution's „Alte domenii” keeps the records without a code (series.ts counts them there): no coded-only condition.
    const series = database();
    await runRows(series.sql, { ...stat, block: "timeseries", timeseries: { split: "domain" } }, grounding, 0, { scope: { excludeCpvPrefixes: ["45"] } });
    const other = series.statements.find((s) => s.includes("group by d.state"))!;
    expect([other.includes("not coalesce(d.cpv_code like any"), other.includes("d.cpv_code is not null")]).toEqual([true, false]);
  });
  it("ordering includes stream, source and supplier IDs to keep consortium pagination stable", async () => {
    const db = database();
    await runRows(db.sql, { ...stat, dataset: "all" }, grounding, 4);
    expect(db.statements.find((s) => s.includes("select d.da_code"))).toContain("d.src, d.ref_id, d.supplier_id nulls first");
  });
  it("national source pagination bounds both indexed streams before the global order", async () => {
    const db = database();
    await runRows(db.sql, { block: "stat", dataset: "all", measure: "value", filters: {} }, {}, 0);
    const page = db.statements.find((s) => s.includes("select d.da_code"))!;
    expect(page.match(/order by d.ref_id/g)?.length).toBe(3);
    expect(page.match(/limit /g)?.length).toBe(3);
  });
  it("earlier annual pages fetch bounded reference keys and list a contract with several winners once", async () => {
    const db = database();
    await runRows(db.sql, { block: "breakdown", dataset: "all", measure: "value", filters: { yearFrom: 2025, yearTo: 2025 } }, {}, 0);
    const page = db.statements.find((s) => s.includes("select d.da_code"))!;
    expect(page.match(/select d.ref_id, d.src, d.supplier_id from/g)?.length).toBe(2);
    expect(page.match(/order by \(d.ref_id \+ 0\)/g)?.length).toBe(2);
    expect(page).toContain("selected_key.src = 'da' and d.ref_id = selected_key.ref_id");
    expect(page).toContain("selected_key.src = 'contracts' and d.ref_id = selected_key.ref_id");
    expect(page).toContain("d.supplier_id is not distinct from selected_key.supplier_id");
    expect(page).toContain("d.src, d.ref_id, d.supplier_id nulls first");
    expect(page.match(/limit /g)?.length).toBe(3);
    // One row per contract: the keys keep the first winner the list selects, the row its whole value and the others.
    expect(page.match(/not exists \(select 1 from marts\.contract_transactions o\s+where d\.src = 'contracts' and d\.n_winners > 1 and o\.contract_id = d\.ref_id and o\.supplier_id < d\.supplier_id\)/g)?.length).toBe(3);
    expect(page).toContain("coalesce(d.contract_value_full, d.closing_value)::text closing_value");
    expect(page).toContain("co_winners");
    // The totals count a contract once, at its whole value (group by q.state since 15 December 2026).
    const totals = db.statements.find((s) => s.includes("group by q.state"))!;
    expect(totals).toContain("count(*) filter (where j.one)");
    expect(totals).toContain("row_number() over (partition by r.ref_id order by r.supplier_id) = 1 one");
    expect(totals).not.toContain("limit");
  });
  it("latest-year source pages retain the quick reference-index path", async () => {
    const db = database();
    await runRows(db.sql, { block: "breakdown", dataset: "all", measure: "value", filters: { yearFrom: 2026, yearTo: 2026 } }, {}, 0);
    const page = db.statements.find((s) => s.includes("select d.da_code"))!;
    expect(page).not.toContain("selected_key");
    expect(page.match(/order by d.ref_id/g)?.length).toBe(3);
  });
});
