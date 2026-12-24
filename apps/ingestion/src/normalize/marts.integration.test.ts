import {seedVerifiedIdentity} from '../test/contract-identity-fixture.js';
import {approveContractIdentities} from './approve-contract-identities.js';
import { afterAll, describe, expect, it } from "vitest";
import { AGG_MAP_COUNTY_SEAT_COLUMNS, buildAskRollups, contractKindFromTitle, contractWinnerIsAuthority, createDb, cuiCorroborated, readContractIdentityQuality, TRANSACTION_MART_BUILD_INDEXES, TRANSACTION_MART_INDEXES, type DbSql } from "@seap/db";
import { DA_CEILING_SEED_ROWS, PRICE_BASE_YEAR, PRICE_FACTORS } from "@seap/domain";
import { validatePriceTwins } from "../monitoring/price-twins.js";
import { validateJointValues } from "../monitoring/joint-values.js";
import { runMarts } from "./marts.js";
import { applyFirmRegistry, onrcRegistration } from "./firm-registry.js";
import { runFlags } from "../flags/build.js";
import { runFlagMarts } from "../flags/marts.js";
import { runRadiografieMarts } from "../flags/radiografie.js";
import { buildTransactionMarts } from "./transaction-marts.js";
import { runCoverage } from "./coverage.js";
import { validateBatch1Snapshot, validateContractPopulation } from "../monitoring/validate.js";

const { sql } = createDb();
afterAll(() => sql.end());

/** All qualified objects are redirected into isolated schemas inside a rollback.
 * Clones have no defaults, constraints or data: no shared sequence is advanced.
 * runMarts never receives the live connection or a live schema identifier.
 */
function isolatedSql(connection: DbSql, prefix: string): DbSql {
  const rewrite = (text: string) => text.replace(/\b(core|marts|reference|raw)\./g, `${prefix}_$1.`);
  const scoped = ((chunks: TemplateStringsArray, ...values: unknown[]) => {
    // Identifier and row helpers (sql("c"), sql(rows, ...columns)) carry no SQL text.
    if (typeof chunks === "string" || !Array.isArray((chunks as { raw?: unknown }).raw))
      return (connection as unknown as (...a: unknown[]) => unknown)(chunks, ...values);
    const mapped = chunks.map(rewrite);
    Object.defineProperty(mapped, "raw", { value: chunks.raw.map(rewrite) });
    return connection(mapped as unknown as TemplateStringsArray, ...values as never[]);
  }) as unknown as DbSql;
  Object.assign(scoped, {
    array: (...args: unknown[]) => (connection as unknown as { array: (...a: unknown[]) => unknown }).array(...args),
    unsafe: (text: string, ...args: unknown[]) => (connection as unknown as { unsafe: (...a: unknown[]) => unknown }).unsafe(rewrite(text), ...args),
    // runCoverage passes isolation options first; a savepoint keeps the outer level.
    begin: (...args: unknown[]) => (connection as unknown as {
      savepoint: (fn: (q: DbSql) => Promise<unknown>) => Promise<unknown>;
    }).savepoint((q) => (args[args.length - 1] as (q: DbSql) => Promise<unknown>)(isolatedSql(q, prefix))),
  });
  return scoped;
}

/**
 * Takes direct acquisitions out of the totals the only way there is (owner, 21 December 2026): an administrator's
 * decision on the value, which the run's review reads (app.da_value_decisions is the test database's own table, in
 * the fixture's transaction). A direct acquisition of any size counts otherwise.
 */
async function holdDaValues(q: DbSql, ids: number[]) {
  for (const id of ids) await q`insert into app.da_value_decisions(sicap_da_id,proposal,decision,reason,note,decided_by)
    values (${id},'exclude','exclude','aberrant','Fixture.','test')`;
}

const tables = {
  core: ["risk_thresholds", "contracts", "awards", "contract_winners", "entities", "cpv_codes", "direct_acquisitions", "da_award_online", "da_items", "notices", "ted_lot_results", "ted_notices", "flags"],
  marts: ["cui_corroborations", "contract_value_review", "da_value_review", "da_outside_totals", "contract_notice_frameworks", "contract_transactions_held", "contracts_outside_totals", "contract_identity_exclusions", "contract_identity_archives", "contract_identity_members", "contract_identity_decisions", "contract_identity_candidates", "contract_identity_observations", "national_stats", "spend_by_type", "spend_by_cpv", "spend_by_county", "entity_profile", "entity_top_partners", "top_entities", "authority_concentration", "contract_transactions", "contract_competition", "da_transactions", "entity_packages", "data_coverage"],
  // uat: the December comparison's institution kinds (rf-2026.18, flags/score.ts authorityKindSql).
  reference: ["authority_uat", "uat", "company_financials", "company_reps", "onrc_firm"],
  raw: ["raw_documents"],
};

