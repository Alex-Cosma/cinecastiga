import { afterAll, describe, expect, it } from "vitest";
import { createDb, type DbSql } from "@seap/db";
import { validateCoverageCounts } from "../monitoring/coverage.js";
import { runCoverage } from "./coverage.js";
import { TED_NORMALIZATION_VERSION } from "./ted.js";

const { sql } = createDb();
afterAll(() => sql.end());
let fixtureSequence = 0;

/** Qualified writes can only reach unique fixture schemas in an uncommitted
 * outer transaction. No production tables, rows or sequences are modified.
 * Nested runCoverage transactions become savepoints at the same isolation.
 */
function isolatedSql(connection: DbSql, prefix: string): DbSql {
  const rewrite = (text: string) => text.replace(/\b(core|marts)\./g, `${prefix}_$1.`);
  const scoped = ((chunks: TemplateStringsArray, ...values: unknown[]) => {
    // Identifier helpers (sql("da")) carry no SQL text.
    if (typeof chunks === "string" || !Array.isArray((chunks as { raw?: unknown }).raw))
      return (connection as unknown as (...a: unknown[]) => unknown)(chunks, ...values);
    const mapped = chunks.map(rewrite);
    Object.defineProperty(mapped, "raw", { value: chunks.raw.map(rewrite) });
    return connection(mapped as unknown as TemplateStringsArray, ...values as never[]);
  }) as unknown as DbSql;
  Object.assign(scoped, {
    begin: (options: string, run: (q: DbSql) => Promise<unknown>) => {
      expect(options).toBe("isolation level repeatable read");
      return (connection as unknown as { savepoint: (fn: (q: DbSql) => Promise<unknown>) => Promise<unknown> })
        .savepoint(q => run(isolatedSql(q, prefix)));
    },
  });
  return scoped;
}

const TABLES = {
  core: ["direct_acquisitions", "da_award_online", "contracts", "awards", "contract_winners", "entities", "notices", "ted_lot_results", "ted_notices", "scrape_runs"],
  marts: ["cui_corroborations", "contract_value_review", "da_value_review", "contract_notice_frameworks", "contract_transactions_held", "contracts_outside_totals",
    "contract_identity_exclusions", "contract_identity_archives", "contract_identity_members", "contract_identity_decisions",
    "contract_identity_candidates", "contract_identity_observations", "da_transactions", "contract_transactions", "data_coverage"],
};

