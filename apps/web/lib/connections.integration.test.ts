import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createDb, MONITORING_GATE, type DbSql } from "@seap/db";
import { getConnectionUnion, getConnections, parseConnectionInput, readConnectionEntity } from "./connections";
import { connectionOwn } from "./connections-shared";
import { runRows } from "./ask/compile";
import { sumDecimalStrings } from "./ask/evidence";

const url = process.env.TEST_DATABASE_URL;
if (url && !/^seap_test_[a-z0-9_]+$/i.test(new URL(url).pathname.slice(1))) throw new Error("Connection fixtures require a dedicated seap_test_* database");
describe.skipIf(!url)("procurement relationships (isolated PostgreSQL)", () => {
  let sql: DbSql;
  const a = "887740001", b = "887740002", s = "887741001", c = "887749001", checkpoint = randomUUID();
  const fixtureIds = [checkpoint];
  const input = (extra = "") => parseConnectionInput(new URLSearchParams(`entityId=${a}&role=authority${extra}`));
  beforeAll(async () => {
    sql = createDb(url).sql;
    await sql`insert into core.entities(id,name_display,name_normalized,cui_canonical,cui_valid,county,country_code) values
      (${a},'Primăria A','primaria a','88774001',true,'Cluj','RO'),(${b},'Primăria B','primaria b','88774002',true,'Cluj','RO')`;
    await sql`insert into core.entities(id,name_display,name_normalized,cui_canonical,cui_valid,county,country_code)
      select 887741000+n,case when n=1 then 'Șantier Verde' else 'Furnizor '||n end,'supplier '||n,(88774100+n)::text,true,'Cluj','RO' from generate_series(1,24) n`;
    await sql`insert into marts.da_transactions(sicap_da_id,authority_id,supplier_id,closing_value,finalization_date)
      select 887742000+n,${a}::bigint,887741000+n,1,'2024-06-01' from generate_series(1,24) n`;
    await sql`insert into marts.da_transactions(sicap_da_id,authority_id,supplier_id,closing_value,finalization_date) values
      (887743001,${a},${s},100.0001,'2025-01-02'),(887743002,${a},${s},2.003,null),
      (887743003,${a},${s},2000001,'2025-01-03'),(887743004,${a},${s},0,'2025-01-03'),(887743005,${a},${s},-3,'2025-01-03'),
      (887743006,${a},null,7.25,'2025-01-03'),(887743007,${b},${s},50,'2023-03-04'),
      (887743008,${a},${a},6.75,'2025-01-03')`;
    await sql`insert into marts.contract_transactions(contract_id,supplier_id,authority_id,closing_value,contract_value_full,n_winners,finalization_date,also_in_ted,ted_pubnum) values
      (${c},${s},${a},0.0033,0.01,3,'2025-02-03',true,'999999-2025'),
      (${c},887741002,${a},0.0033,0.01,3,'2025-02-03',true,'999999-2025'),
      (${c},887741003,${a},0.0034,0.01,3,'2025-02-03',true,'999999-2025')`;
    await sql`insert into app.monitoring_refreshes(id,kind,status,completed_at,source_coverage,validation)
      values(${checkpoint},'baseline','ready',now(),'{}','{"fixture":true}')`;
  });
  afterAll(async () => {
    if (!sql) return;
    await sql`delete from app.monitoring_refreshes where id=any(${fixtureIds}::uuid[])`;
    await sql`delete from marts.contract_transactions where contract_id=${c}`;
    await sql`delete from marts.da_transactions where authority_id in (${a},${b})`;
    await sql`delete from core.entities where id in (${a},${b}) or id between 887741001 and 887741024`;
    await sql.end();
  });
  it("sums exact supplier allocations and distinguishes records from distinct contracts", async () => {
    const result = await getConnections(input(), sql);
    // The contract of three winners: its shares (0.01 together) stay in the total; beside it, the shares again and the
    // contract's whole value once per winner's row (a firm's own number reads them: connectionOwn).
    expect(result.summary).toEqual({ totalExact: "126.0131", jointPartExact: "0.01", jointFullExact: "0.03", daRows: 26, contractRows: 3, distinctContracts: 1,
      firstDate: "2024-06-01", lastDate: "2025-02-03", undatedRows: 1, partnerCount: 24 });
    expect(result.excluded).toEqual({ rowCount: 2, totalExact: "14", selfRows: 1 });
    expect(result.items[0]).toMatchObject({ entity: { id: s, cui: "88774101" }, totalExact: "103.0064", jointPartExact: "0.0033", jointFullExact: "0.01", daRows: 3, contractRows: 1, distinctContracts: 1 });
    const own = connectionOwn(result.items[0]!);
    expect([own.alone, own.joint, own.total].map((n) => n.toFixed(4))).toEqual(["103.0031", "0.0100", "103.0131"]);
    expect(result.items[0]?.spec).toMatchObject({ block: "stat", measure: "value", dataset: "all", filters: { authorityId: Number(a), supplierId: Number(s) } });
    expect(result.checkpoint.id).toBe(checkpoint);
  });
  it("brings each record to the base year's prices by its own year when the sums are asked adjusted", async () => {
    // The 24 direct acquisitions of 1 leu are of 2024 (× 1,0732, to the ban: 1,07); 2025 and the undated record stay to the ban.
    const result = await getConnections(input("&sume=ajustat"), sql);
    expect(result.summary).toEqual({ totalExact: "127.6931", jointPartExact: "0.01", jointFullExact: "0.03", daRows: 26, contractRows: 3, distinctContracts: 1,
      firstDate: "2024-06-01", lastDate: "2025-02-03", undatedRows: 1, partnerCount: 24 });
    expect(result.excluded).toEqual({ rowCount: 2, totalExact: "14", selfRows: 1 });
    expect(result.items[0]).toMatchObject({ entity: { id: s }, totalExact: "103.0764", daRows: 3, contractRows: 1 });
    // The summary's total comes in both readings whichever is asked, so the page lays its headline sum out once.
    const both = { seapExact: "126.0131", realExact: "127.6931", seapJointPart: "0.01", seapJointFull: "0.03", realJointPart: "0.01", realJointFull: "0.03" };
    expect(result.totals).toEqual(both);
    expect((await getConnections(input(), sql)).totals).toEqual(both);
    // The pair's saved question never carries the reading: sources and captures keep SEAP's values.
    expect(JSON.stringify(result.items[0]?.spec)).not.toContain("ajustat");
    expect(() => parseConnectionInput(new URLSearchParams(`entityId=${a}&role=authority&sume=altceva`))).toThrow();
  });
  it("follows a supplier into its other authorities and omits the return edge consistently", async () => {
    const identity = (await readConnectionEntity(sql, s, "supplier")).identity;
    const result = await getConnections({ ...input(), entityId: s, role: "supplier", identity, checkpointId: checkpoint }, sql);
    expect(result.summary).toMatchObject({ partnerCount: 2, totalExact: "153.0064", daRows: 4, contractRows: 1 });
    const others = await getConnections({ ...input(), entityId: s, role: "supplier", identity, excludeEntityId: a }, sql);
    expect(others.summary).toMatchObject({ partnerCount: 1, totalExact: "50", daRows: 1, contractRows: 0 });
    expect(others.items[0]?.entity.id).toBe(b);
    expect(others.items[0]?.spec.filters).toMatchObject({ authorityId: Number(b), supplierId: Number(s) });
  });
  it("paginates deterministically with full filtered totals, no missing or duplicated partners", async () => {
    // Ten a page (owner, 19 November 2026): 24 partners are 10, 10 and 4.
    const first = await getConnections(input(), sql), second = await getConnections(input("&page=2"), sql), third = await getConnections(input("&page=3"), sql), beyond = await getConnections(input("&page=4"), sql);
    expect(first.items).toHaveLength(10); expect(second.items).toHaveLength(10); expect(third.items).toHaveLength(4); expect(beyond.items).toHaveLength(0);
    expect(new Set([...first.items, ...second.items, ...third.items].map(row => row.entity.id)).size).toBe(24);
    expect(second.summary).toEqual(first.summary);
    expect(second.pagination).toEqual({ page: 2, pageSize: 10, totalPages: 3, totalPartners: 24, hasNext: true });
    expect(third.pagination).toEqual({ page: 3, pageSize: 10, totalPages: 3, totalPartners: 24, hasNext: false });
  });
  it("restores an exact pair beyond page one without relying on ambiguous name matching", async () => {
    const broad = await getConnections(input("&search=Furnizor"), sql);
    expect(broad.pagination.totalPartners).toBe(23);
    expect(broad.items.some(item => item.entity.id === "887741024")).toBe(false);
    const exact = await getConnections(input("&partnerId=887741024"), sql);
    expect(exact.items).toHaveLength(1);
    expect(exact.items[0]?.entity.id).toBe("887741024");
    expect(exact.summary).toMatchObject({ partnerCount: 1, totalExact: "1", daRows: 1, contractRows: 0 });
    expect(exact.filters.partnerId).toBe("887741024");
    expect((await getConnections(input("&partnerId=887741024&excludeEntityId=887741024"), sql)).items).toHaveLength(0);
    expect((await getConnections({ ...input("&partnerId=887740002"), entityId: s, role: "supplier" }, sql)).items[0]?.entity.id).toBe(b);
  });
  it("honors channel, inclusive year and accent-insensitive literal name/CUI filters", async () => {
    expect((await getConnections(input("&dataset=contracts"), sql)).summary).toMatchObject({ totalExact: "0.01", daRows: 0, contractRows: 3, distinctContracts: 1 });
    expect((await getConnections(input("&dataset=da&yearFrom=2024&yearTo=2024"), sql)).summary).toMatchObject({ totalExact: "24", daRows: 24, undatedRows: 0 });
    expect((await getConnections(input("&yearFrom=2025&yearTo=2025"), sql)).summary).toMatchObject({ totalExact: "100.0101", daRows: 1, contractRows: 3, undatedRows: 0 });
    expect((await getConnections(input("&search=SANTIER"), sql)).summary).toMatchObject({ partnerCount: 1, totalExact: "103.0064" });
    expect((await getConnections(input("&search=88774101"), sql)).items[0]?.entity.id).toBe(s);
    expect((await getConnections(input("&search=%25"), sql)).items).toHaveLength(0);
    expect((await getConnections(input("&yearFrom=2026"), sql)).summary.totalExact).toBe("0");
  });
  it("reports self-identity source anomalies instead of displaying an unverifiable relationship", async () => {
    const authority = await getConnections(input(`&partnerId=${a}`), sql);
    expect(authority.items).toHaveLength(0);
    expect(authority.summary.partnerCount).toBe(0);
    expect(authority.excluded).toEqual({ rowCount: 2, totalExact: "14", selfRows: 1 });
    const supplier = await getConnections({ ...input(), role: "supplier" }, sql);
    expect(supplier.items).toHaveLength(0);
    expect(supplier.excluded).toEqual({ rowCount: 1, totalExact: "6.75", selfRows: 1 });
  });
  it("reconciles every displayed pair to the shared complete source compiler", async () => {
    for (const filter of ["", "&dataset=contracts", "&yearFrom=2025&yearTo=2025"]) {
      const result = await getConnections(input(filter), sql);
      for (const item of result.items) {
        const rows = await runRows(sql, item.spec, {
          authority: { query: a, entityId: a, nameDisplay: result.entity.name, county: "Cluj", alternatives: [] },
          supplier: { query: item.entity.id, entityId: item.entity.id, nameDisplay: item.entity.name, county: "Cluj", alternatives: [] },
        }, 0);
        if ("error" in rows) throw new Error(rows.error);
        expect(rows.total).toBe(item.daRows + item.contractRows);
        // The pair's records are listed at their whole value: their sum is the firm's own number at the institution.
        expect(sumDecimalStrings([rows.value, `-${item.totalExact}`, item.jointPartExact, `-${item.jointFullExact}`])).toMatch(/^-?0\.0+$/);
        expect(new Set(rows.rows.filter(row => row.src === "contracts").map(row => row.refId)).size).toBe(item.distinctContracts);
      }
    }
  });
  it("reads several firms at one institution together, each contract once at its whole value", async () => {
    const member = async (id: string) => ({ id, identity: (await readConnectionEntity(sql, id, "supplier")).identity });
    const union = async (ids: string[], scope: { dataset?: "all" | "da" | "contracts"; yearFrom?: number } = {}) => {
      const { checkpoint: at, ...sums } = await getConnectionUnion({ entityId: a, dataset: "all", members: await Promise.all(ids.map(member)), ...scope }, sql);
      expect(at.id).toBe(checkpoint);
      return sums;
    };
    const second = "887741002", third = "887741003", fourth = "887741004";
    // Each firm's own number at the institution holds the contract of three winners whole: 103.0131 and 1.01.
    const own = async (id: string) => connectionOwn((await getConnections(input(`&partnerId=${id}`), sql)).items[0]!).total;
    expect([(await own(s)).toFixed(4), (await own(second)).toFixed(4)]).toEqual(["103.0131", "1.0100"]);
    // Together the contract is there once: 103.0031 + 1 of direct acquisitions within the limit, and 0.01. The 2024
    // acquisitions of 1 leu are 1,07 at the base year's prices; the rest stays to the ban.
    expect(await union([s, second])).toEqual({ seapExact: "104.0131", realExact: "104.1531", daRows: 4, contracts: 1, sharedContracts: 1 });
    // A third winner of the same contract adds its direct acquisition and nothing of the contract.
    expect(await union([s, second, third])).toEqual({ seapExact: "105.0131", realExact: "105.2231", daRows: 5, contracts: 1, sharedContracts: 1 });
    // A firm that did not win it: the contract is the other firm's alone among the two, and the numbers add up.
    expect(await union([s, fourth])).toEqual({ seapExact: "104.0131", realExact: "104.1531", daRows: 4, contracts: 1, sharedContracts: 0 });
    expect(await union([second, fourth])).toEqual({ seapExact: "2.01", realExact: "2.15", daRows: 2, contracts: 1, sharedContracts: 0 });
    // The page's scope applies: channel and years.
    expect(await union([s, second], { dataset: "da" })).toEqual({ seapExact: "104.0031", realExact: "104.1431", daRows: 4, contracts: 0, sharedContracts: 0 });
    expect(await union([s, second], { dataset: "contracts" })).toEqual({ seapExact: "0.01", realExact: "0.01", daRows: 0, contracts: 1, sharedContracts: 1 });
    expect(await union([s, second], { yearFrom: 2025 })).toEqual({ seapExact: "100.0101", realExact: "100.0101", daRows: 1, contracts: 1, sharedContracts: 1 });
    // The same receipts as a pair: a firm whose identity changed, or another version of the data, is refused.
    const members = await Promise.all([s, second].map(member));
    await expect(getConnectionUnion({ entityId: a, dataset: "all", members: [members[0]!, { id: second, identity: "0".repeat(64) }] }, sql)).rejects.toMatchObject({ status: 409 });
    await expect(getConnectionUnion({ entityId: a, dataset: "all", members, checkpointId: randomUUID() }, sql)).rejects.toMatchObject({ status: 409 });
  });
  it("fails closed on stale identities, missing parties, checkpoint drift and in-progress writers", async () => {
    const identity = (await readConnectionEntity(sql, a, "authority")).identity;
    await sql`update core.entities set cui_canonical='88774999' where id=${a}`;
    await expect(getConnections({ ...input(), identity }, sql)).rejects.toMatchObject({ status: 409 });
    await sql`update core.entities set cui_canonical='88774001' where id=${a}`;
    await expect(getConnections({ ...input(), entityId: "887740099" }, sql)).rejects.toMatchObject({ status: 404 });
    await expect(getConnections({ ...input(), checkpointId: randomUUID() }, sql)).rejects.toMatchObject({ status: 409 });
    const writer = await sql.reserve();
    try {
      await writer`select pg_advisory_lock(${MONITORING_GATE[0]},${MONITORING_GATE[1]})`;
      await expect(getConnections(input(), sql)).rejects.toMatchObject({ status: 503 });
    } finally { await writer`select pg_advisory_unlock(${MONITORING_GATE[0]},${MONITORING_GATE[1]})`; writer.release(); }
    const failed = randomUUID(); fixtureIds.push(failed);
    await sql`insert into app.monitoring_refreshes(id,kind,status,completed_at) values(${failed},'baseline','failed',now())`;
    await expect(getConnections(input(), sql)).rejects.toMatchObject({ status: 503 });
  });
});