describe("runMarts canonical totals (isolated rollback fixture)", () => {
  it.each(["UTC", "America/Los_Angeles"])("keeps dates and annual totals in Romanian time when the connection uses %s", async (timezone) => {
    const prefix = `calendar_fixture_${process.pid}_${Date.now()}`;
    const rollback = Error("rollback calendar fixture");
    await expect(sql.begin(async tx => {
      await tx`select set_config('TimeZone', ${timezone}, true)`;
      for (const [schema, names] of Object.entries(tables)) {
        await tx.unsafe(`create schema ${prefix}_${schema}`);
        for (const table of names) await tx.unsafe(`create table ${prefix}_${schema}.${table} as table ${schema}.${table} with no data`);
      }
      const [view] = await tx`select pg_get_viewdef('marts.signal_lookup'::regclass, true) definition`;
      await tx.unsafe(`create materialized view ${prefix}_marts.signal_lookup as ${String(view!.definition).replace(/;\s*$/, "").replace(/\b(core|marts|reference|raw)\./g, `${prefix}_$1.`)} with no data`);
      const q = isolatedSql(tx as unknown as DbSql, prefix);
      await q`insert into core.entities(id,name_display) values(1,'Autoritate'),(2,'Furnizor')`;
      await q`insert into core.awards(id,ca_notice_id,authority_entity_id) values(1,100,1)`;
      await q`insert into core.contracts(id,ca_notice_id,contract_date,contract_value,currency,title) values
        (1,100,'2025-07-15T21:00:00Z',100,'RON','Contract de vară'),
        (2,100,'2025-01-15T22:00:00Z',100,'RON','Contract de iarnă'),
        (3,100,'2025-12-31T22:00:00Z',100,'RON','Contract din noul an')`;
      await q`insert into core.contract_winners(contract_id,entity_id) values(1,2),(2,2),(3,2)`;
      await q`insert into core.direct_acquisitions(id,sicap_da_id,authority_entity_id,supplier_entity_id,state,closing_value,publication_date,finalization_date)
        values(1,99001,1,2,'Oferta acceptata',12.34,'2025-12-31T21:55:00Z','2025-12-31T22:15:00Z')`;
      await runMarts(q);
      expect((await q`select finalization_date from marts.contract_transactions order by contract_id`).map(r => r.finalization_date))
        .toEqual(["2025-07-16", "2025-01-16", "2026-01-01"]);
      await buildTransactionMarts(q as unknown as Parameters<typeof buildTransactionMarts>[0]);
      expect((await q`select publication_date,finalization_date from marts.da_transactions`)[0])
        .toMatchObject({ publication_date: "2025-12-31 23:55", finalization_date: "2026-01-01 00:15" });
      expect((await q`select y,v_plaf::text value from marts.agg_years order by y`).map(r => [r.y,r.value]))
        .toEqual([["2025","200.00"],["2026","112.34"]]);
      throw rollback;
    })).rejects.toBe(rollback);
  });
  // Marts audit, 24 October 2026: the county/CPV covering indexes existed only
  // because the builds TRUNCATE; a table rebuilt without them made Ask 8–17 s.
  it("creates the covering county/CPV indexes on transaction tables that lack them", async () => {
    const prefix = `index_fixture_${process.pid}_${Date.now()}`;
    const rollback = Error("rollback index fixture");
    await expect(sql.begin(async tx => {
      for (const [schema, names] of Object.entries(tables)) {
        await tx.unsafe(`create schema ${prefix}_${schema}`);
        for (const table of names) await tx.unsafe(`create table ${prefix}_${schema}.${table} as table ${schema}.${table} with no data`);
      }
      const [view] = await tx`select pg_get_viewdef('marts.signal_lookup'::regclass, true) definition`;
      await tx.unsafe(`create materialized view ${prefix}_marts.signal_lookup as ${String(view!.definition).replace(/;\s*$/, "").replace(/\b(core|marts|reference|raw)\./g, `${prefix}_$1.`)} with no data`);
      const q = isolatedSql(tx as unknown as DbSql, prefix);
      const indexes = () => tx`select indexname, indexdef from pg_indexes where schemaname = ${prefix + "_marts"}
        and tablename in ('da_transactions', 'contract_transactions') order by indexname collate "C"`;
      expect((await indexes()).length).toBe(0);
      await q`insert into core.entities(id,name_display) values(1,'Autoritate'),(2,'Furnizor')`;
      await q`insert into core.awards(id,ca_notice_id,authority_entity_id) values(1,100,1)`;
      await q`insert into core.contracts(id,ca_notice_id,contract_date,contract_value,currency,title) values(1,100,'2025-07-15T09:00:00Z',100,'RON','Contract')`;
      await q`insert into core.contract_winners(contract_id,entity_id) values(1,2)`;
      await q`insert into core.direct_acquisitions(id,sicap_da_id,authority_entity_id,supplier_entity_id,state,closing_value,finalization_date)
        values(1,99001,1,2,'Oferta acceptata',12.34,'2025-07-15T09:00:00Z')`;
      expect((await runMarts(q)).createdIndexes).toEqual(["ctx_county_idx", "ctx_county_ent_idx", "ctx_cpv_idx", "ctx_cpv_val_idx"]);
      const built = await buildTransactionMarts(q as unknown as Parameters<typeof buildTransactionMarts>[0]);
      expect(built.createdIndexes).toEqual(["da_tx_county_date_idx", "da_tx_county_ent_idx", "da_tx_cpv_idx", "da_tx_cpv_val_idx"]);
      // With the covering twins, which the DA build always drops and builds again.
      expect((await indexes()).map(r => [r.indexname, r.indexdef])).toEqual([...TRANSACTION_MART_INDEXES, ...TRANSACTION_MART_BUILD_INDEXES]
        .map(index => [index.name, index.definition.replace(" ON marts.", ` ON ${prefix}_marts.`)])
        .sort(([a], [b]) => a! < b! ? -1 : 1));
      // The next nightly build finds them and creates nothing.
      expect((await buildTransactionMarts(q as unknown as Parameters<typeof buildTransactionMarts>[0])).createdIndexes).toEqual([]);
      throw rollback;
    })).rejects.toBe(rollback);
  });
  it("keeps contract dates before the archive in totals but out of every year, range and coverage start", async () => {
    const prefix = `contract_date_fixture_${process.pid}_${Date.now()}`;
    const rollback = Error("rollback contract date fixture");
    await expect(sql.begin(async tx => {
      await tx`select set_config('TimeZone', 'UTC', true)`;
      for (const [schema, names] of Object.entries(tables)) {
        await tx.unsafe(`create schema ${prefix}_${schema}`);
        for (const table of names) await tx.unsafe(`create table ${prefix}_${schema}.${table} as table ${schema}.${table} with no data`);
      }
      const [view] = await tx`select pg_get_viewdef('marts.signal_lookup'::regclass, true) definition`;
      await tx.unsafe(`create materialized view ${prefix}_marts.signal_lookup as ${String(view!.definition).replace(/;\s*$/, "").replace(/\b(core|marts|reference|raw)\./g, `${prefix}_$1.`)} with no data`);
      const q = isolatedSql(tx as unknown as DbSql, prefix);
      await q`insert into core.entities(id,name_display) values(1,'Autoritate'),(2,'Furnizor A'),(3,'Furnizor B')`;
      await q`insert into core.cpv_codes(code,name_ro) values('45000000-7','Lucrări')`;
      // Award notices published 2018 and later, as for every SICAP contract.
      await q`insert into core.awards(id,ca_notice_id,notice_no,authority_entity_id,cpv_code,state_date) values
        (1,100,'CAN-A',1,'45000000-7','2018-02-19'),(2,200,'CAN-B',1,'45000000-7','2024-06-13'),
        (3,300,'CAN-C',1,'45000000-7','2018-01-03')`;
      // Romanian time: 2000-01-20 (typed year; the number says 2020, which is NOT used),
      // 2017-12-31 23:59 (before the archive) and 2018-01-01 00:00 (first archive day).
      await q`insert into core.contracts(id,ca_notice_id,contract_no,contract_date,contract_value,currency,title) values
        (1,100,'nr.1700 / Data 20.01.2020','2000-01-19T22:00:00Z',100,'RON','Contract cu an tastat greșit'),
        (2,200,'nr. 2','2017-12-31T21:59:00Z',100,'RON','Contract înainte de arhivă'),
        (3,300,'nr. 3','2017-12-31T22:00:00Z',100,'RON','Contract din prima zi')`;
      await q`insert into core.contract_winners(contract_id,entity_id) values(1,2),(1,3),(2,2),(2,3),(3,2),(3,3)`;
      await runMarts(q);
      expect((await q`select contract_id::int id, finalization_date d, sum(closing_value)::text v
        from marts.contract_transactions group by 1,2 order by 1`).map(r => [r.id, r.d, r.v]))
        .toEqual([[1, null, "100.00"], [2, null, "100.00"], [3, "2018-01-01", "100.00"]]);
      // The amounts still count; only the year attribution is withheld.
      expect((await q`select role, left(first_activity,10) first_activity, left(last_activity,10) last_activity, total_ron_split::text total
        from marts.entity_profile where entity_id=1`)[0]).toMatchObject({ role: "authority",
        first_activity: "2018-01-01", last_activity: "2018-01-01", total: "300.00" });
      await buildTransactionMarts(q as unknown as Parameters<typeof buildTransactionMarts>[0]);
      expect((await q`select v_plaf::text v from marts.agg_national where src='contracts'`)[0]?.v).toBe("300.00");
      expect((await q`select y, n_plaf::int n from marts.agg_years order by y`).map(r => [r.y, r.n])).toEqual([["2018", 2]]);
      await q`alter table marts.data_coverage add primary key (dataset)`;
      await runCoverage(q);
      const [coverage] = await q`select observation from marts.data_coverage where dataset='contracts'`;
      expect(coverage?.observation).toMatchObject({ available: "3", implausible_date: "2", date_from: "2018-01-01", date_to: "2018-01-01" });
      const [years] = await q`select observation from marts.data_coverage where dataset='years'`;
      expect(years?.observation).toEqual([{ src: "contracts", year: 2018, n: "1" }]);
      // Radiografie: the consortium repeats in three procedures, dated only by the 2018 one.
      for (const threshold of DA_CEILING_SEED_ROWS) {
        await q`insert into core.risk_thresholds (key,valid_from,valid_to,value_num,note)
          values (${threshold.key},${threshold.validFrom + "T00:00:00Z"},${threshold.validTo ? threshold.validTo + "T00:00:00Z" : null},${threshold.valueNum},'fixture')`;
      }
      await runRadiografieMarts(q);
      expect((await q`select kind, reps, y0, y1 from marts.lot_patterns`).map(r => ({ ...r }))).toEqual([{ kind: "consortiu", reps: 3, y0: "2018", y1: "2018" }]);
      expect((await q`select y0, y1 from marts.supplier_dependency where supplier_id=2`).map(r => [r.y0, r.y1])).toEqual([[2018, 2018]]);
      throw rollback;
    })).rejects.toBe(rollback);
  });
  // Regression (audit F12, 21 Oct 2026): SICAP recorded 37 authorities (Transelectrica,
  // CUP Focșani, Județul Vrancea, ...) as the sole winner of 90 of their own contracts,
  // 1.40 mld. lei shown as supplier revenue, top partner and Radiografie dependency.
  it("never counts a contracting authority recorded as its own winner as a supplier", async () => {
    const prefix = `self_winner_fixture_${process.pid}_${Date.now()}`;
    const rollback = Error("rollback self winner fixture");
    await expect(sql.begin(async tx => {
      for (const [schema, names] of Object.entries(tables)) {
        await tx.unsafe(`create schema ${prefix}_${schema}`);
        for (const table of names) await tx.unsafe(`create table ${prefix}_${schema}.${table} as table ${schema}.${table} with no data`);
      }
      const [view] = await tx`select pg_get_viewdef('marts.signal_lookup'::regclass, true) definition`;
      await tx.unsafe(`create materialized view ${prefix}_marts.signal_lookup as ${String(view!.definition).replace(/;\s*$/, "").replace(/\b(core|marts|reference|raw)\./g, `${prefix}_$1.`)} with no data`);
      const q = isolatedSql(tx as unknown as DbSql, prefix);
      await q`insert into core.entities(id,name_display) values(1,'Compania de Utilitati Publice'),(2,'Furnizor'),(3,'Asociat')`;
      await q`insert into core.awards(id,ca_notice_id,notice_no,authority_entity_id,state_date) values(1,100,'CAN-SELF',1,'2024-01-10')`;
      await q`insert into core.contracts(id,ca_notice_contract_id,ca_notice_id,contract_no,contract_date,contract_value,currency,title) values
        (1,103897498,100,'1','2024-02-01T10:00:00Z',1000.25,'RON','Reabilitare rețele de apă'),
        (2,103897499,100,'2','2024-03-01T10:00:00Z',100,'RON','Furnizare'),
        (3,103897500,100,'3','2024-04-01T10:00:00Z',50,'RON','Asociere cu autoritatea')`;
      // 1: the authority is the only winner; 3: the authority is listed beside a real supplier.
      await q`insert into core.contract_winners(contract_id,entity_id) values(1,1),(2,2),(3,1),(3,3)`;
      await runMarts(q);
      expect((await q`select contract_id::int c, supplier_id::int s, closing_value::text v, n_winners n
        from marts.contract_transactions order by 1`).map(r => [r.c, r.s, r.v, r.n]))
        .toEqual([[2, 2, "100.00", 1], [3, 3, "50.00", 1]]);
      expect((await q`select entity_id::int e, role, total_ron_split::text v from marts.entity_profile order by 1, 2`).map(r => [r.e, r.role, r.v]))
        .toEqual([[1, "authority", "150.00"], [2, "supplier", "100.00"], [3, "supplier", "50.00"]]);
      expect(await q`select 1 from marts.entity_top_partners where entity_id = partner_entity_id`).toHaveLength(0);
      expect((await q`select total_ron::text v from marts.national_stats where kind='spend' and year is null`)[0]?.v).toBe("150.00");
      for (const threshold of DA_CEILING_SEED_ROWS) {
        await q`insert into core.risk_thresholds (key,valid_from,valid_to,value_num,note)
          values (${threshold.key},${threshold.validFrom + "T00:00:00Z"},${threshold.validTo ? threshold.validTo + "T00:00:00Z" : null},${threshold.valueNum},'fixture')`;
      }
      // A firm's direct acquisitions count in its public portfolio (owner, 2 November 2026): supplier 2 also sells
      // directly to this authority and to another one (one taken out for its value is not in the mart at all).
      await q`insert into marts.da_transactions (authority_id, supplier_id, closing_value) values (1, 2, 300), (4, 2, 600)`;
      await runRadiografieMarts(q);
      expect((await q`select supplier_id::int s, v_here::text v from marts.supplier_dependency where authority_id=1 order by 1`).map(r => [r.s, r.v]))
        .toEqual([[2, "100.00"], [3, "50.00"]]);
      expect((await q`select da_here::text h, v_total::text t, v_da::text d, n_auth::int n from marts.supplier_dependency
        where authority_id=1 and supplier_id=2`).map(r => [r.h, r.t, r.d, r.n])).toEqual([["300", "1000.00", "900", 2]]);
      // Every pair of either channel is in the relation (owner, 2 November 2026), a direct-acquisition-only one too.
      expect((await q`select v_here::text c, da_here::text d, v_all::text a, n_here::int n, n_da_here::int nd from marts.supplier_dependency
        where authority_id=4 and supplier_id=2`).map(r => [r.c, r.d, r.a, r.n, r.nd])).toEqual([["0", "600", "600", 0, 1]]);
      // The population check applies the same supplier rule: nothing missing, nothing extra.
      expect(await validateContractPopulation(q)).toMatchObject({ eligible_missing: "0", excluded_included: "0", allocation_mismatches: "0" });
      expect((await q`select c.id::int id from core.contracts c join core.awards a using(ca_notice_id)
        where ${contractWinnerIsAuthority(q)} order by 1`).map(r => r.id)).toEqual([1]);
      await q`alter table marts.data_coverage add primary key (dataset)`;
      await runCoverage(q);
      const [coverage] = await q`select observation from marts.data_coverage where dataset='contracts'`;
      expect(coverage?.observation).toMatchObject({ included: "2", winner_is_authority: "1", winner_is_authority_value: "1000.25" });
      throw rollback;
    })).rejects.toBe(rollback);
    expect(await sql`select nspname from pg_namespace where nspname like ${`${prefix}_%`}`).toHaveLength(0);
  }, 30_000);
  // Audit F12 leftovers: accepted DAs whose recorded supplier is the authority itself (22 on
  // the 1 October snapshot, 19.205,19 lei, 21 of them CB Palatul Copiilor Suceava 2006463, its
  // own top supplier partner) and award signals that named the authority as their partner.
  // 2006463 also supplied 7 DAs to other authorities (3.186,40 lei): those stay its supplier
  // profile, so the post-deploy check is the profile shrinking, not disappearing.
  it("keeps a DA whose recorded supplier is its own authority in the authority's total only, and never names the authority as a signal partner", async () => {
    const prefix = `self_supplier_fixture_${process.pid}_${Date.now()}`;
    const rollback = Error("rollback self supplier fixture");
    await expect(sql.begin(async tx => {
      await tx`select set_config('TimeZone', 'UTC', true)`;
      for (const [schema, names] of Object.entries(tables)) {
        await tx.unsafe(`create schema ${prefix}_${schema}`);
        for (const table of [...names, ...(schema === "marts" ? ["entity_flags", "flag_instances"] : [])])
          await tx.unsafe(`create table ${prefix}_${schema}.${table} as table ${schema}.${table} with no data`);
      }
      const [view] = await tx`select pg_get_viewdef('marts.signal_lookup'::regclass, true) definition`;
      await tx.unsafe(`create materialized view ${prefix}_marts.signal_lookup as ${String(view!.definition).replace(/;\s*$/, "").replace(/\b(core|marts|reference|raw)\./g, `${prefix}_$1.`)} with no data`);
      const q = isolatedSql(tx as unknown as DbSql, prefix);
      for (const threshold of DA_CEILING_SEED_ROWS) {
        await q`insert into core.risk_thresholds (key,valid_from,valid_to,value_num,note)
          values (${threshold.key},${threshold.validFrom + "T00:00:00Z"},${threshold.validTo ? threshold.validTo + "T00:00:00Z" : null},${threshold.valueNum},'fixture')`;
      }
      await q`insert into core.entities(id,name_display) values(1,'CB Palatul Copiilor'),(2,'Furnizor'),(3,'Autoritate')`;
      // DAs 1 and 2: the authority recorded as its own supplier (DA 1 finalised in 20 minutes, no signal since
      // rf-2026.18 retired "Finalizare rapidă"); DA 3: a real supplier.
      // DA 4: entity 1 as the supplier of another authority, which stays supplier revenue.
      await q`insert into core.direct_acquisitions(id,sicap_da_id,authority_entity_id,supplier_entity_id,state,closing_value,publication_date,finalization_date) values
        (1,100060303,1,1,'Oferta acceptata',60000,'2024-03-01T08:00:00Z','2024-03-01T08:20:00Z'),
        (2,100060304,1,1,'Oferta acceptata',10000.5,'2024-04-01T08:00:00Z','2024-04-03T08:00:00Z'),
        (3,100060305,1,2,'Oferta acceptata',5000,'2024-05-01T08:00:00Z','2024-05-03T08:00:00Z'),
        (4,100060306,3,1,'Oferta acceptata',3167.5,'2024-06-03T08:00:00Z','2024-06-05T08:00:00Z')`;
      // Notice 100: authority 3 recorded as the only winner of its own contract.
      await q`insert into core.awards(id,ca_notice_id,notice_no,authority_entity_id,state_date) values(1,100,'CAN-SELF',3,'2024-01-10')`;
      await q`insert into core.contracts(id,ca_notice_contract_id,ca_notice_id,contract_no,contract_date,contract_value,currency,title) values
        (1,104111111,100,'1','2024-02-01T10:00:00Z',2000,'RON','Servicii')`;
      await q`insert into core.contract_winners(contract_id,entity_id) values(1,3)`;
      await runMarts(q);
      expect((await q`select entity_id::int e, role, total_ron_split::text v, n_das n from marts.entity_profile order by 1, 2`).map(r => [r.e, r.role, r.v, r.n]))
        .toEqual([[1, "authority", "75000.5", 3], [1, "supplier", "3167.5", 1], [2, "supplier", "5000", 1], [3, "authority", "3167.5", 1]]);
      expect((await q`select entity_id::int e, role, partner_entity_id::int p from marts.entity_top_partners order by 1, 2, 3`).map(r => [r.e, r.role, r.p]))
        .toEqual([[1, "authority", 2], [1, "supplier", 3], [2, "supplier", 1], [3, "authority", 1]]);
      expect((await q`select total_ron::text v from marts.national_stats where kind='spend' and year is null`)[0]?.v).toBe("78168.0");
      await runFlags(q);
      // 70.000,5 lei from a single authority would have made the authority "dependent" on itself.
      expect(await q`select 1 from core.flags where flag_code in ('da_dependence','da_concentration','da_split') or subject_id = 1 and subject_type = 'supplier'`).toHaveLength(0);
      expect(await q`select 1 from core.flags where flag_code='da_rapid'`).toHaveLength(0);
      // A DA signal on the authority's own DA (the rule's fixture rows are elsewhere) and an award signal.
      await q`insert into core.flags(id,subject_type,subject_id,flag_code,period,triggered,severity,evidence,methodology_version)
        values(9001,'award',1,'award_no_competition','2024',true,0.9,'{"value":2000}','fixture'),
          (9002,'da',1,'da_round','2024',true,0.97,'{"closing":60000}','fixture')`;
      await runFlagMarts(q);
      // No criterion is met: every profile is scored 0 with no parts.
      expect((await q`select entity_id::int e, role, n_das n, score, n_flags, flags, score_parts from marts.entity_flags order by 1, 2`)
        .map(r => [r.e, r.role, r.n, r.score, r.n_flags, r.flags, r.score_parts]))
        .toEqual([[1, "authority", 3, 0, 0, [], {}], [1, "supplier", 1, 0, 0, [], {}], [2, "supplier", 1, 0, 0, [], {}], [3, "authority", 1, 0, 0, [], {}]]);
      expect((await q`select flag_code, entity_id::int e, partner_id, partner_name from marts.flag_instances order by flag_code`).map(r => [r.flag_code, r.e, r.partner_id, r.partner_name]))
        .toEqual([["award_no_competition", 3, null, null], ["da_round", 1, null, null]]);
      expect((await q`select entity_id::int e, partner_id from marts.signal_lookup where flag_code='da_round'`)).toEqual([{ e: 1, partner_id: null }]);
      // The source row keeps the recorded name; it just has no supplier entity.
      expect((await q`select sicap_da_id::text id, supplier_id, supplier_name from marts.da_transactions order by 1`).map(r => [r.id, r.supplier_id, r.supplier_name]))
        .toEqual([["100060303", null, "CB Palatul Copiilor"], ["100060304", null, "CB Palatul Copiilor"], ["100060305", "2", "Furnizor"], ["100060306", "1", "CB Palatul Copiilor"]]);
      // The publication gate reconciles role totals and every profile with the same supplier rule.
      const checks = Object.fromEntries((await validateBatch1Snapshot(q, { fullProfiles: true, allAnnual: true })).map(c => [c.check, c.passed]));
      expect(checks).toMatchObject({ canonical_national_and_role_totals: true, entity_profile_reconciliation: true, contract_population_and_allocations: true });
      await q`alter table marts.data_coverage add primary key (dataset)`;
      await runCoverage(q);
      const [coverage] = await q`select observation from marts.data_coverage where dataset='da'`;
      expect(coverage?.observation).toMatchObject({ included: "4", supplier_is_authority: "2", supplier_is_authority_value: "70000.5" });
      throw rollback;
    })).rejects.toBe(rollback);
    expect(await sql`select nspname from pg_namespace where nspname like ${`${prefix}_%`}`).toHaveLength(0);
  }, 30_000);
  // „Ajustare la inflație” (owner, 10 December 2026): the three marts that keep no year store each of their sums also
  // at the base year's prices (price-real.ts), each record by its own Romanian calendar year, and the publication
  // checks (monitoring/price-twins.ts) recompute every stored twin from the rollup by year.
  it("stores the sums of the marts without years also at the base year's prices, and the publication check catches a wrong twin", async () => {
    const prefix = `price_twins_fixture_${process.pid}_${Date.now()}`;
    const rollback = Error("rollback price twins fixture");
    // The numeric factor a query applies to a year; 1 for the base year, the year in progress and no year.
    const f = (year: number) => Number((PRICE_FACTORS.find(([y]) => y === year)?.[1] ?? 1).toFixed(6));
    const lei = (n: number) => Math.round(n * 100) / 100;
    const pending = PRICE_BASE_YEAR + 1;
    await expect(sql.begin(async tx => {
      await tx`select set_config('TimeZone', 'UTC', true)`;
      for (const [schema, names] of Object.entries(tables)) {
        await tx.unsafe(`create schema ${prefix}_${schema}`);
        for (const table of [...names, ...(schema === "marts" ? ["entity_flags", "flag_instances"] : [])])
          await tx.unsafe(`create table ${prefix}_${schema}.${table} as table ${schema}.${table} with no data`);
      }
      const [view] = await tx`select pg_get_viewdef('marts.signal_lookup'::regclass, true) definition`;
      await tx.unsafe(`create materialized view ${prefix}_marts.signal_lookup as ${String(view!.definition).replace(/;\s*$/, "").replace(/\b(core|marts|reference|raw)\./g, `${prefix}_$1.`)} with no data`);
      const q = isolatedSql(tx as unknown as DbSql, prefix);
      for (const threshold of DA_CEILING_SEED_ROWS) {
        await q`insert into core.risk_thresholds (key,valid_from,valid_to,value_num,note)
          values (${threshold.key},${threshold.validFrom + "T00:00:00Z"},${threshold.validTo ? threshold.validTo + "T00:00:00Z" : null},${threshold.valueNum},'fixture')`;
      }
      await q`insert into core.entities(id,name_display) values(1,'Autoritate'),(2,'Furnizor'),(3,'Alt furnizor')`;
      // 1: an old year. 2: 31 December 2024 22:30 UTC is 1 January 2025 in Romania, so it is a sum of 2025.
      // 3: the year in progress, unadjusted. 4: no date, unadjusted. 5: taken out by a decision on its value, in no total.
      // 6: the authority recorded as its own supplier (the inventory's sum; in the authority's total only).
      // 7: an offline acquisition (an award notice): no finalization, a sum of the year its notice was published.
      // The first full run with such rows in the totals (20 December 2026) stopped at the profiles' check below:
      // the rollups counted them and the profiles did not (rf-2026.27 counts them in both).
      await q`insert into core.direct_acquisitions(id,sicap_da_id,authority_entity_id,supplier_entity_id,state,closing_value,publication_date,finalization_date,award_notice_id) values
        (1,100060401,1,2,'Oferta acceptata',1000,'2019-03-01T08:00:00Z','2019-03-05T08:00:00Z',null),
        (2,100060402,1,2,'Oferta acceptata',200.5,'2024-12-30T08:00:00Z','2024-12-31T22:30:00Z',null),
        (3,100060403,1,3,'Oferta acceptata',300,${`${pending}-06-10T08:00:00Z`},${`${pending}-06-15T08:00:00Z`},null),
        (4,100060404,1,2,'Oferta acceptata',50,'2023-05-01T08:00:00Z',null,null),
        (5,100060405,1,2,'Oferta acceptata',3000000,'2019-04-01T08:00:00Z','2019-04-05T08:00:00Z',null),
        (6,100060406,1,1,'Oferta acceptata',400,'2019-05-01T08:00:00Z','2019-05-05T08:00:00Z',null),
        (7,-100060407,1,3,'Publicat',700,'2021-09-01T08:00:00Z',null,100060407)`;
      await holdDaValues(q, [100060405]);
      await q`insert into core.awards(id,ca_notice_id,notice_no,authority_entity_id,state_date) values(1,100,'CAN-REAL',1,'2019-01-10')`;
      await q`insert into core.contracts(id,ca_notice_contract_id,ca_notice_id,contract_no,contract_date,contract_value,currency,title) values
        (1,104222221,100,'1','2019-06-01T10:00:00Z',10000,'RON','Furnizare motorină'),
        (2,104222222,100,'2','2024-06-01T10:00:00Z',500,'RON','Servicii de pază')`;
      await q`insert into core.contract_winners(contract_id,entity_id) values(1,2),(2,3)`;
      await runMarts(q);
      await runFlags(q);
      await runFlagMarts(q);
      await runRadiografieMarts(q);
      await q`alter table marts.data_coverage add primary key (dataset)`;
      await runCoverage(q);

      // The risk profiles: the same acquisitions as total_ron, each by its own year.
      expect((await q`select entity_id::int e, role, total_ron::float8 v, total_ron_real::float8 r, price_base_year y from marts.entity_flags order by 1, 2`)
        .map(r => [r.e, r.role, r.v, r.r, r.y])).toEqual([
          [1, "authority", 2650.5, lei(1000 * f(2019) + 200.5 * f(2025) + 300 * f(pending) + 50 + 400 * f(2019) + 700 * f(2021)), PRICE_BASE_YEAR],
          [2, "supplier", 1250.5, lei(1000 * f(2019) + 200.5 * f(2025) + 50), PRICE_BASE_YEAR],
          [3, "supplier", 1000, lei(300 * f(pending) + 700 * f(2021)), PRICE_BASE_YEAR],
        ]);
      // The relation: contracts and direct acquisitions, the pair's and the firm's.
      expect((await q`select supplier_id::int s, v_here::float8 vh, v_here_real::float8 vhr, da_here::float8 dh, da_here_real::float8 dhr,
          v_all_real::float8 var, v_total_real::float8 vtr, v_da_real::float8 vdr, (c_frame_real + c_plain_real)::float8 window_real,
          (c_frame + c_plain)::float8 window_sum, win_from, win_to, price_base_year y
        from marts.supplier_dependency where authority_id = 1 order by 1`).map(r => ({ ...r }))).toEqual([2, 3].map(s => {
          const contract = s === 2 ? 10000 * f(2019) : 500 * f(2024), nominal = s === 2 ? 10000 : 500;
          const direct = s === 2 ? 1000 * f(2019) + 200.5 * f(2025) + 50 : 300 * f(pending) + 700 * f(2021);
          return expect.objectContaining({ s, vh: nominal, vhr: lei(contract), dh: s === 2 ? 1250.5 : 1000, dhr: lei(direct),
            var: lei(lei(contract) + lei(direct)), vtr: lei(contract + direct), vdr: lei(direct), y: PRICE_BASE_YEAR });
        }));
      // The window's sums follow the same rule: whatever the window holds of the pair's contracts, at their years' factors.
      for (const row of await q`select supplier_id::int s, (c_frame + c_plain)::float8 w, (c_frame_real + c_plain_real)::float8 wr, win_from, win_to
        from marts.supplier_dependency where authority_id = 1`) {
        const year = row.s === 2 ? 2019 : 2024, inside = year >= row.win_from && year <= row.win_to;
        expect([row.s, row.w, row.wr]).toEqual([row.s, inside ? (row.s === 2 ? 10000 : 500) : 0, inside ? lei((row.s === 2 ? 10000 : 500) * f(year)) : 0]);
      }
      // The inventory: twins beside the sums, as exact strings of at most 2 decimals, and the base year.
      const inventory = Object.fromEntries((await q`select dataset, observation from marts.data_coverage where dataset in ('da','contracts')`).map(r => [r.dataset, r.observation]));
      expect(inventory["da"]).toMatchObject({ price_base_year: String(PRICE_BASE_YEAR), supplier_is_authority_value: "400",
        supplier_is_authority_value_real: String(lei(400 * f(2019))) });
      expect(inventory["contracts"]).toMatchObject({ price_base_year: String(PRICE_BASE_YEAR),
        title_classified_value: "10500", title_classified_value_real: String(lei(10000 * f(2019) + 500 * f(2024))),
        title_classified_included_value: "10500", title_classified_included_value_real: String(lei(10000 * f(2019) + 500 * f(2024))),
        above_value_cap_value: "0", above_value_cap_value_real: "0", above_value_cap_counted_value_real: "0",
        value_held_under_cap_value_real: "0", winner_is_authority_value_real: "0" });

      // The publication checks: every twin agrees with the rollup by year.
      const verdicts = async (flagMartsRebuilt: boolean) => Object.fromEntries((await validatePriceTwins(q, { flagMartsRebuilt })).map(c => [c.check, c.passed]));
      const allPass = { price_twins_supplier_dependency: true, price_twins_entity_flags: true, price_twins_coverage: true };
      expect(await verdicts(true)).toEqual(allPass);
      expect(await verdicts(false)).toEqual(allPass);
      // One ban off is caught, on the pair's sum, on the firm's sum and on a profile.
      await q`update marts.supplier_dependency set da_here_real = da_here_real + 0.01, v_all_real = v_all_real + 0.01 where supplier_id = 2`;
      expect(await verdicts(true)).toMatchObject({ price_twins_supplier_dependency: false });
      await q`update marts.supplier_dependency set da_here_real = da_here_real - 0.01, v_all_real = v_all_real - 0.01 where supplier_id = 2`;
      await q`update marts.supplier_dependency set v_total_real = v_total_real - 0.01 where supplier_id = 3`;
      expect(await verdicts(true)).toMatchObject({ price_twins_supplier_dependency: false });
      await q`update marts.supplier_dependency set v_total_real = v_total_real + 0.01 where supplier_id = 3`;
      expect(await verdicts(true)).toEqual(allPass);
      await q`update marts.entity_flags set total_ron_real = total_ron_real + 0.01 where entity_id = 2`;
      expect(await verdicts(true)).toMatchObject({ price_twins_entity_flags: false });
      // A run that did not rebuild the profiles cannot recompute them: there only the factor bounds hold.
      expect(await verdicts(false)).toMatchObject({ price_twins_entity_flags: true });
      await q`update marts.entity_flags set total_ron_real = total_ron * 3 where entity_id = 2`;
      expect(await verdicts(false)).toMatchObject({ price_twins_entity_flags: false });
      // Profiles kept from a build with another base year (the index gained a year since): a daily run passes and
      // reports them as not trusted; a run that rebuilt them must have stamped the code's base year.
      await q`update marts.entity_flags set price_base_year = ${PRICE_BASE_YEAR - 1}`;
      const [retained] = (await validatePriceTwins(q, { flagMartsRebuilt: false })).filter(c => c.check === "price_twins_entity_flags");
      expect(retained).toMatchObject({ passed: true, details: { trusted: false } });
      expect(await verdicts(true)).toMatchObject({ price_twins_entity_flags: false });
      // Two base years among the profiles is never a state a build leaves.
      await q`update marts.entity_flags set price_base_year = ${PRICE_BASE_YEAR} where entity_id = 1`;
      expect(await verdicts(false)).toMatchObject({ price_twins_entity_flags: false });
      await q`update marts.data_coverage set observation = observation || '{"supplier_is_authority_value_real":"1"}' where dataset = 'da'`;
      expect(await verdicts(false)).toMatchObject({ price_twins_coverage: false });
      throw rollback;
    })).rejects.toBe(rollback);
    expect(await sql`select nspname from pg_namespace where nspname like ${`${prefix}_%`}`).toHaveLength(0);
  }, 60_000);
  // Contracts with several winners (owner, 15 December 2026; packages/db/src/joint-contracts.ts): every sum of shares
  // stays what it was, and beside it stand the part that is estimated shares, the whole value of those contracts and
  // their count; an institution's `nc` counts a contract once. The publication checks (monitoring/joint-values.ts and
  // the dependency check of price-twins.ts) recompute all of it from the contract allocations and catch one wrong row.
  it("keeps the split and adds the whole value of contracts with several winners, and the publication checks catch a wrong row", async () => {
    const prefix = `joint_values_fixture_${process.pid}_${Date.now()}`;
    const rollback = Error("rollback joint values fixture");
    const f = (year: number) => Number((PRICE_FACTORS.find(([y]) => y === year)?.[1] ?? 1).toFixed(6));
    const lei = (n: number) => Math.round(n * 100) / 100;
    await expect(sql.begin(async tx => {
      await tx`select set_config('TimeZone', 'UTC', true)`;
      for (const [schema, names] of Object.entries(tables)) {
        await tx.unsafe(`create schema ${prefix}_${schema}`);
        for (const table of [...names, ...(schema === "marts" ? ["entity_flags", "flag_instances"] : [])])
          await tx.unsafe(`create table ${prefix}_${schema}.${table} as table ${schema}.${table} with no data`);
      }
      const [view] = await tx`select pg_get_viewdef('marts.signal_lookup'::regclass, true) definition`;
      await tx.unsafe(`create materialized view ${prefix}_marts.signal_lookup as ${String(view!.definition).replace(/;\s*$/, "").replace(/\b(core|marts|reference|raw)\./g, `${prefix}_$1.`)} with no data`);
      const q = isolatedSql(tx as unknown as DbSql, prefix);
      for (const threshold of DA_CEILING_SEED_ROWS) {
        await q`insert into core.risk_thresholds (key,valid_from,valid_to,value_num,note)
          values (${threshold.key},${threshold.validFrom + "T00:00:00Z"},${threshold.validTo ? threshold.validTo + "T00:00:00Z" : null},${threshold.valueNum},'fixture')`;
      }
      await q`insert into core.entities(id,name_display) values(1,'Institutie A'),(2,'Institutie B'),(10,'Firma Alfa'),(11,'Firma Beta'),(12,'Firma Gama'),(13,'Firma Delta')`;
      await q`insert into core.direct_acquisitions(id,sicap_da_id,authority_entity_id,supplier_entity_id,state,closing_value,publication_date,finalization_date) values
        (1,100070401,1,10,'Oferta acceptata',1000,'2024-03-01T08:00:00Z','2024-03-05T08:00:00Z'),
        (2,100070402,2,10,'Oferta acceptata',300,'2025-03-01T08:00:00Z','2025-03-05T08:00:00Z')`;
      await q`insert into core.awards(id,ca_notice_id,notice_no,authority_entity_id,state_date) values(1,100,'CAN-JOINT-A',1,'2024-01-10'),(2,200,'CAN-JOINT-B',2,'2025-01-10')`;
      // 1: one winner. 2: two winners and an odd ban (5000.00 + 5000.01). 3: three winners (33.33 + 33.33 + 33.34).
      // 4, 5: one winner each; firm 13 has more in shares-and-alone than firm 11, and less as its own total.
      await q`insert into core.contracts(id,ca_notice_contract_id,ca_notice_id,contract_no,contract_date,contract_value,currency,title) values
        (1,104333331,100,'1','2024-06-01T10:00:00Z',9000,'RON','Furnizare motorină'),
        (2,104333332,100,'2','2024-06-02T10:00:00Z',10000.01,'RON','Lucrări de reabilitare'),
        (3,104333333,200,'3','2025-06-01T10:00:00Z',100,'RON','Servicii de pază'),
        (4,104333334,200,'4','2025-06-02T10:00:00Z',700,'RON','Furnizare hârtie'),
        (5,104333335,200,'5','2025-06-03T10:00:00Z',6000,'RON','Servicii de curățenie')`;
      await q`insert into core.contract_winners(contract_id,entity_id) values(1,10),(2,10),(2,11),(3,10),(3,11),(3,12),(4,12),(5,13)`;
      await runMarts(q);
      await runFlags(q);
      await runFlagMarts(q);
      await runRadiografieMarts(q);

      // The split itself is untouched: one row per winner, the last one takes the remainder.
      expect((await q`select contract_id::int c, supplier_id::int s, closing_value::float8 v, contract_value_full::float8 w, n_winners n
        from marts.contract_transactions order by 1, 2`).map(r => [r.c, r.s, r.v, r.w, r.n])).toEqual([
          [1, 10, 9000, 9000, 1], [2, 10, 5000, 10000.01, 2], [2, 11, 5000.01, 10000.01, 2],
          [3, 10, 33.33, 100, 3], [3, 11, 33.33, 100, 3], [3, 12, 33.34, 100, 3], [4, 12, 700, 700, 1], [5, 13, 6000, 6000, 1]]);
      // The profiles: the sums of shares as before, the joint columns beside them.
      expect((await q`select entity_id::int e, role, total_ron_split::float8 split, total_ron_full::float8 full_, n_contracts n, n_das d,
          joint_ron_part::float8 part, joint_ron_full::float8 whole, n_contracts_joint nj
        from marts.entity_profile order by role, entity_id`).map(r => [r.e, r.role, r.split, r.full_, r.n, r.d, r.part, r.whole, r.nj])).toEqual([
          [1, "authority", 20000.01, 20000.01, 2, 1, 10000.01, 20000.02, 1],
          [2, "authority", 7100, 7100, 3, 1, 100, 300, 1],
          [10, "supplier", 15333.33, 15333.33, 3, 2, 5033.33, 10100.01, 2],
          [11, "supplier", 5033.34, 5033.34, 2, 0, 5033.34, 10100.01, 2],
          [12, "supplier", 733.34, 733.34, 2, 0, 33.34, 100, 1],
          [13, "supplier", 6000, 6000, 1, 0, 0, 0, 0],
        ]);
      // Firms are ranked by their own total (alone + whole value with others); institutions as before.
      expect((await q`select role, rank, entity_id::int e, total_ron_full::float8 v, (total_ron_full - joint_ron_part + joint_ron_full)::float8 own
        from marts.top_entities order by role, rank`).map(r => [r.role, r.rank, r.e, r.v, r.own])).toEqual([
          ["authority", 1, 1, 20000.01, 30000.02], ["authority", 2, 2, 7100, 7300],
          ["supplier", 1, 10, 15333.33, 20400.01], ["supplier", 2, 11, 5033.34, 10100.01], ["supplier", 3, 13, 6000, 6000], ["supplier", 4, 12, 733.34, 800],
        ]);
      // A firm's institutions: the order of the shares stays, the pair's joint columns are added.
      expect((await q`select partner_entity_id::int a, rank, n, total_ron::float8 v, joint_ron_part::float8 part, joint_ron_full::float8 whole
        from marts.entity_top_partners where role = 'supplier' and entity_id = 10 order by rank`).map(r => [r.a, r.rank, r.n, r.v, r.part, r.whole])).toEqual([
          [1, 1, 3, 15000, 5000, 10000.01], [2, 2, 2, 333.33, 33.33, 100]]);
      // The yearly entity rollup: v and n as before; nc counts a contract once on the institution's rows.
      expect((await q`select role, eid::int e, y, src, v::float8 v, n::int n, vj_part::float8 part, vj_full::float8 whole, nj::int nj, nc::float8 nc
        from marts.agg_entity_year order by role, eid, y, src`).map(r => [r.role, r.e, r.y, r.src, r.v, r.n, r.part, r.whole, r.nj, r.nc])).toEqual([
          ["authority", 1, "2024", "contracts", 19000.01, 3, 10000.01, 20000.02, 2, 2], ["authority", 1, "2024", "da", 1000, 1, 0, 0, 0, 1],
          ["authority", 2, "2025", "contracts", 6800, 5, 100, 300, 3, 3], ["authority", 2, "2025", "da", 300, 1, 0, 0, 0, 1],
          ["supplier", 10, "2024", "contracts", 14000, 2, 5000, 10000.01, 1, 1.5], ["supplier", 10, "2024", "da", 1000, 1, 0, 0, 0, 1],
          ["supplier", 10, "2025", "contracts", 33.33, 1, 33.33, 100, 1, 0.333333], ["supplier", 10, "2025", "da", 300, 1, 0, 0, 0, 1],
          ["supplier", 11, "2024", "contracts", 5000.01, 1, 5000.01, 10000.01, 1, 0.5], ["supplier", 11, "2025", "contracts", 33.33, 1, 33.33, 100, 1, 0.333333],
          ["supplier", 12, "2025", "contracts", 733.34, 2, 33.34, 100, 1, 1.333334], ["supplier", 13, "2025", "contracts", 6000, 1, 0, 0, 0, 1],
        ]);
      // Every rollup with the columns adds up to the same six numbers per role.
      for (const table of ["agg_entity_month", "agg_entity_kind_year", "agg_entity_kind_month"]) {
        expect((await q.unsafe(`select role, sum(v)::float8 v, sum(n)::int n, sum(vj_part)::float8 part, sum(vj_full)::float8 whole, sum(nj)::int nj, sum(nc)::float8 nc
          from marts.${table} group by role order by role`)).map(r => [r.role, r.v, r.n, r.part, r.whole, r.nj, r.nc]), table).toEqual([
            ["authority", 27100.01, 10, 10100.01, 20300.02, 5, 7], ["supplier", 27100.01, 10, 10100.01, 20300.02, 5, 7]]);
      }
      for (const table of ["agg_pair_year", "agg_pair_kind_year"]) {
        expect((await q.unsafe(`select sum(v)::float8 v, sum(n)::int n, sum(vj_part)::float8 part, sum(vj_full)::float8 whole, sum(nj)::int nj, sum(nc)::float8 nc
          from marts.${table}`)).map(r => [r.v, r.n, r.part, r.whole, r.nj, r.nc]), table).toEqual([[27100.01, 10, 10100.01, 20300.02, 5, 7]]);
      }
      // The national ranking's table: the same columns with its suffixes.
      expect((await q`select eid::int e, v_plaf::float8 v, n_plaf::int n, vj_part_plaf::float8 part, vj_full_plaf::float8 whole, nj_plaf::int nj, nc_all::float8 nc,
          (vj_part_all = vj_part_plaf and vj_full_all = vj_full_plaf and nj_all = nj_plaf and nc_all = nc_plaf) same
        from marts.agg_top_entities where role = 'supplier' order by v_plaf - vj_part_plaf + vj_full_plaf desc`).map(r => [r.e, r.v, r.n, r.part, r.whole, r.nj, r.nc, r.same])).toEqual([
          [10, 15333.33, 5, 5033.33, 10100.01, 2, 3.833333, true], [11, 5033.34, 2, 5033.34, 10100.01, 2, 0.833333, true],
          [13, 6000, 1, 0, 0, 0, 1, true], [12, 733.34, 2, 33.34, 100, 1, 1.333334, true]]);
      expect((await q`select eid::int e, n_all::int n, nc_all::float8 nc from marts.agg_top_entities where role = 'authority' order by eid`).map(r => [r.e, r.n, r.nc]))
        .toEqual([[1, 4, 3], [2, 6, 4]]);
      // The largest record of a month is the contract's whole value, never one winner's share.
      expect((await q`select y, max(mx)::float8 mx from marts.agg_months where src = 'contracts' group by y order by y`).map(r => [r.y, r.mx])).toEqual([["2024", 10000.01], ["2025", 6000]]);
      expect((await q`select y, max(mx)::float8 mx from marts.agg_map_year where src = 'contracts' group by y order by y`).map(r => [r.y, r.mx])).toEqual([["2024", 10000.01], ["2025", 6000]]);
      // The radiography's relation: the firm's portfolio split the same way, with its twins at the base year's prices.
      expect((await q`select distinct supplier_id::int s, v_total::float8 total, v_total_joint_part::float8 part, v_total_joint_full::float8 whole,
          v_total_joint_part_real::float8 part_real, v_total_joint_full_real::float8 whole_real
        from marts.supplier_dependency order by 1`).map(r => [r.s, r.total, r.part, r.whole, r.part_real, r.whole_real])).toEqual([
          [10, 15333.33, 5033.33, 10100.01, lei(5000 * f(2024) + 33.33 * f(2025)), lei(10000.01 * f(2024) + 100 * f(2025))],
          [11, 5033.34, 5033.34, 10100.01, lei(5000.01 * f(2024) + 33.33 * f(2025)), lei(10000.01 * f(2024) + 100 * f(2025))],
          [12, 733.34, 33.34, 100, lei(33.34 * f(2025)), lei(100 * f(2025))],
          [13, 6000, 0, 0, 0, 0],
        ]);

      // The publication checks: all pass on what the stages built.
      const verdicts = async () => Object.fromEntries([...await validateJointValues(q), ...await validatePriceTwins(q, { flagMartsRebuilt: true })].map(c => [c.check, c.passed]));
      const allPass = { joint_values_rollups: true, joint_values_profiles: true, joint_values_rankings: true, joint_values_largest_record: true,
        price_twins_supplier_dependency: true, price_twins_entity_flags: true, price_twins_coverage: false };
      // (The inventory is not built in this fixture, so its own check has nothing to read.)
      expect(await verdicts()).toEqual(allPass);
      const counters = async () => ((await validateJointValues(q)).find(c => c.check === "joint_values_rollups")!.details as Record<string, string>);
      const breaks = async (change: string, undo: string, failing: string, counter?: string) => {
        await q.unsafe(change);
        expect(await verdicts(), change).toMatchObject({ [failing]: false });
        if (counter) expect(Number((await counters())[counter]), `${change}: ${counter}`).toBeGreaterThan(0);
        await q.unsafe(undo);
        expect(await verdicts(), undo).toEqual(allPass);
      };
      // One ban of a firm's shares moved into "alone": v - vj_part no longer its contracts with one winner.
      await breaks(`update marts.agg_entity_year set vj_part = vj_part - 0.01 where role = 'supplier' and eid = 10 and src = 'contracts' and y = '2024'`,
        `update marts.agg_entity_year set vj_part = vj_part + 0.01 where role = 'supplier' and eid = 10 and src = 'contracts' and y = '2024'`, "joint_values_rollups", "alone_mismatches");
      // The split itself changed by one leu on a pair.
      await breaks(`update marts.agg_pair_year set v = v + 1 where supplier_id = 11 and src = 'contracts' and y = '2024'`,
        `update marts.agg_pair_year set v = v - 1 where supplier_id = 11 and src = 'contracts' and y = '2024'`, "joint_values_rollups", "split_changed");
      // A whole value smaller than its part.
      await breaks(`update marts.agg_entity_month set vj_full = vj_full - 90 where role = 'supplier' and eid = 12 and nj > 0`,
        `update marts.agg_entity_month set vj_full = vj_full + 90 where role = 'supplier' and eid = 12 and nj > 0`, "joint_values_rollups", "broken_rows");
      // A whole value that is not the contracts' own.
      await breaks(`update marts.agg_pair_kind_year set vj_full = vj_full + 0.01 where supplier_id = 11 and src = 'contracts' and y = '2025'`,
        `update marts.agg_pair_kind_year set vj_full = vj_full - 0.01 where supplier_id = 11 and src = 'contracts' and y = '2025'`, "joint_values_rollups", "joint_mismatches");
      // An institution's contracts counted once per winner again.
      await breaks(`update marts.agg_entity_kind_month set nc = n where role = 'authority' and eid = 2 and src = 'contracts' and nj > 0`,
        `update marts.agg_entity_kind_month set nc = nc - 2 where role = 'authority' and eid = 2 and src = 'contracts' and nj > 0`, "joint_values_rollups", "contract_count_mismatches");
      await breaks(`update marts.agg_entity_kind_year set nc = nc - 0.5 where role = 'authority' and eid = 1 and src = 'contracts' and nj > 0`,
        `update marts.agg_entity_kind_year set nc = nc + 0.5 where role = 'authority' and eid = 1 and src = 'contracts' and nj > 0`, "joint_values_rollups", "broken_rows");
      // A direct acquisition row dropped from a rollup: the split of the channel no contract vouches for.
      await breaks(`update marts.agg_entity_month set v = v + 1 where role = 'supplier' and src = 'da' and eid = 10 and y = '2024'`,
        `update marts.agg_entity_month set v = v - 1 where role = 'supplier' and src = 'da' and eid = 10 and y = '2024'`, "joint_values_rollups", "direct_changed");
      // The profile, the leaderboard and a firm's institutions.
      await breaks(`update marts.entity_profile set joint_ron_full = joint_ron_full + 1 where entity_id = 11 and role = 'supplier'`,
        `update marts.entity_profile set joint_ron_full = joint_ron_full - 1 where entity_id = 11 and role = 'supplier'`, "joint_values_profiles");
      await breaks(`update marts.entity_profile set n_contracts_joint = 1 where entity_id = 10 and role = 'supplier'`,
        `update marts.entity_profile set n_contracts_joint = 2 where entity_id = 10 and role = 'supplier'`, "joint_values_profiles");
      await breaks(`update marts.top_entities set rank = case rank when 2 then 30 when 3 then 20 end where role = 'supplier' and rank in (2, 3)`,
        `update marts.top_entities set rank = case rank when 30 then 2 when 20 then 3 end where role = 'supplier' and rank in (20, 30)`, "joint_values_profiles");
      await breaks(`update marts.entity_top_partners set joint_ron_part = 0 where role = 'supplier' and entity_id = 10 and partner_entity_id = 1`,
        `update marts.entity_top_partners set joint_ron_part = 5000 where role = 'supplier' and entity_id = 10 and partner_entity_id = 1`, "joint_values_profiles");
      // The national ranking's table and the largest record.
      await breaks(`update marts.agg_top_entities set vj_full_plaf = vj_full_plaf + 1 where role = 'supplier' and eid = 10`,
        `update marts.agg_top_entities set vj_full_plaf = vj_full_plaf - 1 where role = 'supplier' and eid = 10`, "joint_values_rankings");
      await breaks(`delete from marts.agg_top_entities where role = 'supplier' and eid = 11`,
        `insert into marts.agg_top_entities select 'supplier', eid, max(nm), null, sum(v), sum(n), sum(v), sum(n), sum(vj_part), sum(vj_full), sum(nj), sum(nc), sum(vj_part), sum(vj_full), sum(nj), sum(nc)
           from marts.agg_entity_year where role = 'supplier' and eid = 11 group by eid`, "joint_values_rankings");
      await breaks(`update marts.agg_months set mx = mx / 2 where src = 'contracts' and y = '2024'`,
        `update marts.agg_months set mx = mx * 2 where src = 'contracts' and y = '2024'`, "joint_values_largest_record");
      await breaks(`update marts.agg_map_year set mx = mx / 2 where src = 'contracts' and y = '2024'`,
        `update marts.agg_map_year set mx = mx * 2 where src = 'contracts' and y = '2024'`, "joint_values_largest_record");
      // The firm's portfolio in the radiography: the sums and their twins.
      await breaks(`update marts.supplier_dependency set v_total_joint_full = v_total_joint_full + 0.01 where supplier_id = 10`,
        `update marts.supplier_dependency set v_total_joint_full = v_total_joint_full - 0.01 where supplier_id = 10`, "price_twins_supplier_dependency");
      await breaks(`update marts.supplier_dependency set v_total_joint_part_real = v_total_joint_part_real - 0.01 where supplier_id = 11`,
        `update marts.supplier_dependency set v_total_joint_part_real = v_total_joint_part_real + 0.01 where supplier_id = 11`, "price_twins_supplier_dependency");
      // A table left by a build before the columns: the checks fail, they do not abort the snapshot.
      await q`alter table marts.agg_pair_year drop column nc`;
      expect((await validateJointValues(q)).map(c => [c.check, c.passed, (c.details as { missing?: string[] }).missing])).toEqual(
        ["joint_values_rollups", "joint_values_profiles", "joint_values_rankings", "joint_values_largest_record"].map(check => [check, false, ["agg_pair_year.nc"]]));
      throw rollback;
    })).rejects.toBe(rollback);
    expect(await sql`select nspname from pg_namespace where nspname like ${`${prefix}_%`}`).toHaveLength(0);
  }, 120_000);
  // Regression (audit F08, 21 Oct 2026): contracts without an archived SEAP type are
  // typed by their title, which misses about a third of known frameworks; the
  // inventory did not say how many contracts or how much value rested on that rule.
  it("counts and sums contracts typed by the title rule, in all and inside the totals", async () => {
    const prefix = `title_rule_fixture_${process.pid}_${Date.now()}`;
    const rollback = Error("rollback title rule fixture");
    await expect(sql.begin(async tx => {
      for (const [schema, names] of Object.entries(tables)) {
        await tx.unsafe(`create schema ${prefix}_${schema}`);
        for (const table of names) await tx.unsafe(`create table ${prefix}_${schema}.${table} as table ${schema}.${table} with no data`);
      }
      const [view] = await tx`select pg_get_viewdef('marts.signal_lookup'::regclass, true) definition`;
      await tx.unsafe(`create materialized view ${prefix}_marts.signal_lookup as ${String(view!.definition).replace(/;\s*$/, "").replace(/\b(core|marts|reference|raw)\./g, `${prefix}_$1.`)} with no data`);
      const q = isolatedSql(tx as unknown as DbSql, prefix);
      await q`insert into core.entities(id,name_display) values(1,'Autoritate'),(2,'Furnizor')`;
      await q`insert into core.awards(id,ca_notice_id,notice_no,authority_entity_id,state_date) values(1,100,'CAN-TITLE',1,'2024-01-10')`;
      await q`insert into core.contracts(id,raw_id,ca_notice_contract_id,ca_notice_id,contract_no,contract_date,contract_value,currency,title,source_contract_type,contract_type_raw_id) values
        (1,11,108115496,100,'1','2024-02-01T10:00:00Z',1000.25,'RON','Furnizare motorină',null,11),
        (2,12,108115497,100,'2','2024-02-01T10:00:00Z',5000,'RON','Acord-cadru lucrări',null,null),
        (3,13,108115498,100,'3','2024-02-01T10:00:00Z',300,'RON','Contract subsecvent nr. 3',null,null),
        (4,14,108115499,100,'4','2024-02-01T10:00:00Z',200,'RON','Lucrări de întreținere',1,14),
        (5,15,108115500,100,'5','2024-02-01T10:00:00Z',70,'RON','Act adițional nr. 1',null,null),
        (6,16,108115501,100,'6','2024-02-01T10:00:00Z',90,'RON','Servicii de pază',null,99),
        (7,17,108115502,100,'7',null,40,'RON','Servicii fără dată',null,null),
        (8,18,108115503,100,'8','2024-02-01T10:00:00Z',2000,'EUR','Furnizare echipamente',null,null),
        (9,19,108115504,100,'9','2024-02-01T10:00:00Z',null,'RON','Servicii fără sumă',null,null)`;
      await q`insert into core.contract_winners(contract_id,entity_id) select id,2 from core.contracts`;
      await runMarts(q);
      // Title rule: 1 (contract), 2 (framework), 3 (call-off), 7 (contract, undated), 8 (EUR) and
      // 9 (no amount). Not 4 (source type), 5 (addendum) or 6 (type from another archive, under
      // review). In totals: 1 and 3. 8 and 9 have no verifiable sum in lei: counted apart, the
      // lei value covers only 1, 2, 3 and 7 (review of 7ced992: EUR rows were in the count only).
      expect((await q`select contract_id::int c from marts.contract_transactions order by 1`).map(r => r.c)).toEqual([1, 3, 4]);
      expect((await q`select c.id::int id from core.contracts c where ${contractKindFromTitle(q)} order by 1`).map(r => r.id)).toEqual([1, 2, 3, 7, 8, 9]);
      await q`alter table marts.data_coverage add primary key (dataset)`;
      await runCoverage(q);
      const [coverage] = await q`select observation from marts.data_coverage where dataset='contracts'`;
      expect(coverage?.observation).toMatchObject({ title_classified: "6", title_classified_valued: "4",
        title_classified_value: "6340.25", title_classified_without_ron_value: "2",
        title_classified_included: "2", title_classified_included_value: "1300.25" });
      throw rollback;
    })).rejects.toBe(rollback);
    expect(await sql`select nspname from pg_namespace where nspname like ${`${prefix}_%`}`).toHaveLength(0);
  }, 30_000);
  // F2's launch condition (plan §4.7, trend final §6 step 0): no framework ceiling enters a trend. A trend
  // reads marts.contract_transactions (live) or the Ask rollups grouped from it, never core.contracts:
  // a ceiling, typed by SEAP or by its title, is in neither; a call-off and a contract of the same firm are.
  it("keeps framework ceilings out of the contract mart and of every Ask rollup a trend reads", async () => {
    const prefix = `trend_ceiling_fixture_${process.pid}_${Date.now()}`;
    const rollback = Error("rollback trend ceiling fixture");
    await expect(sql.begin(async tx => {
      for (const [schema, names] of Object.entries(tables)) {
        await tx.unsafe(`create schema ${prefix}_${schema}`);
        for (const table of names) await tx.unsafe(`create table ${prefix}_${schema}.${table} as table ${schema}.${table} with no data`);
      }
      const [view] = await tx`select pg_get_viewdef('marts.signal_lookup'::regclass, true) definition`;
      await tx.unsafe(`create materialized view ${prefix}_marts.signal_lookup as ${String(view!.definition).replace(/;\s*$/, "").replace(/\b(core|marts|reference|raw)\./g, `${prefix}_$1.`)} with no data`);
      const q = isolatedSql(tx as unknown as DbSql, prefix);
      await q`insert into core.entities(id,name_display) values(1,'Autoritate'),(2,'Furnizor')`;
      await q`insert into core.awards(id,ca_notice_id,notice_no,authority_entity_id,state_date) values(1,100,'CAN-CEILING',1,'2024-01-10')`;
      await q`insert into core.contracts(id,raw_id,ca_notice_contract_id,ca_notice_id,contract_no,contract_date,contract_value,currency,title,source_contract_type,contract_type_raw_id) values
        (1,11,108116001,100,'1','2024-02-01T10:00:00Z',1000.25,'RON','Furnizare motorină','1',11),
        (2,12,108116002,100,'2','2025-02-01T10:00:00Z',900000,'RON','Furnizare carburant','2',12),
        (3,13,108116003,100,'3','2025-03-01T10:00:00Z',300,'RON','Carburant pentru motoare diesel','3',13),
        (4,14,108116004,100,'4','2025-04-01T10:00:00Z',700000,'RON','Acord-cadru lucrări',null,null),
        (5,15,108116005,100,'5','2025-05-01T10:00:00Z',200,'RON','Contract subsecvent nr. 5',null,null)`;
      await q`insert into core.contract_winners(contract_id,entity_id) select id,2 from core.contracts`;
      await runMarts(q);
      expect((await q`select contract_id::int c from marts.contract_transactions order by 1`).map(r => r.c)).toEqual([1, 3, 5]);
      await buildAskRollups(q);
      // Each rollup a trend groups (by entity and year, by month, by pair) holds the contract and the two call-offs only.
      const years = async (table: string, where: string) => (await q.unsafe(`select y, sum(v)::text v, sum(n)::int n from marts.${table}
        where src = 'contracts' and ${where} group by y order by y`)).map(r => ({ y: r.y, v: Number(r.v), n: r.n }));
      const expected = [{ y: "2024", v: 1000.25, n: 1 }, { y: "2025", v: 500, n: 2 }];
      expect(await years("agg_entity_year", "role = 'supplier' and eid = 2")).toEqual(expected);
      expect(await years("agg_entity_month", "role = 'supplier' and eid = 2")).toEqual(expected);
      expect(await years("agg_pair_year", "supplier_id = 2")).toEqual(expected);
      expect(await years("agg_cpv_year", "true")).toEqual(expected);
      // F3-rows: the evolution's months and the national composition hold the same rows.
      expect(await years("agg_months", "true")).toEqual(expected);
      expect(await years("agg_national_mix", "true")).toEqual(expected);
      throw rollback;
    })).rejects.toBe(rollback);
    expect(await sql`select nspname from pg_namespace where nspname like ${`${prefix}_%`}`).toHaveLength(0);
  }, 30_000);
  it("keeps every winner in a sub-cent consortium allocation and preserves the exact source total", async () => {
    const prefix = `marts_tiny_fixture_${process.pid}_${Date.now()}`;
    const rollback = new Error("ROLL BACK TINY CONSORTIUM FIXTURE");
    try {
      await sql.begin(async (tx) => {
        for (const [schema, names] of Object.entries(tables)) {
          await tx.unsafe(`create schema ${prefix}_${schema}`);
          for (const table of names) {
            await tx.unsafe(`create table ${prefix}_${schema}.${table} as table ${schema}.${table} with no data`);
          }
        }
        const [view] = await tx`select pg_get_viewdef('marts.signal_lookup'::regclass, true) definition`;
        await tx.unsafe(`create materialized view ${prefix}_marts.signal_lookup as ${String(view!.definition).replace(/;\s*$/, "").replace(/\b(core|marts|reference|raw)\./g, `${prefix}_$1.`)} with no data`);
        const q = isolatedSql(tx as unknown as DbSql, prefix);
        await q`insert into core.entities (id,name_display) values (1,'Authority'),(10,'A'),(11,'B'),(12,'C')`;
        await q`insert into core.awards (id,ca_notice_id,authority_entity_id) values (1,1000,1)`;
        await q`insert into core.contracts (id,ca_notice_id,contract_value,contract_date,currency,title)
          values (100,1000,0.01,'2025-01-01','RON','Contract')`;
        await q`insert into core.contract_winners (contract_id,entity_id) values (100,10),(100,11),(100,12)`;
        await runMarts(q);
        const allocations = await q`select supplier_id::text supplier,closing_value::text value
          from marts.contract_transactions where contract_id=100 order by supplier_id`;
        expect(allocations.map((r) => r["supplier"])).toEqual(["10","11","12"]);
        expect(allocations.map((r) => r["value"])).toEqual(["0.0033","0.0033","0.0034"]);
        const [source] = await q`select count(*)::int n,sum(closing_value)=0.01 exact_total
          from marts.contract_transactions where closing_value>0`;
        expect(source).toMatchObject({ n: 3, exact_total: true });
        const [national] = await q`select total_ron=0.01 exact_total from marts.national_stats where kind='spend' and year is null`;
        expect(national?.["exact_total"]).toBe(true);
        const [profiles] = await q`select count(*)::int n,sum(total_ron_split)=0.01 exact_total
          from marts.entity_profile where role='supplier' and total_ron_split>0`;
        expect(profiles).toMatchObject({ n: 3, exact_total: true });
        throw rollback;
      });
    } catch (error) {
      if (error !== rollback) throw error;
    }
    expect(await sql`select nspname from pg_namespace where nspname like ${`${prefix}_%`}`).toHaveLength(0);
  }, 30_000);

  it("reconciles profiles, national totals and source allocations without counting notices twice", async () => {
    const prefix = `marts_fixture_${process.pid}_${Date.now()}`;
    const rollback = new Error("ROLL BACK ISOLATED MARTS FIXTURE");
    try {
      await sql.begin(async (tx) => {
        for (const [schema, names] of Object.entries(tables)) {
          await tx.unsafe(`create schema ${prefix}_${schema}`);
          for (const table of names) {
            await tx.unsafe(`create table ${prefix}_${schema}.${table} as table ${schema}.${table} with no data`);
          }
        }
        const [view] = await tx`select pg_get_viewdef('marts.signal_lookup'::regclass, true) definition`;
        await tx.unsafe(`create materialized view ${prefix}_marts.signal_lookup as ${String(view!.definition).replace(/;\s*$/, "").replace(/\b(core|marts|reference|raw)\./g, `${prefix}_$1.`)} with no data`);
        const q = isolatedSql(tx as unknown as DbSql, prefix);
        await q`insert into core.entities (id, name_display, county) values
          (1,'Authority one','Cluj'), (2,'Authority two',null),
          (10,'Winner A','Cluj'), (11,'Winner B','Cluj'), (12,'Winner C','Cluj')`;
        await q`insert into core.cpv_codes (code, name_ro) values ('45000000-7','Works'), ('03000000-1','Goods')`;
        await q`insert into core.awards (id, ca_notice_id, notice_no, authority_entity_id, cpv_code, acquisition_type, ron_contract_value, state_date)
          values (1,1000,'Notice with two contracts',1,'45000000-7','Lucrari',900000,'2025-01-01'),
            (2,2000,'Framework and call-off',1,'45000000-7','Lucrari',800000,'2025-01-01'),
            (3,3000,'Standalone framework',1,'45000000-7','Lucrari',700000,'2025-01-01'),
            (4,4000,'Exclusions',1,'45000000-7','Lucrari',600000,'2025-01-01')`;
        await q`insert into core.contracts (id, ca_notice_id, contract_no, contract_value, contract_date, currency, title)
          values (100,1000,'Three winners',100.00,'2025-01-02','RON','Contract'),
            (101,1000,'Separate contract',50.00,'2025-01-03','RON','Contract'),
            (200,2000,'Framework ceiling',500.00,'2025-02-01','RON','Acord-cadru'),
            (201,2000,'Actual call-off',60.00,'2025-02-02','RON','Contract subsecvent'),
            (202,2000,'Unnamed contract',25.00,'2025-02-03','RON',null),
            (300,3000,'Standalone framework',70.00,'2025-03-01','RON','Acord cadru'),
            (400,4000,'Zero',0,'2025-04-01','RON','Contract'),
            (401,4000,'Negative',-50,'2025-04-01','RON','Contract'),
            (402,4000,'Missing value',null,'2025-04-01','RON','Contract'),
            (403,4000,'Above bound',1000000001,'2025-04-01','RON','Contract'),
            (404,4000,'Foreign currency',100,'2025-04-01','EUR','Contract'),
            (405,4000,'Unknown date',100,null,'RON','Contract')`;
        // A verified 10 EUR at 5 RON/EUR must contribute 50 RON, once.
        await q`update core.contracts set lots_caption='Lot 1' where id in (200,201,202)`;
        await q`update core.contracts set currency='EUR',original_value=10,original_currency='EUR',
          value_ron=50,currency_rate=5,amount_status='converted',raw_id=7,amount_raw_id=7 where id=101`;
        // Even a legacy field saying RON cannot override an unresolved source.
        await q`insert into core.contracts(id,ca_notice_id,contract_value,contract_date,currency,title,amount_status,raw_id,amount_raw_id)
          values(406,4000,777,'2025-04-01','RON','Inconsistent source','inconsistent',7,7)`;
        // Duplicate source winner does not create an additional allocation.
        await q`insert into core.contract_winners (contract_id, entity_id)
          select id, 10 from core.contracts
          union all select 100,11 union all select 100,12 union all select 100,10`;
        await q`insert into core.direct_acquisitions (id, authority_entity_id, supplier_entity_id, state, closing_value, finalization_date, acquisition_type, cpv_code)
          values (1,1,10,'Oferta acceptata',20,'2025-01-01','Furnizare','03000000-1'),
            (2,1,10,'Oferta refuzata',10000,'2025-01-01','Furnizare','03000000-1'),
            (3,1,10,'Oferta acceptata',0,'2025-01-01','Furnizare','03000000-1'),
            (4,1,10,'Oferta acceptata',-10,'2025-01-01','Furnizare','03000000-1'),
            (5,1,10,'Oferta acceptata',null,'2025-01-01','Furnizare','03000000-1'),
            (6,1,10,'Oferta acceptata',2000001,'2025-01-01','Furnizare','03000000-1'),
            (7,1,null,'Oferta acceptata',30,'2025-01-01','Furnizare','03000000-1'),
            (8,null,10,'Oferta acceptata',40,'2025-01-01','Furnizare','03000000-1'),
            (9,null,null,'Oferta acceptata',50,'2025-01-01','Furnizare','03000000-1'),
            (10,2,10,'Oferta acceptata',10,'2025-01-01','Furnizare','03000000-1')`;
        // 6 is taken out of the totals by a decision on its value; the others have no public id here.
        await q`update core.direct_acquisitions set sicap_da_id = 990006 where id = 6`;
        await holdDaValues(q, [990006]);

        await runMarts(q);
        const contracts = await q`select contract_id::text id, supplier_id::text supplier, closing_value::text value
          from marts.contract_transactions order by contract_id, supplier_id`;
        expect(contracts.filter((r) => r["id"] === "100").map((r) => r["value"])).toEqual(["33.33", "33.33", "33.34"]);
        expect([...new Set(contracts.map((r) => r["id"]))]).toEqual(["100", "101", "201", "202"]);
        expect(contracts.filter(r => r["id"] === "101").map(r => Number(r["value"]))).toEqual([50]);
        const [contractTotal] = await q`select sum(closing_value)::text value from marts.contract_transactions`;
        expect(Number(contractTotal?.["value"])).toBe(235);
        const [national] = await q`select total_ron::text value from marts.national_stats where kind='spend' and year is null`;
        expect(Number(national?.["value"])).toBe(385); //235 contracts +150 eligible DAs, including unknown parties.
        const [da] = await q`select n, total_ron::text value from marts.national_stats where kind='da' and year is null`;
        expect(da?.["n"]).toBe(5); expect(Number(da?.["value"])).toBe(150);
        const profiles = await q`select entity_id::text id, role, n_das, n_contracts, total_ron_split::text value
          from marts.entity_profile order by role, entity_id`;
        expect(profiles.find((r) => r["id"] === "1" && r["role"] === "authority")).toMatchObject({ n_das: 2, n_contracts: 4 });
        expect(Number(profiles.find((r) => r["id"] === "1" && r["role"] === "authority")?.["value"])).toBe(285);
        expect(Number(profiles.find((r) => r["id"] === "10" && r["role"] === "supplier")?.["value"])).toBe(238.33);
        const totals = await q`select 'type' kind, sum(total_ron)::text value from marts.spend_by_type where kind='all'
          union all select 'cpv',sum(total_ron)::text from marts.spend_by_cpv where kind='all'
          union all select role,sum(total_ron)::text from marts.spend_by_county group by role`;
        const byKind = Object.fromEntries(totals.map((r) => [String(r["kind"]),Number(r["value"])]));
        expect(byKind).toEqual({ type: 385, cpv: 385, authority: 295, supplier: 305 });
        // Missing entity IDs stay in national/source totals, not in an invented entity profile.
        expect(profiles.some((r) => r["id"] === "0" || r["id"] == null)).toBe(false);
        const [unknownCounty] = await q`select total_ron::text value from marts.spend_by_county where role='authority' and county='Necunoscut'`;
        expect(Number(unknownCounty?.["value"])).toBe(10);

        // Concentration uses known counterparties and the same allocations;
        // a second authority must not contribute to the first authority's HHI.
        const concentration = await q`select authority_entity_id::text id, distinct_suppliers,
          top_supplier_pct::text top, hhi::text hhi, total_ron::text total
          from marts.authority_concentration order by authority_entity_id`;
        expect(concentration.map(r => ({ id: r["id"], suppliers: r["distinct_suppliers"],
          top: Number(r["top"]), hhi: Number(r["hhi"]), total: Number(r["total"]) }))).toEqual([
          { id: "1", suppliers: 3, top: 0.7385, hhi: 0.5796, total: 255 },
          { id: "2", suppliers: 1, top: 1, hhi: 1, total: 10 },
        ]);

        // Preflight must preserve existing flags if canonical legal eras are absent.
        await q`insert into core.flags (id, flag_code, evidence) values (9000,'fixture_previous','{"intact":true}'::jsonb)`;
        await expect(runFlags(q)).rejects.toThrow("ceiling eras are missing or outdated");
        const [previous] = await q`select count(*)::int n from core.flags where id=9000`;
        expect(previous?.["n"]).toBe(1);
        for (const threshold of DA_CEILING_SEED_ROWS) {
          await q`insert into core.risk_thresholds (key,valid_from,valid_to,value_num,note)
            values (${threshold.key},${threshold.validFrom + "T00:00:00Z"},${threshold.validTo ? threshold.validTo + "T00:00:00Z" : null},${threshold.valueNum},'fixture')`;
        }
        const lowThresholds = {
          da_conc_min_total: 1, da_conc_min_suppliers: 1, da_conc_top_pct: 0.1,
          da_dep_min_total: 1, da_dep_top_pct: 0.1, da_dep_min_count: 1, da_year_end_min_total: 1, da_year_end_share: 0,
          award_conc_min_total: 1, award_conc_min_suppliers: 3, award_conc_top_pct: 0.1,
          award_dep_min_total: 1, award_dep_min_auth: 1, award_dep_top_pct: 0.1,
          fin_tiny_min_value: 1, fin_reliance_min_public: 1, fin_reliance_min_turnover: 1,
          fin_reliance_min_ratio: 0.1, net_admin_min_total: 1,
        };
        for (const [key,value] of Object.entries(lowThresholds)) {
          await q`insert into core.risk_thresholds (key,valid_from,value_num) values (${key},'2020-01-01',${value})`;
        }
        await q`update core.entities set cui_canonical=id::text, cui_valid=true where id in (10,11,12)`;
        await q`insert into reference.company_financials (cui,year,employees,net_turnover)
          values ('10',2025,1,1000),('11',2025,1,1000),('12',2025,1,1000)`;
        await q`insert into reference.company_reps (cui,person_key,person_name,calitate,birth_date)
          values ('10','fixture-person','Shared representative','administrator','1980-01-01'),
            ('11','fixture-person','Shared representative',null,'1980-01-01')`;
        // Audit F31: a supervisory-board seat is not legal representation, so a
        // board member shared by firms 10 and 12 must not link them. Neither do
        // insolvency or liquidation roles (rf-2026.16): administrator special
        // at 12 (administrator at 10), lichidator at 11 and 12, administrator
        // judiciar provizoriu at 10 and administrator concordatar at 11. An
        // administrator provizoriu (interim board seat, OUG 109/2011) still links.
        await q`insert into reference.company_reps (cui,person_key,person_name,calitate,birth_date)
          values ('10','fixture-board','Shared board member','membru în consiliul de supraveghere','1976-01-01'),
            ('12','fixture-board','Shared board member','membru în consiliul de supraveghere','1976-01-01'),
            ('10','fixture-person','Shared representative','administrator special','1980-01-01'),
            ('10','fixture-special','Insolvency administrator','administrator','1970-01-01'),
            ('12','fixture-special','Insolvency administrator','administrator special','1970-01-01'),
            ('11','fixture-liquidator','Liquidator','lichidator judiciar','1965-01-01'),
            ('12','fixture-liquidator','Liquidator','lichidator','1965-01-01'),
            ('10','fixture-judicial','Judicial administrator','administrator judiciar provizoriu','1968-01-01'),
            ('11','fixture-judicial','Judicial administrator','ADMINISTRATOR CONCORDATAR','1968-01-01'),
            ('11','fixture-interim','Interim board member','administrator provizoriu','1972-01-01'),
            ('12','fixture-interim','Interim board member','administrator provizoriu','1972-01-01')`;
        // Audit F37: namesakes under an ONRC placeholder or implausible birth
        // date share a person_key, which identifies nobody: no link 11–12.
        await q`insert into reference.company_reps (cui,person_key,person_name,calitate,birth_date)
          values ('11','fixture-placeholder','Placeholder namesake','lichidator judiciar','1910-01-01'),
            ('12','fixture-placeholder','Placeholder namesake','lichidator judiciar','1910-01-01'),
            ('11','fixture-placeholder-2','Second namesake','administrator','1910-10-10'),
            ('12','fixture-placeholder-2','Second namesake','administrator','1910-10-10'),
            ('11','fixture-implausible','Implausible namesake','administrator','1900-01-01'),
            ('12','fixture-implausible','Implausible namesake','administrator','1900-01-01')`;
        await q`update core.direct_acquisitions set publication_date=finalization_date-interval '30 minutes'`;
        // Refused records outside every rule; the archive now spans all of 2025,
        // which da_year_end requires before it evaluates that year.
        await q`insert into core.direct_acquisitions (id, authority_entity_id, supplier_entity_id, state, closing_value, finalization_date)
          values (11,1,10,'Oferta refuzata',1,'2024-12-30'),(12,1,10,'Oferta refuzata',1,'2026-01-02')`;
        // The financial comparison must use each contract's year, not its notice publication year.
        await q`update core.awards set state_date='2024-01-01'`;
        const report = await runFlags(q);
        // "Finalizare rapidă" is retired (rf-2026.18): DAs finalised 30 minutes after publication carry no signal.
        expect(report["da_rapid"]).toBeUndefined();
        const flags = await q`select flag_code,subject_id::text subject,evidence from core.flags`;
        const evidence = (code: string, subject: string) => flags.find((r) => r["flag_code"]===code && r["subject"]===subject)?.["evidence"] as Record<string,number>;
        // rf-2026.20: a single accepted DA is no relationship (concentration needs the top supplier
        // with at least 3 DAs over 2 years, dependence at least 5 DAs over 2 years).
        expect(evidence("da_concentration","1")).toBeUndefined();
        expect(evidence("da_dependence","10")).toBeUndefined();
        expect(evidence("da_year_end","1")["total"]).toBe(50);
        expect(evidence("award_concentration","1")["total"]).toBe(235);
        expect(evidence("award_concentration","1")["top_winner_pct"]).toBe(0.7163);
        expect(evidence("award_dependence","10")["total"]).toBe(168.33);
        expect(evidence("fin_tiny_staff","10")).toMatchObject({ total: 238.33, year: 2025 });
        expect(evidence("fin_public_reliance","10")).toMatchObject({ public_total: 238.33, revenue_total: 1000, ratio: 0.2383 });
        expect(evidence("net_shared_admin","10")).toMatchObject({ combined: 221.66, n_firms: 2 });
        expect(flags.filter(r => r["flag_code"] === "net_shared_admin")
          .map(r => [r["subject"], (r["evidence"] as Record<string, unknown>)["person"]]).sort())
          .toEqual([["10", "Shared representative"], ["11", "Interim board member"], ["11", "Shared representative"],
            ["12", "Interim board member"]]);
        // The evidence records every ONRC role the person holds at each firm.
        const personEvidence = (subject: string, person: string) => flags.find(r => r["flag_code"] === "net_shared_admin"
          && r["subject"] === subject && (r["evidence"] as Record<string, unknown>)["person"] === person)?.["evidence"];
        expect(personEvidence("10", "Shared representative")).toMatchObject({ roles: ["administrator", "administrator special"] });
        expect(personEvidence("11", "Shared representative")).toMatchObject({ roles: [] });
        expect(personEvidence("12", "Interim board member")).toMatchObject({ roles: ["administrator provizoriu"] });

        // A deliberately failing late rule proves TRUNCATE + earlier inserts roll back together.
        const [beforeFailure] = await q`select jsonb_agg(to_jsonb(f) order by flag_code,subject_id,partner_id) data from core.flags f`;
        await q`alter table core.flags add constraint fixture_reject_late_rule check (flag_code <> 'net_shared_admin') not valid`;
        await expect(runFlags(q)).rejects.toThrow("fixture_reject_late_rule");
        const [afterFailure] = await q`select jsonb_agg(to_jsonb(f) order by flag_code,subject_id,partner_id) data from core.flags f`;
        expect(afterFailure?.["data"]).toEqual(beforeFailure?.["data"]);

        // A structural-lens failure restores the table that DROP/CREATE replaced.
        await q`create table core.notice_meta (notice_no text primary key, assignment_type text, has_subsequent boolean, updated_at timestamptz)`;
        await q`insert into core.notice_meta (notice_no, assignment_type)
          values ('Framework and call-off','Acord-cadru'), ('Standalone framework','Acord-cadru')`;
        await q`insert into reference.company_financials (cui,year,employees,net_turnover) values ('10',2026,1,1000)`;
        await q`create table marts.supplier_dependency (fixture_marker text)`;
        await q`insert into marts.supplier_dependency values ('previous complete lens')`;
        const interrupted = new Error("Stop after rebuilding the slicing lens");
        await expect(runRadiografieMarts(q, { log: (message) => {
          if (message.startsWith("da_slicing:")) throw interrupted;
        } })).rejects.toBe(interrupted);
        const [lens] = await q`select fixture_marker from marts.supplier_dependency`;
        expect(lens?.["fixture_marker"]).toBe("previous complete lens");
        const radiografie = await runRadiografieMarts(q);
        expect(radiografie).toMatchObject({ supplierDependency: 3, daSlicing: 0, lotPatterns: 0, patternElsewhere: 0 });
        const [dependency] = await q`select c_frame::text frame, c_plain::text plain from marts.supplier_dependency
          where authority_id=1 and supplier_id=10`;
        // Contract roles come from the contract itself, not the whole notice:
        // an unnamed contract is not automatically a framework ceiling.
        expect(Number(dependency?.["frame"])).toBe(0);
        expect(Number(dependency?.["plain"])).toBe(168.33);
        throw rollback;
      });
    } catch (error) {
      if (error !== rollback) throw error;
    }
    const schemas = await sql`select nspname from pg_namespace where nspname like ${`${prefix}_%`}`;
    expect(schemas).toHaveLength(0);
  }, 30_000);

  // Audit F20: the DA archive starts on 2 April 2018. A year without January–March
  // (or without December) must not be read as a whole year's December share.
  it("evaluates December concentration only in years the DA archive covers from January to December", async () => {
    const prefix = `year_end_fixture_${process.pid}_${Date.now()}`;
    const rollback = Error("rollback year-end fixture");
    await expect(sql.begin(async tx => {
      await tx`select set_config('TimeZone', 'UTC', true)`;
      for (const [schema, names] of Object.entries(tables)) {
        await tx.unsafe(`create schema ${prefix}_${schema}`);
        for (const table of names) await tx.unsafe(`create table ${prefix}_${schema}.${table} as table ${schema}.${table} with no data`);
      }
      const q = isolatedSql(tx as unknown as DbSql, prefix);
      for (const threshold of DA_CEILING_SEED_ROWS) {
        await q`insert into core.risk_thresholds (key,valid_from,valid_to,value_num,note)
          values (${threshold.key},${threshold.validFrom + "T00:00:00Z"},${threshold.validTo ? threshold.validTo + "T00:00:00Z" : null},${threshold.valueNum},'fixture')`;
      }
      await q`insert into core.entities(id,name_display) values(1,'Autoritate'),(2,'Furnizor')`;
      // Each year: 50% of a 120,000 lei total in December. Instants are UTC;
      // the archive opens 2018-04-02 00:30 and closes 2020-12-30 in Romanian time.
      await q`insert into core.direct_acquisitions(id,authority_entity_id,supplier_entity_id,state,closing_value,finalization_date) values
        (1,1,2,'Oferta acceptata',60000,'2018-04-01T21:30:00Z'),(2,1,2,'Oferta acceptata',60000,'2018-12-10T10:00:00Z'),
        (3,1,2,'Oferta acceptata',60000,'2019-02-10T10:00:00Z'),(4,1,2,'Oferta acceptata',60000,'2019-12-10T10:00:00Z'),
        (5,1,2,'Oferta acceptata',60000,'2020-02-10T10:00:00Z'),(6,1,2,'Oferta acceptata',60000,'2020-12-30T10:00:00Z')`;
      const years = async () => (await q`select period from core.flags where flag_code='da_year_end' order by period`).map(r => r["period"]);
      await runFlags(q);
      // 2018 lacks January–March; 2020 is not over yet in the archive.
      expect(await years()).toEqual(["2019"]);
      // 2020-12-31 22:30 UTC is already 1 January 2021 in Romania: 2020 is complete.
      await q`insert into core.direct_acquisitions(id,authority_entity_id,supplier_entity_id,state,closing_value,finalization_date)
        values (7,1,2,'Oferta refuzata',1,'2020-12-31T22:30:00Z')`;
      await runFlags(q);
      expect(await years()).toEqual(["2019", "2020"]);
      const [evidence] = await q`select evidence from core.flags where flag_code='da_year_end' and period='2020'`;
      expect(evidence?.["evidence"]).toMatchObject({ year: 2020, total: 120000, december: 60000, december_pct: 0.5 });
      throw rollback;
    })).rejects.toBe(rollback);
  }, 30_000);
});