async function fixture(run: (q: DbSql) => Promise<void>) {
  const prefix = `coverage_fixture_${process.pid}_${Date.now()}_${++fixtureSequence}`;
  const rollback = new Error("ROLL BACK COVERAGE FIXTURE");
  try {
    await sql.begin("isolation level repeatable read", async (transaction) => {
      await transaction.unsafe(`create schema ${prefix}_core`);
      await transaction.unsafe(`create schema ${prefix}_marts`);
      const q = isolatedSql(transaction as unknown as DbSql, prefix);
      // Empty clones of the real tables (no defaults, constraints or data: no shared sequence moves), so the fixture
      // follows the schema instead of a hand-written copy of it.
      for (const [schema, names] of Object.entries(TABLES))
        for (const table of names) await transaction.unsafe(`create table ${prefix}_${schema}.${table} as table ${schema}.${table} with no data`);
      await q`alter table marts.data_coverage add primary key (dataset)`;
      await run(q);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
  const remaining = await sql`select nspname from pg_namespace where nspname like ${`${prefix}_%`}`;
  expect(remaining).toHaveLength(0);
}

async function inventory(q: DbSql): Promise<Record<string, { observation: unknown; kind: string }>> {
  const rows = await q`select dataset, observation, jsonb_typeof(observation) kind from marts.data_coverage order by dataset`;
  return Object.fromEntries(rows.map(row => [String(row["dataset"]), { observation: row["observation"], kind: String(row["kind"]) }]));
}

describe("runCoverage (isolated rollback fixtures)", () => {
  it("publishes JSON objects, separates source/mart populations and preserves year aliases", async () => {
    await fixture(async q => {
      // Three accepted source records qualify, but only two have reached the
      // query mart. Available and included deliberately describe different sets.
      // The mart's rows with a value above zero are the included ones, at any size (8: above the lifted bound of 2 mil. lei).
      await q`insert into core.direct_acquisitions (sicap_da_id, state, closing_value, finalization_date, cpv_code, raw_id) values
        (1, 'Oferta acceptata', 10, '2020-01-01T12:00:00Z', '03000000-1', 1),
        (2, 'Oferta acceptata', 20, '2020-12-31T12:00:00Z', '03000000-1', 2),
        (3, 'Oferta acceptata', 30, '2021-01-01T12:00:00Z', null, null),
        (4, 'Oferta refuzata', 40, null, null, null)`;
      // Award notices (offline acquisitions, 0128): counted beside the catalogue, one of them a catalogue repeat.
      await q`insert into core.direct_acquisitions (sicap_da_id, award_notice_id, state, closing_value, publication_date, raw_id) values
        (-11, 11, 'Publicat', 5, '2021-02-01T12:00:00Z', 9), (-12, 12, 'Publicat', 6, '2021-02-02T12:00:00Z', 9)`;
      await q`insert into core.da_award_online (notice_id, raw_id) values (12, 9)`;
      await q`insert into marts.da_transactions (sicap_da_id, closing_value) values (1, 10), (2, 20), (5, 0), (6, -1), (7, null), (8, 2000001)`;
      await q`insert into core.contracts (id, contract_date, cpv_code, currency) values
        (1, '2020-05-01T12:00:00Z', '45000000-7', 'RON'),
        (2, '2021-06-01T12:00:00Z', null, null), (3, null, null, 'EUR')`;
      await q`insert into marts.contract_transactions (contract_id, closing_value) values (100, 1), (100, 1), (100, 1), (200, 1), (300, 0), (400, -1)`;
      await q`insert into core.ted_notices (publication_date, cpv_code, normalization_version) values
        ('2020-03-01T12:00:00Z', '45000000-7', ${TED_NORMALIZATION_VERSION}),
        ('2021-03-01T12:00:00Z', null, ${TED_NORMALIZATION_VERSION - 1}),
        (null, null, null)`;
      await q`insert into core.ted_lot_results (tenders_received) values (1), (2), (0), (null)`;
      await runCoverage(q);
      const actual = await inventory(q);
      expect(Object.keys(actual)).toEqual(["contracts", "da", "ted", "years"]);
      expect(actual["da"]?.kind).toBe("object");
      expect(actual["contracts"]?.kind).toBe("object");
      expect(actual["ted"]?.kind).toBe("object");
      expect(actual["da"]?.observation).toMatchObject({ available: "4", award_notices: "2", award_notices_counted: "1", included: "3",
        missing_date: "1", missing_cpv: "2", missing_raw: "2", date_from: "2020-01-01", date_to: "2021-01-01" });
      // A contract's CPV is its award notice's (audit F38): none of these has one.
      expect(actual["contracts"]?.observation).toMatchObject({ available: "3", included: "2", allocations: "4", missing_date: "1",
        missing_notice_cpv: "3", missing_currency: "1", date_from: "2020-05-01", date_to: "2021-06-01" });
      expect(actual["ted"]?.observation).toMatchObject({ available: "3", results: "4", unknown_competition: "1", unverified: "2",
        missing_date: "1", missing_cpv: "2", date_from: "2020-03-01", date_to: "2021-03-01" });
      expect(actual["years"]).toEqual({ kind: "array", observation: [
        { src: "contracts", year: 2020, n: "1" }, { src: "contracts", year: 2021, n: "1" },
        { src: "da", year: 2020, n: "2" }, { src: "da", year: 2021, n: "1" },
        { src: "ted", year: 2020, n: "1" }, { src: "ted", year: 2021, n: "1" },
      ] });
      const [generation] = await q`select count(distinct calculated_at)::int n from marts.data_coverage`;
      expect(generation?.["n"]).toBe(1);
      // The snapshot's own check counts what the inventory calls available: with award notices in the table, the
      // catalogue's records alone (the publication of 18 December 2026 stopped here, comparing them with every row).
      expect(await validateCoverageCounts(q)).toMatchObject({ check: "coverage_record_counts", passed: true });
    });
  });

  it("keeps empty dataset observations as objects with unknown dates and an empty year array", async () => {
    await fixture(async q => {
      await runCoverage(q);
      const actual = await inventory(q);
      for (const dataset of ["da", "contracts", "ted"]) {
        expect(actual[dataset]?.kind).toBe("object");
        expect(actual[dataset]?.observation).toMatchObject({ available: "0", missing_date: "0", [dataset === "contracts" ? "missing_notice_cpv" : "missing_cpv"]: "0", date_from: null, date_to: null });
      }
      expect(actual["years"]).toEqual({ kind: "array", observation: [] });
    });
  });

  it("rolls back every earlier upsert if the final year observation fails", async () => {
    await fixture(async q => {
      await runCoverage(q);
      const before = await inventory(q);
      await q`insert into core.direct_acquisitions (sicap_da_id, state, closing_value, finalization_date) values (1, 'Oferta acceptata', 1, '2026-01-01T12:00:00Z')`;
      await q`insert into marts.da_transactions (sicap_da_id, closing_value) values (1, 1)`;
      // NOT VALID retains the previous years snapshot but rejects its next update.
      await q`alter table marts.data_coverage add constraint fixture_reject_final_years check (dataset <> 'years') not valid`;
      await expect(runCoverage(q)).rejects.toThrow("fixture_reject_final_years");
      expect(await inventory(q)).toEqual(before);
    });
  });
});