// Audit F03 (option C stopgap): a foreign number that passes the CUI checksum
// keeps its identity, but never another firm's ONRC representatives, MF
// balance sheet or the signals built on them. Company names are public firms;
// the ONRC names and the person are fictitious.
describe("ONRC and MF joins only through a corroborated CUI", () => {
  it("drops a foreign checksum collision and keeps Romanian firms, including one with a stray foreign country", async () => {
    const prefix = `registry_fixture_${process.pid}_${Date.now()}`;
    const rollback = Error("rollback registry fixture");
    await expect(sql.begin(async tx => {
      for (const [schema, names] of Object.entries(tables)) {
        await tx.unsafe(`create schema ${prefix}_${schema}`);
        for (const table of names) await tx.unsafe(`create table ${prefix}_${schema}.${table} as table ${schema}.${table} with no data`);
      }
      const [view] = await tx`select pg_get_viewdef('marts.signal_lookup'::regclass, true) definition`;
      await tx.unsafe(`create materialized view ${prefix}_marts.signal_lookup as ${String(view!.definition).replace(/;\s*$/, "").replace(/\b(core|marts|reference|raw)\./g, `${prefix}_$1.`)} with no data`);
      const q = isolatedSql(tx as unknown as DbSql, prefix);
      for (const threshold of DA_CEILING_SEED_ROWS) {
        await q`insert into core.risk_thresholds (key,valid_from,valid_to,value_num,note)
          values (${threshold.key},${threshold.validFrom + "T00:00:00Z"},${threshold.validTo ? threshold.validTo + "T00:00:00Z" : null},${threshold.valueNum},'fixture')`;
      }
      for (const [key, value] of Object.entries({ fin_tiny_min_value: 1, fin_reliance_min_public: 1,
        fin_reliance_min_turnover: 1, fin_reliance_min_ratio: 0.1, net_admin_min_total: 1,
        // rf-2026.26: a firm in its first three years (12, registered in 2024) against an old one (11).
        fin_young_min_public: 1, fin_young_min_ratio: 0.4 })) {
        await q`insert into core.risk_thresholds (key,valid_from,value_num) values (${key},'2020-01-01',${value})`;
      }
      // 10: Italian firm whose partita IVA passes the CUI checksum; ONRC holds an
      // unrelated SNC under that number. 11: Romanian company with a stray "DE".
      // 12: ordinary Romanian supplier without a country. 2095043: INTRASOFT
      // International, no foreign marker, in the reviewed collision manifest
      // (F03 option b): ONRC registers its CUI 16853659 as MEGASPEED TRANS.
      await q`insert into core.entities (id,name_display,name_normalized,cui_canonical,cui_valid,country_code) values
        (1,'Autoritate','autoritate',null,false,null),
        (10,'FRESIA S.P.A.','fresia s p a','1152147',true,'IT'),
        (11,'COMPANIA NATIONALA DE TRANSPORT AL ENERGIEI ELECTRICE "TRANSELECTRICA" S.A.','transelectrica','13328043',true,'DE'),
        (12,'Furnizor Exemplu S.R.L.','furnizor exemplu','12',true,null),
        (2095043,'INTRASOFT International','intrasoft international','16853659',true,null)`;
      await q`insert into reference.onrc_firm (j_number,cui,name,snapshot_date) values
        ('J1','1152147','EXEMPLU UNELTE SNC','2026-09-01'),
        ('J2','13328043','COMPANIA NATIONALA DE TRANSPORT AL ENERGIEI ELECTRICE "TRANSELECTRICA" SA','2026-09-01'),
        ('J3','12','FURNIZOR EXEMPLU SRL','2026-09-01'),
        ('J4','16853659','MEGASPEED TRANS SRL','2026-09-01')`;
      // The registration year is read from the number (firm-registry.ts): 12 is of 2024, 11 of 2010.
      await q`update reference.onrc_firm set j_number = case cui when '12' then 'J40/123/2024' else 'J40/55/2010' end where cui in ('12','13328043')`;
      await q`insert into reference.company_financials (cui,year,category,source_vintage,employees,net_turnover)
        select cui, year, 'fixture', year, 1, 1000 from unnest(array['1152147','13328043','12','16853659']) cui, unnest(array[2024,2025]) year`;
      await q`insert into reference.company_reps (j_number,cui,person_key,person_name,calitate,birth_date,snapshot_date)
        select 'J'||cui,cui,'fixture-person','Persoana Fictiva','administrator','1970-01-01','2026-09-01'
        from unnest(array['1152147','13328043','12','16853659']) cui`;
      await q`insert into core.direct_acquisitions (id,authority_entity_id,supplier_entity_id,state,closing_value,finalization_date) values
        (1,1,10,'Oferta acceptata',500,'2025-03-01'),(2,1,11,'Oferta acceptata',500,'2025-03-01'),(3,1,12,'Oferta acceptata',500,'2025-03-01'),
        (4,1,2095043,'Oferta acceptata',500,'2025-03-01')`;
      await q`insert into core.cpv_codes (code,name_ro) values ('45000000-7','Works')`;
      await q`insert into core.awards (id,ca_notice_id,notice_no,authority_entity_id,cpv_code,acquisition_type,ron_contract_value,state_date)
        values (1,1000,'CAN1',1,'45000000-7','Lucrari',600,'2024-05-01')`;
      await q`insert into core.contracts (id,ca_notice_id,contract_no,contract_value,contract_date,currency,title)
        values (100,1000,'1',300,'2024-06-01','RON','Contract'),(101,1000,'2',300,'2024-06-01','RON','Contract')`;
      await q`insert into core.contract_winners (contract_id,entity_id) values (100,10),(101,11)`;
      const corroborated = async () => Object.fromEntries((await q`select e.id::text id, ${cuiCorroborated(q, "e")} ok
        from core.entities e where e.id in (10,11,12,2095043) order by e.id`).map(r => [String(r["id"]), r["ok"]]));
      // Fail-closed before the marts build has checked any foreign-marked name.
      // The reviewed collision is never corroborated.
      expect(await corroborated()).toEqual({ "10": false, "11": false, "12": true, "2095043": false });

      await runMarts(q);
      expect(await corroborated()).toEqual({ "10": false, "11": true, "12": true, "2095043": false });
      expect((await q`select entity_id::text id, cui from marts.cui_corroborations`).map(r => [r["id"], r["cui"]]))
        .toEqual([["11", "13328043"]]);
      const profiles = await q`select entity_id::text id, employees, net_turnover::text turnover
        from marts.entity_profile where role='supplier' order by entity_id`;
      expect(profiles.map(r => [r["id"], r["employees"], r["turnover"]]))
        .toEqual([["10", null, null], ["11", 1, "1000"], ["12", 1, "1000"], ["2095043", null, null]]);

      await runFlags(q);
      const subjects = async (code: string) => (await q`select subject_id::text id from core.flags
        where flag_code=${code} order by subject_id, period`).map(r => r["id"]);
      expect(await subjects("fin_tiny_staff")).toEqual(["11", "11", "12"]);
      expect(await subjects("fin_public_reliance")).toEqual(["11", "12"]);
      // rf-2026.26: only the firm registered in 2024, for 2025, its second year: 500 lei of direct purchases against a
      // turnover of 1,000. The firm of 2010 with the same figures is not at its start.
      expect(await subjects("fin_young_reliance")).toEqual(["12"]);
      expect((await q`select period, evidence from core.flags where flag_code='fin_young_reliance'`)[0]).toMatchObject({ period: "2025",
        evidence: { year: 2025, firm_year: 2, registered_year: 2024, public_total: 500, da_total: 500, da_count: 1, turnover: 1000, ratio: 0.5 } });
      expect(await subjects("net_shared_admin")).toEqual(["11", "12"]);
      const [shared] = await q`select evidence from core.flags where flag_code='net_shared_admin' and subject_id=11`;
      expect(shared?.["evidence"]).toMatchObject({ n_firms: 2 });

      await q`create table core.notice_meta (notice_no text primary key, assignment_type text, has_subsequent boolean, updated_at timestamptz)`;
      await runRadiografieMarts(q);
      const dependency = await q`select supplier_id::text id, turn_last::text turnover, emp_last employees
        from marts.supplier_dependency order by supplier_id`;
      expect(dependency.map(r => [r["id"], r["turnover"], r["employees"]])).toEqual([["10", null, null], ["11", "1000", 1]]);

      // A corroboration belongs to the CUI that was checked.
      await q`update core.entities set cui_canonical='13328041' where id=11`;
      expect((await corroborated())["11"]).toBe(false);
      // A reviewed collision applies only to the recorded entity and CUI.
      await q`update core.entities set cui_canonical='16853650' where id=2095043`;
      expect((await corroborated())["2095043"]).toBe(true);
      throw rollback;
    })).rejects.toBe(rollback);
  }, 30_000);
});

// Plan F5 / F6a phase 2 (24 October 2026): firm columns for Ask's filters, built
// from data already imported. Firm names are fictitious.
describe("registration year, seat and main CPV division of the firms", () => {
  it("reads both ONRC formats, picks the seat deterministically, splits the map by seat and names a main division", async () => {
    const prefix = `firm_registry_fixture_${process.pid}_${Date.now()}`;
    const rollback = Error("rollback firm registry fixture");
    await expect(sql.begin(async tx => {
      await tx`select set_config('TimeZone', 'UTC', true)`;
      for (const [schema, names] of Object.entries(tables)) {
        await tx.unsafe(`create schema ${prefix}_${schema}`);
        for (const table of [...names, ...(schema === "marts" ? ["entity_flags", "flag_instances"] : [])])
          await tx.unsafe(`create table ${prefix}_${schema}.${table} as table ${schema}.${table} with no data`);
      }
      const [view] = await tx`select pg_get_viewdef('marts.signal_lookup'::regclass, true) definition`;
      await tx.unsafe(`create materialized view ${prefix}_marts.signal_lookup as ${String(view!.definition).replace(/;\s*$/, "").replace(/\b(core|marts|reference|raw)\./g, `${prefix}_$1.`)} with no data`);
      const q = isolatedSql(tx as unknown as DbSql, prefix);
      await q`insert into core.entities (id,name_display,cui_canonical,cui_valid,county,country_code,is_foreign) values
        (1,'Spitalul Judetean Cluj',null,false,'Cluj',null,false),
        (2,'Primaria Sectorului 1',null,false,'Bucuresti',null,false),
        (10,'Firma Veche SRL','10',true,'Cluj',null,false),
        (11,'Firma Noua SRL','11',true,null,'RO',false),
        (12,'Firma Mutata SRL','12',true,'Bucuresti',null,false),
        (13,'Firma Egala SRL','13',true,'Cluj',null,false),
        (14,'Firma Din SEAP SRL',null,false,'SIBIU',null,false),
        (15,'Firma Fara Sediu SRL',null,false,null,null,false),
        (16,'Exemplu Bau GmbH','16',true,'NA','DE',true),
        (17,'Esempio Costruzioni SpA',null,false,null,'IT',false),
        (18,'PFA Popescu Ion','18',true,null,null,false),
        (19,'Firma Fara Judet Nou SRL','19',true,'Timis',null,false),
        (20,'Firma Mare SRL','20',true,'Cluj',null,false),
        (21,'Firma Nehotarata SRL','21',true,'Cluj',null,false),
        (22,'Firma Renumerotata SRL','22',true,'Bucuresti',null,false)`;
      // 12: a seat move (Bucharest 2010, Ilfov 2023); 13: two old 2015 numbers from two
      // county offices, one of them the SEAP county (the higher sequence, 100, is lower
      // as text than 99); 16: a foreign firm whose name ONRC corroborates; 18: a PFA (F);
      // 19: the latest number names no county; 21: two old 2015 numbers, neither in the
      // SEAP county (undecided); 22: an old and a new 2024 number (the new one is later).
      const registry = [
        // The fifth value is the registration day (migration 0109), where the fixture gives one.
        ["J12/345/2004", "10", "FIRMA VECHE SRL", "Cluj", "2004-03-15"],
        ["J2024000123408", "11", "FIRMA NOUA SRL", "Bucureşti", "2024-08-14"],
        // A seat move registers the firm again: the oldest day is the registration.
        ["J40/1000/2010", "12", "FIRMA MUTATA SRL", "Bucureşti", "2010-05-20"],
        ["J2023000555123", "12", "FIRMA MUTATA SRL", "Ilfov", "2023-02-01"],
        ["J12/99/2015", "13", "FIRMA EGALA SRL", "Cluj"],
        ["J05/100/2015", "13", "FIRMA EGALA SRL", "Bihor"],
        ["J40/16/2016", "16", "EXEMPLU BAU SRL", "Bucureşti"],
        ["F12/661/2014", "18", "POPESCU ION PERSOANA FIZICA AUTORIZATA", "Cluj", "2014-06-01"],
        // A day after the snapshot, or before the register's start, is not read.
        ["J35/5/2001", "19", "FIRMA FARA JUDET NOU SRL", "Timiş", "2001-01-10"],
        ["J2025000001001", "19", "FIRMA FARA JUDET NOU SRL", "", "2026-12-01"],
        ["J12/7/2019", "20", "FIRMA MARE SRL", "Cluj"],
        ["J05/7/2015", "21", "FIRMA NEHOTARATA SRL", "Bihor", "1989-12-31"],
        ["J02/8/2015", "21", "FIRMA NEHOTARATA SRL", "Arad", "2015-04-04"],
        ["J40/50000/2024", "22", "FIRMA RENUMEROTATA SRL", "Bucureşti", "2024-11-02"],
        ["J2024000001123", "22", "FIRMA RENUMEROTATA SRL", "Ilfov", "2024-11-20"],
      ] as const;
      const loadRegistry = async (rows: readonly (readonly [string, string, string, string, string?])[]) => {
        await q`delete from reference.onrc_firm`;
        for (const [j, cui, name, county, day] of rows)
          await q`insert into reference.onrc_firm (j_number,cui,name,county,snapshot_date,registered_on) values (${j},${cui},${name},${county},'2026-07-08',${day ?? null})`;
      };
      await loadRegistry(registry);
      await q`insert into core.cpv_codes (code,name_ro) values ('45000000-7','Lucrări'),('44000000-0','Materiale'),('33600000-6','Medicamente'),('33100000-1','Echipamente'),('09100000-0','Combustibili')`;
      // Per firm, the main-division case: 10 45 (60%); 11 33 (two classes); 12 an exact
      // 50/50 tie; 13 no half; 14 half in 45, half without CPV; 15 the 2.5M DA is taken out
      // by a decision on its value, outside the profile, so 09; 20 only such a DA (no profile).
      await q`insert into core.direct_acquisitions (id,sicap_da_id,authority_entity_id,supplier_entity_id,state,closing_value,finalization_date,cpv_code) values
        (1,9001,1,10,'Oferta acceptata',60,'2025-03-01','45000000-7'),(2,9002,1,10,'Oferta acceptata',40,'2025-03-01','44000000-0'),
        (3,9003,1,11,'Oferta acceptata',30,'2025-03-01','33600000-6'),(4,9004,2,11,'Oferta acceptata',20,'2025-03-01','33100000-1'),
        (5,9005,1,12,'Oferta acceptata',50,'2025-03-01','45000000-7'),(6,9006,1,12,'Oferta acceptata',50,'2025-03-01','44000000-0'),
        (7,9007,1,13,'Oferta acceptata',40,'2025-03-01','45000000-7'),(8,9008,1,13,'Oferta acceptata',30,'2025-03-01','44000000-0'),
        (9,9009,1,13,'Oferta acceptata',30,'2025-03-01','33600000-6'),
        (10,9010,1,14,'Oferta acceptata',50,'2025-03-01','45000000-7'),(11,9011,1,14,'Oferta acceptata',50,'2025-03-01',null),
        (12,9012,1,15,'Oferta acceptata',2500000,'2025-03-01','45000000-7'),(13,9013,1,15,'Oferta acceptata',5,'2025-03-01','09100000-0'),
        (14,9014,1,16,'Oferta acceptata',70,'2025-03-01','45000000-7'),(15,9015,1,17,'Oferta acceptata',80,'2025-03-01','45000000-7'),
        (16,9016,1,18,'Oferta acceptata',90,'2025-03-01','45000000-7'),(17,9017,1,19,'Oferta acceptata',10,'2025-03-01','45000000-7'),
        (18,9018,1,null,'Oferta acceptata',7,'2025-03-01','45000000-7'),(19,9019,1,20,'Oferta acceptata',3000000,'2025-03-01','45000000-7'),
        (20,9020,1,10,'Oferta refuzata',1000,'2025-03-01','09100000-0'),
        (21,9021,2,21,'Oferta acceptata',4,'2025-03-01','45000000-7'),(22,9022,2,22,'Oferta acceptata',6,'2025-03-01','45000000-7')`;
      await holdDaValues(q, [9012, 9019]);
      // A consortium contract in Cluj: Firma Veche (Cluj) and Firma Mutata (now Ilfov).
      await q`insert into core.awards (id,ca_notice_id,notice_no,authority_entity_id,cpv_code,acquisition_type,ron_contract_value,state_date)
        values (1,1000,'CAN-SEAT',1,'45000000-7','Lucrari',100,'2025-01-10')`;
      await q`insert into core.contracts (id,ca_notice_id,contract_no,contract_value,contract_date,currency,title)
        values (100,1000,'1',100,'2025-02-01','RON','Contract')`;
      await q`insert into core.contract_winners (contract_id,entity_id) values (100,10),(100,12)`;

      const seats = async () => (await q`select entity_id::int id, role, registered_year, seat_county, seat_source
        from marts.entity_profile order by entity_id, role`).map(r => [r["id"], r["role"], r["registered_year"], r["seat_county"], r["seat_source"]]);
      const report = await runMarts(q);
      const expected = [
        [1, "authority", null, null, null], [2, "authority", null, null, null],
        [10, "supplier", 2004, "Cluj", "onrc"], [11, "supplier", 2024, "Bucuresti", "onrc"],
        [12, "supplier", 2010, "Ilfov", "onrc"], [13, "supplier", 2015, "Cluj", "onrc"],
        [14, "supplier", null, "Sibiu", "seap"], [15, "supplier", null, null, null],
        [16, "supplier", null, null, "foreign"], [17, "supplier", null, null, "foreign"],
        [18, "supplier", 2014, "Cluj", "onrc"], [19, "supplier", 2001, "Timis", "seap"],
        [21, "supplier", 2015, "Cluj", "seap"], [22, "supplier", 2024, "Ilfov", "onrc"],
      ];
      expect(await seats()).toEqual(expected);
      expect(report.firmRegistry).toEqual({ registeredYear: 8, registeredOn: 7, seat: { onrc: 6, seap: 3, foreign: 2, unknown: 1 } });
      // The registration day (0109): the oldest readable one of the CUI; 13 has none in the register.
      expect((await q`select entity_id::int id, registered_on::text registered from marts.entity_profile where role = 'supplier' and registered_on is not null order by 1`)
        .map(r => [r["id"], r["registered"]])).toEqual([[10, "2004-03-15"], [11, "2024-08-14"], [12, "2010-05-20"], [18, "2014-06-01"], [19, "2001-01-10"], [21, "2015-04-04"], [22, "2024-11-02"]]);
      // The processing run keeps what the seat steps cost (stages.marts in the refresh's validation).
      expect(report.firmRegistryMs).toBeGreaterThanOrEqual(0);
      expect(report.spendByCountyMs).toBeGreaterThanOrEqual(0);
      // /harta's firms sit in their seat (owner-seat-switch): 12 and 22 in Ilfov, not București; 11 and 18, without a
      // SEAP county, in theirs; the foreign 16 and 17 apart; 15 unknown. The institutions keep their own county.
      const spend = async (role: string) => Object.fromEntries((await q`select county, n, total_ron from marts.spend_by_county where role = ${role}`)
        .map(r => [String(r["county"]), [Number(r["n"]), Number(r["total_ron"])]]));
      expect(await spend("supplier")).toEqual({
        Cluj: [4, 344], Bucuresti: [1, 50], Ilfov: [2, 156], Sibiu: [1, 100], Timis: [1, 10], "Străinătate": [2, 150], Necunoscut: [1, 5],
      });
      expect(await spend("authority")).toEqual({ Cluj: [1, 792], Bucuresti: [1, 30] });
      // The SQL reads each number as onrcRegistration does.
      expect(registry.map(([j]) => onrcRegistration(j)?.year)).toEqual([2004, 2024, 2010, 2023, 2015, 2015, 2016, 2014, 2001, 2025, 2019, 2015, 2015, 2024, 2024]);
      // Deterministic: the register loaded in reverse order gives the same seats.
      await loadRegistry([...registry].reverse());
      await q`update marts.entity_profile set registered_year = null, seat_county = null, seat_source = null`;
      await applyFirmRegistry(q as unknown as Parameters<typeof applyFirmRegistry>[0]);
      expect(await seats()).toEqual(expected);

      const transactions = await buildTransactionMarts(q as unknown as Parameters<typeof buildTransactionMarts>[0]);
      expect(transactions.mapCountyMs).toBeGreaterThanOrEqual(0);
      const columns = (await tx`select column_name from information_schema.columns
        where table_schema = ${prefix + "_marts"} and table_name = 'agg_map_county' order by ordinal_position`).map(r => r["column_name"]);
      expect(columns).toEqual(["county", "v_plaf", "n_plaf", "v_all", "n_all", ...AGG_MAP_COUNTY_SEAT_COLUMNS]);
      const map = Object.fromEntries((await q`select * from marts.agg_map_county`).map(r => [String(r["county"]),
        Object.fromEntries(Object.entries(r).filter(([k]) => k !== "county").map(([k, v]) => [k, Number(v)]))]));
      // Cluj: same = 10 (100 + its 50 of the contract), 13 (100) and 18 (90); other = 11
      // (30, in București), 12 (100 + 50, now Ilfov), 14 (100, Sibiu), 19 (10);
      // foreign = 16, 17; unknown = 15 (5) and the DA without supplier (7). 15's 2.5M and
      // 20's 3M, taken out by a decision on their value, are not in the mart: the `all`
      // columns equal the `plaf` ones (the names date from the bound of 2 mil. lei).
      expect(map["Cluj"]).toMatchObject({
        v_plaf: 792, n_plaf: 18, v_all: 792, n_all: 18,
        v_plaf_same: 340, n_plaf_same: 7, v_plaf_other: 290, n_plaf_other: 7, v_plaf_bucuresti: 30, n_plaf_bucuresti: 1,
        v_plaf_foreign: 150, n_plaf_foreign: 2, v_plaf_unknown: 12, n_plaf_unknown: 2,
        v_all_same: 340, n_all_same: 7, v_all_unknown: 12, n_all_unknown: 2,
      });
      // In București a București firm is 'same', never 'bucuresti'; 21 (Cluj) and 22 (Ilfov) are other.
      expect(map["Bucuresti"]).toMatchObject({ v_plaf: 30, v_plaf_same: 20, v_plaf_other: 10, v_plaf_bucuresti: 0 });
      for (const county of Object.values(map))
        for (const scope of ["plaf", "all"])
          expect(["same", "other", "foreign", "unknown"].reduce((sum, seat) => sum + county[`v_${scope}_${seat}`]!, 0)).toBe(county[`v_${scope}`]);

      await runFlagMarts(q, { transactions: false });
      expect((await q`select entity_id::int id, role, main_cpv_div from marts.entity_flags order by entity_id, role`).map(r => [r["id"], r["role"], r["main_cpv_div"]]))
        .toEqual([[1, "authority", null], [2, "authority", null], [10, "supplier", "45"], [11, "supplier", "33"], [12, "supplier", null],
          [13, "supplier", null], [14, "supplier", "45"], [15, "supplier", "09"], [16, "supplier", "45"], [17, "supplier", "45"],
          [18, "supplier", "45"], [19, "supplier", "45"], [21, "supplier", "45"], [22, "supplier", "45"]]);
      throw rollback;
    })).rejects.toBe(rollback);
    expect(await sql`select nspname from pg_namespace where nspname like ${`${prefix}_%`}`).toHaveLength(0);
  }, 30_000);
});

describe('approved publication identity in actual statistical builders',()=>{
 it.each([false,true])('counts once, preserves publications, and protects source changes (framework=%s)',async framework=>{
  const prefix=`identity_marts_${process.pid}_${Date.now()}`;
  const rollback=Error('rollback identity fixture');
  await expect(sql.begin(async tx=>{
   for(const [schema,names] of Object.entries(tables)){
    await tx.unsafe(`create schema ${prefix}_${schema}`);
    for(const table of names)await tx.unsafe(`create table ${prefix}_${schema}.${table} as table ${schema}.${table} with no data`);
   }
   const q=isolatedSql(tx as unknown as DbSql,prefix);
   const {assessed,archives}=await seedVerifiedIdentity(q,{framework,calloff:framework});
   const representative=framework?'3':'1';
   const expectedValue=framework?'20.00':'100.00';
   await approveContractIdentities(q,[assessed],archives,'Idempotent repeat');
   expect((await q`select count(*)::int n from marts.contract_identity_decisions`)[0]!.n).toBe(1);
   await q`set local time zone 'America/Los_Angeles'`;
   expect((await readContractIdentityQuality(q)).valid).toBe(true);
   await runMarts(q);
   const amounts=await q`select contract_id::text,closing_value::text from marts.contract_transactions`;
   expect(amounts).toEqual([{contract_id:representative,closing_value:expectedValue}]);
   expect((await q`select count(*)::int n from core.contracts where id in (1,2)`)[0]!.n).toBe(2);
   expect((await q`select total_ron_split::text from marts.entity_profile where role='authority'`)[0]!.total_ron_split).toBe(expectedValue);
   // A changed original amount blocks dependent builders; last mart remains.
   await q`update core.contracts set contract_value=101 where id=2`;
   expect((await readContractIdentityQuality(q)).staleMembers).toBe(1);
   await expect(runMarts(q)).rejects.toThrow('require review');
   expect(await q`select contract_id::text,closing_value::text from marts.contract_transactions`).toEqual(amounts);
   await q`update core.contracts set contract_value=100 where id=2`;
   await q`update core.contracts set raw_id=99 where id=2`;
   expect((await readContractIdentityQuality(q)).staleMembers).toBe(1);
   await q`update core.contracts set raw_id=4 where id=2`;
   await q`update core.entities set cui_canonical='9999' where id=10`;
   expect((await readContractIdentityQuality(q)).staleMembers).toBe(2);
   await q`update core.entities set cui_canonical='15219174' where id=10`;
   // Newly seen publication of the same notice must be reviewed, not counted twice.
   await q`insert into core.awards(id,ca_notice_id,notice_no) values(9,900,'CAN-test')`;
   expect((await readContractIdentityQuality(q)).staleMembers).toBe(2);
   await q`delete from core.awards where id=9`;
   await q`update marts.contract_identity_candidates set active=false`;
   expect((await readContractIdentityQuality(q)).invalidDecisions).toBe(1);
   throw rollback;
  })).rejects.toBe(rollback);
 });
});

// The risk score (rf-2026.20, owner decisions of 3 November 2026): the DA
// rules, the buyer's regime and the score marts.entity_flags gets from
// applyProfileScores (flags/score.ts). Ceilings in 2024: 270.120 lei
// goods/services, 900.400 lei works; in 2020: 135.060 lei goods/services.
// Every name is fictitious.
describe("risk score rules and profile score (rf-2026.20)", () => {
  // rf-2026.27 (owner, 20 December 2026): an offline acquisition (an award notice) counts in the profile and in the
  // rules that add up money, in the year its notice was published; the rules about a ceiling or a day keep reading
  // the catalogue alone, and a notice that repeats a catalogue record counts nowhere. Nor does one that repeats a
  // contract from a procedure (rf-2026.28).
  it("reads the offline acquisitions in the profile and the money rules, not in the ceiling rules (rf-2026.27)", async () => {
    const prefix = `offline_rules_fixture_${process.pid}_${Date.now()}`;
    const rollback = Error("rollback offline rules fixture");
    await expect(sql.begin(async tx => {
      await tx`select set_config('TimeZone', 'UTC', true)`;
      for (const [schema, names] of Object.entries(tables)) {
        await tx.unsafe(`create schema ${prefix}_${schema}`);
        for (const table of [...names, ...(schema === "marts" ? ["entity_flags", "flag_instances"] : [])])
          await tx.unsafe(`create table ${prefix}_${schema}.${table} as table ${schema}.${table} with no data`);
      }
      const [view] = await tx`select pg_get_viewdef('marts.signal_lookup'::regclass, true) definition`;
      await tx.unsafe(`create materialized view ${prefix}_marts.signal_lookup as ${String(view!.definition).replace(/;\s*$/, "").replace(/\b(core|marts|reference|raw)\./g, `${prefix}_$1.`)} with no data`);
      const q = isolatedSql(tx as unknown as DbSql, prefix);
      for (const threshold of DA_CEILING_SEED_ROWS) {
        await q`insert into core.risk_thresholds (key,valid_from,valid_to,value_num,note)
          values (${threshold.key},${threshold.validFrom + "T00:00:00Z"},${threshold.validTo ? threshold.validTo + "T00:00:00Z" : null},${threshold.valueNum},'fixture')`;
      }
      for (const [id, name] of [[1, "Primaria Comunei Alfa"], [10, "Furnizor 10 SRL"], [11, "Furnizor 11 SRL"], [12, "Furnizor 12 SRL"], [13, "Furnizor 13 SRL"]] as [number, string][])
        await q`insert into core.entities (id,name_display,name_normalized) values (${id},${name},${name.toLowerCase()})`;
      const goods = "30190000-7";
      // The catalogue: two offers of the pair (1, 10) in 2024, under the three a repeated purchase needs; three of
      // firm 12 in 2023 (120,000 lei: under what dependence needs); a refused one that closes 2024 in the archive.
      await q`insert into core.direct_acquisitions (id,sicap_da_id,authority_entity_id,supplier_entity_id,state,closing_value,estimated_value_ron,cpv_code,publication_date,finalization_date) values
        (1,900001,1,10,'Oferta acceptata',100000,100000,${goods},'2024-03-04T09:00:00Z','2024-03-05T09:00:00Z'),
        (2,900002,1,10,'Oferta acceptata',100000,100000,${goods},'2024-05-04T09:00:00Z','2024-05-05T09:00:00Z'),
        (7,900007,1,12,'Oferta acceptata',40000,40000,null,'2023-03-04T09:00:00Z','2023-03-05T09:00:00Z'),
        (8,900008,1,12,'Oferta acceptata',40000,40000,null,'2023-04-04T09:00:00Z','2023-04-05T09:00:00Z'),
        (9,900009,1,12,'Oferta acceptata',40000,40000,null,'2023-05-04T09:00:00Z','2023-05-05T09:00:00Z'),
        (20,900020,1,10,'Oferta refuzata',1,1,null,'2025-01-04T09:00:00Z','2025-01-05T09:00:00Z')`;
      // Offline: 3 would be the pair's third purchase; 4 repeats the catalogue record 2; 5 is at 98% of the ceiling;
      // 6 is above it, in December (41% of the institution's year, were it counted); 10–12 are firm 12's in 2024.
      await q`insert into core.direct_acquisitions (id,sicap_da_id,authority_entity_id,supplier_entity_id,state,closing_value,cpv_code,publication_date,award_notice_id,catalog_twin_da_id) values
        (3,-100000003,1,10,'Publicat',100000,${goods},'2024-09-10T09:00:00Z',100000003,null),
        (4,-100000004,1,10,'Publicat',100000,${goods},'2024-05-20T09:00:00Z',100000004,2),
        (5,-100000005,1,11,'Publicat',265000,${goods},'2024-10-10T09:00:00Z',100000005,null),
        (6,-100000006,1,11,'Publicat',400000,${goods},'2024-12-10T09:00:00Z',100000006,null),
        (10,-100000010,1,12,'Publicat',50000,null,'2024-02-10T09:00:00Z',100000010,null),
        (11,-100000011,1,12,'Publicat',50000,null,'2024-03-10T09:00:00Z',100000011,null),
        (12,-100000012,1,12,'Publicat',50000,null,'2024-04-10T09:00:00Z',100000012,null)`;
      // rf-2026.28 (owner, 20 December 2026): firm 13 has a contract from a procedure, and two offline notices of
      // exactly its value: 13, four days after the contract, is the contract published twice and counts nowhere;
      // 14, weeks later, is one notice too many for one contract and counts.
      await q`insert into core.awards (id,ca_notice_id,authority_entity_id) values (1,5000,1)`;
      await q`insert into core.contracts (id,ca_notice_id,contract_date,contract_value,currency,title) values (500,5000,'2024-06-01T09:00:00Z',80000,'RON','Contract furnizare')`;
      await q`insert into core.contract_winners (contract_id,entity_id) values (500,13)`;
      await q`insert into core.direct_acquisitions (id,sicap_da_id,authority_entity_id,supplier_entity_id,state,closing_value,cpv_code,publication_date,award_notice_id) values
        (13,-100000013,1,13,'Publicat',80000,null,'2024-06-05T09:00:00Z',100000013),
        (14,-100000014,1,13,'Publicat',80000,null,'2024-06-25T09:00:00Z',100000014)`;
      await runMarts(q);
      expect((await q`select id::int id, contract_twin_id::int twin from core.direct_acquisitions where award_notice_id is not null and contract_twin_id is not null`)
        .map(r => [r["id"], r["twin"]])).toEqual([[13, 500]]);
      expect((await q`select role, n_das::int n, n_contracts::int c, total_ron_split::float8 v from marts.entity_profile where entity_id = 13`)
        .map(r => [r["role"], r["n"], r["c"], r["v"]])).toEqual([["supplier", 1, 1, 160000]]);
      await runFlags(q);
      // The rules about a ceiling or a day read the catalogue alone: no repeated purchase from two offers, no price
      // just under the ceiling, nothing above it, no December.
      expect(await q`select flag_code from core.flags where flag_code in ('da_split','da_round','da_above_ceiling','da_year_end')`).toHaveLength(0);
      // A rule that adds up money reads them: firm 12 depends on the institution only with its offline sales
      // (270,000 lei in six acquisitions over two years; the catalogue alone holds 120,000 lei in one year).
      const dependence = await q`select subject_id::int s, partner_id::int a, evidence from core.flags where flag_code='da_dependence'`;
      expect(dependence.map(r => [r["s"], r["a"]])).toEqual([[12, 1]]);
      expect(dependence[0]!["evidence"]).toMatchObject({ total: 270000, top_authority: 1, top_authority_count: 6, top_authority_years: 2, top_authority_pct: 1 });
      await runFlagMarts(q);
      // The publication checks: the profiles agree with the rollups by year (the check that stopped the run of
      // 20 December 2026), and the groups' recorded ids still reconcile.
      expect((await validatePriceTwins(q, { flagMartsRebuilt: true })).find(c => c.check === "price_twins_entity_flags")).toMatchObject({ passed: true });
      expect((await validateBatch1Snapshot(q, { fullProfiles: true, allAnnual: true })).find(c => c.check === "annual_signal_source_membership")).toMatchObject({ passed: true });
      // The profile: every catalogue offer and every offline acquisition that is not a repeat.
      expect((await q`select entity_id::int e, role, n_das::int n, total_ron::float8 v from marts.entity_flags order by 1, 2`).map(r => [r["e"], r["role"], r["n"], r["v"]]))
        .toEqual([[1, "authority", 12, 1315000], [10, "supplier", 3, 300000], [11, "supplier", 2, 665000], [12, "supplier", 6, 270000], [13, "supplier", 1, 80000]]);
      throw rollback;
    })).rejects.toBe(rollback);
    expect(await sql`select nspname from pg_namespace where nspname like ${`${prefix}_%`}`).toHaveLength(0);
  }, 60_000);
  it("flags the sharper DA signals, the safe above-ceiling scope and writes each profile's score", async () => {
    const prefix = `risk_score_fixture_${process.pid}_${Date.now()}`;
    const rollback = Error("rollback risk score fixture");
    await expect(sql.begin(async tx => {
      await tx`select set_config('TimeZone', 'UTC', true)`;
      for (const [schema, names] of Object.entries(tables)) {
        await tx.unsafe(`create schema ${prefix}_${schema}`);
        for (const table of [...names, ...(schema === "marts" ? ["entity_flags", "flag_instances"] : [])])
          await tx.unsafe(`create table ${prefix}_${schema}.${table} as table ${schema}.${table} with no data`);
      }
      const q = isolatedSql(tx as unknown as DbSql, prefix);
      for (const threshold of DA_CEILING_SEED_ROWS) {
        await q`insert into core.risk_thresholds (key,valid_from,valid_to,value_num,note)
          values (${threshold.key},${threshold.validFrom + "T00:00:00Z"},${threshold.validTo ? threshold.validTo + "T00:00:00Z" : null},${threshold.valueNum},'fixture')`;
      }
      const entities: [number, string][] = [
        [1, "Primaria Comunei Alfa"], [20, "Primaria Orasului Delta"], [21, "Compania Municipala Epsilon SA"],
        [22, "Serviciul Public de Apa Zeta"], [60, "Scoala Gimnaziala Eta"], [61, "Directia Lambda"],
        [70, "Scoala Gimnaziala Nr 1 Teta"], [71, "Scoala Gimnaziala Nr 2 Teta"], [80, "Directia Iota"], [90, "Spitalul Kappa"],
        [37, "Unifarm SA"], [23, "Clinica Omega SRL"], [24, "Asociatia Theta"],
        [25, "Asociatia de Dezvoltare Intercomunitara Iota"], [46, "SADP Omicron SRL"],
        ...[10, 11, 12, 13, 14, 31, 32, 33, 34, 35, 36, 38, 39, 40, 41, 42, 43, 44, 45, 50, 51, 52, 53, 99].map((id): [number, string] => [id, `Furnizor ${id} SRL`]),
      ];
      for (const [id, name] of entities)
        await q`insert into core.entities (id,name_display,name_normalized) values (${id},${name},${name.toLowerCase()})`;
      // [id, authority, supplier, closing, cpv, publication]; the estimate equals the closing value unless given.
      const goods = "30190000-7", works = "45233140-2", march = "2024-03-04T09:00:00Z";
      const das: [number, number, number, number, string | null, string, number?][] = [
        // da_round from 96% of the ceiling, strictly under it (authority 1, one DA per firm: no repeated purchases).
        [101, 1, 10, 259_400, goods, march], [102, 1, 11, 270_119, goods, march], [103, 1, 12, 259_000, goods, march],
        [104, 1, 13, 270_120, goods, march], [105, 1, 14, 1_000, goods, march],
        [106, 1, 42, 400_000, goods, march], [107, 1, 43, 1_000_000, works, march],
        // da_above_ceiling: more than 1.1 × the ceiling, only where the known exceptions cannot apply.
        [201, 20, 31, 400_000, goods, march], [202, 20, 32, 1_000_000, works, march], [203, 20, 33, 400_000, goods, "2020-05-20T09:00:00Z"],
        [204, 20, 34, 290_000, goods, march], // 1.07 × the ceiling
        [205, 20, 35, 400_000, "85121000-3", march], // Annex 2 (own procedure)
        [206, 20, 36, 400_000, "33600000-6", march], // CPV 33 (central purchasing)
        [207, 20, 37, 400_000, goods, march], // Unifarm
        [208, 20, 38, 400_000, "44110000-4", march], // building-like goods under the works ceiling
        [209, 20, 39, 850_000, goods, march], // 90–100% of the works ceiling
        [210, 20, 40, 400_000, goods, march, 150_000], // more than twice the estimate
        [211, 20, 41, 400_000, goods, "2020-03-15T09:00:00Z"], // 26.02–14.05.2020
        // The buyer's regime: a municipal company and a public water service are bound by the
        // ceilings (Legea 99 art. 12(4)); a private company and a private association are not
        // verified; an association of UATs (ADI) is a contracting authority.
        [212, 21, 44, 400_000, goods, march], [213, 22, 45, 400_000, goods, march],
        [214, 23, 44, 400_000, goods, march], [215, 24, 45, 400_000, goods, march], [216, 25, 44, 400_000, goods, march],
        // The commune's own firm (in-house): no score as a supplier.
        [217, 61, 46, 1_000, null, march],
        // da_year_end: 2024's December share against the same kind in the same year (no CPV: no ceiling rules).
        [301, 70, 99, 80_000, null, "2024-03-10T09:00:00Z"], [302, 70, 99, 120_000, null, "2024-12-10T09:00:00Z"],
        [303, 71, 99, 100_000, null, "2024-03-10T09:00:00Z"], [304, 71, 99, 100_000, null, "2024-12-10T09:00:00Z"],
        [305, 80, 99, 100_000, null, "2024-03-10T09:00:00Z"], [306, 80, 99, 100_000, null, "2024-12-10T09:00:00Z"],
        [307, 90, 99, 140_000, null, "2024-03-10T09:00:00Z"], [308, 90, 99, 60_000, null, "2024-12-10T09:00:00Z"],
        // da_dependence: ≥ 70% of the firm's sales, ≥ 5 DAs over at least two years with the main institution.
        ...Array.from({ length: 20 }, (_, i): [number, number, number, number, null, string] => [401 + i, 60, 50, 30_000, null, i < 10 ? "2023-04-10T09:00:00Z" : "2024-04-10T09:00:00Z"]),
        ...Array.from({ length: 4 }, (_, i): [number, number, number, number, null, string] => [421 + i, 60, 51, 70_000, null, "2024-04-10T09:00:00Z"]),
        ...Array.from({ length: 5 }, (_, i): [number, number, number, number, null, string] => [425 + i, 60, 52, 49_000, null, "2024-04-10T09:00:00Z"]),
        ...Array.from({ length: 5 }, (_, i): [number, number, number, number, null, string] => [430 + i, 60, 53, 60_000, null, "2024-04-10T09:00:00Z"]),
        [435, 61, 53, 100_000, null, "2024-04-10T09:00:00Z"],
      ];
      for (const [id, authority, supplier, closing, cpv, publication, estimate] of das)
        await q`insert into core.direct_acquisitions (id,sicap_da_id,authority_entity_id,supplier_entity_id,state,closing_value,estimated_value_ron,cpv_code,publication_date,finalization_date)
          values (${id},${900_000 + id},${authority},${supplier},'Oferta acceptata',${closing},${estimate ?? closing},${cpv},${publication},${publication}::timestamptz + interval '1 day')`;
      // A refused record on 5 January 2025 closes 2024 in the archive, so December 2024 is evaluated.
      await q`insert into core.direct_acquisitions (id,sicap_da_id,authority_entity_id,supplier_entity_id,state,closing_value,finalization_date)
        values (902,900902,1,10,'Oferta refuzata',1,'2025-01-05T09:00:00Z')`;

      const report = await runFlags(q);
      expect(report["da_rapid"]).toBeUndefined();
      const subjects = async (code: string) => (await q`select subject_id::int s from core.flags where flag_code=${code} order by subject_id`).map(r => r["s"]);
      // 96% and 99,99% of 270.120 lei; 95,9% and exactly the ceiling are not.
      expect(await subjects("da_round")).toEqual([101, 102]);
      // Above the ceiling: the two at authority 1, three of authority 20's eleven (the 2020 one after the COVID window),
      // the municipal company, the water service and the ADI; not the private clinic or the association.
      expect(await subjects("da_above_ceiling")).toEqual([106, 107, 201, 202, 203, 212, 213, 216]);
      const [above] = await q`select evidence from core.flags where flag_code='da_above_ceiling' and subject_id=201`;
      expect(above?.["evidence"]).toMatchObject({ closing: 400000, ceiling: 270120, ratio: 1.4808, works_ceiling: 900400 });
      // Firms 51, 52 and 53 sold to institution 60 in 2024 only.
      expect(await subjects("da_dependence")).toEqual([50]);
      const [dependence] = await q`select evidence from core.flags where flag_code='da_dependence'`;
      expect(dependence?.["evidence"]).toMatchObject({ total: 600000, top_authority_pct: 1, top_authority: 60, top_authority_count: 20 });
      // 50% in December: flagged at a 'alta' institution (its peers buy nothing in December: the 35% floor), not at a school
      // (59%: the other school has 60%); a lone hospital at 30% stays under the 35% floor.
      const yearEnd = await q`select subject_id::int s, period, evidence from core.flags where flag_code='da_year_end' order by subject_id`;
      expect(yearEnd.map(r => [r["s"], r["period"]])).toEqual([[70, "2024"], [80, "2024"]]);
      expect(yearEnd[0]!["evidence"]).toMatchObject({ kind: "scoala", december_pct: 0.6, peer_p95: 0.59, threshold: 0.59 });
      expect(yearEnd[1]!["evidence"]).toMatchObject({ kind: "alta", december_pct: 0.5, peer_p95: 0.35, threshold: 0.35 });
      expect(await subjects("da_split")).toEqual([]);
      expect(await subjects("da_concentration")).toEqual([]);

      await runFlagMarts(q, { transactions: false });
      const profiles = Object.fromEntries((await q`select entity_id::int e, role, score, score_raw, score_parts, score_note, n_flags, flags
        from marts.entity_flags order by entity_id, role`).map(r => [`${r["e"]}:${r["role"]}`, r]));
      // rf-2026.22 (S4b): no score under 10 DAs — authority 1 (7 DAs) and firm 44 (3 DAs) keep their signals in
      // core.flags but have no score.
      // Authority 20 (11 DAs, 5,34 mil. lei): three events (strength 2), a third of its value (3); the evidence cap
      // for sums is the value's (3), so 2.
      expect(profiles["20:authority"]).toMatchObject({ score: 40, n_flags: 1, flags: ["da_above_ceiling"],
        score_parts: { da_above_ceiling: { x: 2, pts: 40, n: 3, events: 3, value: 1800000, share: 0.3371 } } });
      expect(profiles["20:authority"]!["score_raw"]).toBeCloseTo(40, 4);
      // The firm holds 42,1% of its institution's DA value: strength 2 + (0,421 − 0,2) / 0,3 = 2,737, held at the
      // count cap of its 20 DAs (2; a share, not a sum), in the relation family; no capture (S2).
      expect(profiles["50:supplier"]).toMatchObject({ score: 40, n_flags: 1, flags: ["da_dependence"],
        score_parts: { da_dependence: { x: 2, pts: 40, share: 1, partnerShare: 0.4211, partnerId: "60" } } });
      expect(profiles["50:supplier"]!["score_parts"]["da_dependence"]).not.toHaveProperty("capture");
      expect(profiles["50:supplier"]!["score_raw"]).toBeCloseTo(40, 4);
      // One December year is no pattern yet (the December strength needs two years); one above-ceiling event neither.
      // The regime notes: the private clinic and the association are not verified, the commune's firm has no score;
      // the ADI is a contracting authority (classic, no note).
      const notes = Object.fromEntries(Object.entries(profiles).filter(([, r]) => r["score_note"] !== null).map(([k, r]) => [k, r["score_note"]]));
      expect(notes).toEqual({ "23:authority": "private_buyer", "24:authority": "association", "46:supplier": "inhouse" });
      const scored = ["20:authority", "50:supplier"];
      for (const [key, row] of Object.entries(profiles)) if (!scored.includes(key))
        expect([key, row["score"], row["score_raw"], row["n_flags"], row["flags"], row["score_parts"]]).toEqual([key, 0, 0, 0, [], {}]);
      throw rollback;
    })).rejects.toBe(rollback);
    expect(await sql`select nspname from pg_namespace where nspname like ${`${prefix}_%`}`).toHaveLength(0);
  }, 30_000);
});
