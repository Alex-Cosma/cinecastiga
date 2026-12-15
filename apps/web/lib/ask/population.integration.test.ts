import { afterAll, describe, expect, it } from "vitest";
import { createDb, type DbSql } from "@seap/db";
import { runRows, runSpec, seatNote } from "./compile";
import { evidenceCsv, sumDecimalStrings } from "./evidence";
import type { AskSpec } from "./spec";
import type { Grounding } from "./ground";
import { scoped } from "./test-fixture";

const testUrl = process.env["TEST_DATABASE_URL"];
if (testUrl && !/^seap_test_[a-z0-9_]+$/.test(new URL(testUrl).pathname.slice(1))) throw new Error("Population fixtures require a dedicated seap_test_* database");
const connection = testUrl ? createDb(testUrl) : null;
afterAll(async () => { await connection?.sql.end(); });

describe.runIf(Boolean(connection))("investigative population SQL (dedicated rollback fixture)", () => {
  it("reconciles nested conditions, exact fractions, >=N cohorts and scoped comparisons with source/export rows", async () => {
    const sql = connection!.sql, prefix = `population_fixture_${process.pid}_${Date.now()}`;
    const rollback = new Error("rollback population fixture");
    try {
      await sql.begin(async tx => {
        await tx.unsafe(`create schema ${prefix}`);
        for (const table of ["da_transactions", "contract_transactions", "contract_transactions_held", "national_stats", "entity_profile", "entity_flags", "agg_top_entities"]) await tx.unsafe(`create table ${prefix}.${table} as table marts.${table} with no data`);
        const q = scoped(tx as unknown as DbSql, prefix);
        await q`insert into marts.national_stats (kind,year) values ('da',2024),('da',2025),('award',2025)`;
        await q`insert into marts.da_transactions (sicap_da_id,da_code,authority_id,authority_name,supplier_id,supplier_name,county,cpv_code,closing_value,finalization_date) values
          (11,'DA11',1,'Authority A',10,'Supplier A','Cluj','45000000-7',10.10,'2025-01-01'),
          (12,'DA12',1,'Authority A',10,'Supplier A','Cluj','77310000-6',20.20,'2025-01-02'),
          (13,'DA13',2,'Authority B',10,'Supplier A','Cluj','45000000-7',30.30,'2025-01-02'),
          (14,'DA14',2,'Authority B',11,'Supplier B','Cluj','45000000-7',40.40,'2025-02-01'),
          (15,'DA15',1,'Authority A',11,'Supplier B','Cluj','45000000-7',50.50,'2024-01-02'),
          (16,'DA16',1,'Authority A',null,null,'Cluj',null,60.60,'2025-01-02')`;
        await q`insert into marts.contract_transactions (contract_id,contract_no,authority_id,authority_name,supplier_id,supplier_name,county,cpv_code,closing_value,finalization_date,ca_notice_id,n_winners,contract_value_full) values
          (21,'CT21',1,'Authority A',10,'Supplier A','Cluj','45000000-7',0.0033,'2025-01-02',999,3,0.01),
          (21,'CT21',1,'Authority A',11,'Supplier B','Cluj','45000000-7',0.0033,'2025-01-02',999,3,0.01),
          (21,'CT21',1,'Authority A',12,'Supplier C','Cluj','45000000-7',0.0034,'2025-01-02',999,3,0.01)`;
        const base:AskSpec = { block:"stat", measure:"value", filters:{ yearFrom:2025, yearTo:2025 } };
        const nested:AskSpec = { ...base, population:{ operator:"or", groups:[
          { operator:"and", conditions:[{ field:"date", op:"gte", value:"2025-01-01" },{ field:"date", op:"lte", value:"2025-01-31" },{ field:"cpv", op:"in", values:["45"] }] },
          { operator:"and", conditions:[{ field:"authority", op:"in", values:["1"] },{ field:"cpv", op:"in", values:["7731"] }] },
        ] } };
        const aggregate = await runSpec(q,nested,{}), sources = await runRows(q,nested,{},0,{ limit:100 });
        // Three direct acquisitions and the contract of three firms, one record at its whole value (owner, 15 December
        // 2026): the answer's sum of the three shares is that value to the last decimal.
        expect(aggregate).toMatchObject({ data:{ stat:{ value:60.61, count:4 } } });
        expect(sources).toMatchObject({ total:4, sourceTotal:4, sourceValue:"60.61" });
        if ("error" in sources) throw new Error(sources.error);
        expect(sumDecimalStrings(sources.rows.map(r => r.valueExact))).toBe("60.61");
        const csv = evidenceCsv(sources.rows);
        expect(csv).toContain(",0.01,"); expect(csv).toContain("notices/ca-notices/view-c/999");
        // The record's value is the contract's; the winner's estimated share stands in its own column, after the other winners.
        expect(csv).toContain(',3,"Supplier B; Supplier C","11; 12",0.0033,');
        expect(csv.split("0.0033")).toHaveLength(2);
        // A bound on the value reads the whole purchase, not a winner's share: the contract is 0.01, never 0.0033.
        const value = (bound:string):AskSpec => ({ ...base, population:{ operator:"and", groups:[{ operator:"and", conditions:[{ field:"value", op:"lte", value:bound }] }] } });
        expect(await runRows(q,value("0.0034"),{},0)).toMatchObject({ total:0, rows:[] });
        expect(await runRows(q,value("0.01"),{},0)).toMatchObject({ total:1, sourceValue:"0.01" });
        expect(await runSpec(q,value("0.01"),{})).toMatchObject({ data:{ stat:{ value:0.01, count:1 } } });
        const exclude:AskSpec = { ...base, population:{ operator:"and", groups:[{ operator:"and", conditions:[{ field:"cpv", op:"not_in", values:["45"] }] }] } };
        expect(await runRows(q,exclude,{},0)).toMatchObject({ total:2, sourceValue:"80.80" });
        const minimum:AskSpec = { ...base, minimumRecords:{ role:"supplier", count:2 } };
        // The firms with two records: A and B hold the contract, C (one record) does not. It is one record, listed
        // whole; the answer adds the two firms' shares, which the list says beside its own sum (shareValue).
        expect(await runSpec(q,minimum,{})).toMatchObject({ data:{ stat:{ count:5 } } });
        expect(await runRows(q,minimum,{},0)).toMatchObject({ total:5, sourceValue:"101.01", shareValue:"101.0066" });
        expect(await runRows(q,minimum,{},0,{ scope:{ role:"authority", entityIds:["1"] } })).toMatchObject({ total:3, sourceValue:"30.31", shareValue:"30.3066" });
        const grounding:Grounding = { authority:{ entityId:"1",nameDisplay:"Authority A",query:"A",county:"Cluj",alternatives:[] }, compare:{ entityId:"2",nameDisplay:"Authority B",query:"B",county:"Cluj",alternatives:[] } };
        const compare:AskSpec = { ...base, block:"compare", comparisonMode:"transactions", filters:{ ...base.filters,authorityId:1,compareWithId:2 } };
        expect(await runSpec(q,compare,grounding)).toMatchObject({ data:{ entities:[{ entityId:"1",value:90.91,count:4,cri:null },{ entityId:"2",value:70.7,count:2,cri:null }] } });
        expect(await runRows(q,compare,grounding,0)).toMatchObject({ profile:false,total:6,sourceValue:"161.61" });
        expect(await runRows(q,compare,grounding,0,{ scope:{ role:"authority",entityIds:["2"] } })).toMatchObject({ profile:false,total:2,sourceValue:"70.70" });
        // A contract above the DA plausibility ceiling must count in full. It
        // changes the winning authority despite having fewer than 20 records.
        await q`insert into marts.contract_transactions (contract_id,contract_no,authority_id,authority_name,supplier_id,supplier_name,county,cpv_code,closing_value,finalization_date,ca_notice_id,n_winners,contract_value_full)
          values (22,'CT22',2,'Authority B',12,'Supplier C','Cluj','45000000-7',3000000,'2025-02-02',1000,1,3000000)`;
        await q`insert into marts.da_transactions (sicap_da_id,authority_id,supplier_id,closing_value,finalization_date)
          values (17,1,10,4000000,'2025-01-03')`;
        const leader:AskSpec = { ...base, block:"entity_card", dim:"authority", rankBy:"value" };
        expect(await runSpec(q,leader,{})).toMatchObject({ data:{ block:"entity_card", card:{ entityId:"2", value:3000070.7, count:3, cri:null } } });
        const evidence = await runRows(q,leader,{},0,{ limit:100 });
        expect(evidence).toMatchObject({ profile:false, total:3, sourceTotal:3, sourceValue:"3000070.70" });
        if ("error" in evidence) throw new Error(evidence.error);
        expect(sumDecimalStrings(evidence.rows.map(row=>row.valueExact))).toBe("3000070.70");
        expect(new Set(evidence.rows.map(row=>row.src))).toEqual(new Set(["da","contracts"]));
        // entity_card-2 (F6c review): authority 1 is place 2 of the podium, so its row opens its own records; an id off the
        // podium is refused, never substituted for the winner.
        const second = await runRows(q,leader,{},0,{ scope:{role:"authority",entityIds:["1"]} });
        if ("error" in second) throw new Error(second.error);
        expect(second.total).toBeGreaterThan(0);
        expect(new Set(second.rows.map(row=>row.authorityId))).toEqual(new Set(["1"]));
        expect(await runRows(q,leader,{},0,{ scope:{role:"authority",entityIds:["999999"]} })).toMatchObject({ error: expect.stringMatching(/podium/) });
        expect(await runRows(q,leader,{},0,{ stream:"da" })).toMatchObject({ total:2, sourceTotal:3, value:"70.70" });
        expect(await runSpec(q,{ ...leader, dataset:"da" },{})).toMatchObject({data:{card:{entityId:"1",value:90.9,count:3}}});
        expect(await runSpec(q,{ ...leader, dataset:"contracts" },{})).toMatchObject({data:{card:{entityId:"2",value:3000000,count:1}}});
        expect(await runSpec(q,{ ...leader, dim:"supplier" },{})).toMatchObject({data:{card:{entityId:"12",value:3000000.0034,count:2}}});
        const supplierEvidence = await runRows(q,{ ...leader, dim:"supplier" },{},0);
        // The leading firm's own list: its contract of three winners whole (0.01), not its share (0.0034).
        expect(supplierEvidence).toMatchObject({sourceValue:"3000000.01",total:2});
        const january:AskSpec = { ...leader, filters:{...leader.filters,monthFrom:1,monthTo:1}, minimumRecords:{role:"supplier",count:2} };
        expect(await runSpec(q,january,{})).toMatchObject({data:{card:{entityId:"1",value:30.3033,count:3}}});
        // Only one of the contract's three winners has two records: the list holds the contract whole, and says the selected firm's share beside.
        expect(await runRows(q,january,{},0)).toMatchObject({sourceValue:"30.31",shareValue:"30.3033",total:3});
        const cpvLeader:AskSpec = { ...leader, filters:{...leader.filters,cpvTerm:"7731"} };
        const cpvGround:Grounding = {cpv:{term:"7731",prefixes:["7731"],matchedNames:[],method:"code"}};
        expect(await runSpec(q,cpvLeader,cpvGround)).toMatchObject({data:{card:{entityId:"1",value:20.2,count:1}}});
        expect(await runRows(q,cpvLeader,cpvGround,0)).toMatchObject({sourceValue:"20.20",total:1});
        // The all-years fast path uses the same combined-stream aggregate as top-1.
        await q`insert into marts.agg_top_entities (role,eid,nm,county,v_plaf,n_plaf,v_all,n_all) values
          ('authority',2,'Authority B','Cluj',3000070.70,3,3000070.70,3)`;
        expect(await runSpec(q,{...leader,filters:{}},{})).toMatchObject({data:{card:{entityId:"2",value:3000070.7,count:3}}});
        expect(await runRows(q,{...leader,filters:{}},{},0)).toMatchObject({sourceValue:"3000070.70",total:3});
        throw rollback;
      });
    } catch (error) { if (error !== rollback) throw error; }
    expect(await sql`select nspname from pg_namespace where nspname=${prefix}`).toHaveLength(0);
  },30000);

  // Data audit F13: records of authorities without a county (e.g. CNIR 2161607
  // before its county was derived) are off the map but in the national total,
  // so map shares must be of the whole selection, not of the mapped counties.
  it("reports the selection's records without a county next to the map, filtered and bare", async () => {
    const sql = connection!.sql, prefix = `map_fixture_${process.pid}_${Date.now()}`;
    const rollback = new Error("rollback map fixture");
    try {
      await sql.begin(async tx => {
        await tx.unsafe(`create schema ${prefix}`);
        for (const table of ["da_transactions", "contract_transactions", "contract_transactions_held", "national_stats", "agg_map_county", "agg_national"]) await tx.unsafe(`create table ${prefix}.${table} as table marts.${table} with no data`);
        const q = scoped(tx as unknown as DbSql, prefix);
        await q`insert into marts.national_stats (kind,year) values ('da',2025),('award',2025)`;
        await q`insert into marts.da_transactions (sicap_da_id,da_code,authority_id,authority_name,supplier_id,supplier_name,county,cpv_code,closing_value,finalization_date) values
          (31,'DA31',1,'Authority A',10,'Supplier A','Cluj','45000000-7',10,'2025-01-01'),
          (32,'DA32',3,'Authority without county',10,'Supplier A',null,'45000000-7',5,'2025-01-02')`;
        await q`insert into marts.contract_transactions (contract_id,contract_no,authority_id,authority_name,supplier_id,supplier_name,county,cpv_code,closing_value,finalization_date,ca_notice_id,n_winners,contract_value_full) values
          (41,'CT41',2,'Authority B',11,'Supplier B','Bucuresti','45000000-7',30,'2025-01-02',1001,1,30),
          (42,'CT42',3,'Authority without county',11,'Supplier B',null,'45000000-7',55,'2025-01-03',1002,1,55)`;
        const map:AskSpec = { block:"map", measure:"value", filters:{ yearFrom:2025, yearTo:2025 } };
        const filtered = await runSpec(q,map,{});
        expect(filtered).toMatchObject({ data:{ block:"map", unknown:{ value:60, count:2 } } });
        if (!("data" in filtered) || filtered.data.block !== "map") throw new Error("map expected");
        expect([...filtered.data.counties].sort((a,b)=>a.county.localeCompare(b.county))).toEqual([
          { county:"Bucuresti", value:30, count:1 }, { county:"Cluj", value:10, count:1 }]);
        // The bare national map reads the marts: unknown = national − mapped.
        await q`insert into marts.agg_map_county (county,v_plaf,n_plaf,v_all,n_all) values ('Cluj',10,1,10,1),('Bucuresti',30,1,30,1)`;
        await q`insert into marts.agg_national (src,v_plaf,n_plaf,v_all,n_all) values ('da',15,2,15,2),('contracts',85,2,85,2)`;
        expect(await runSpec(q,{ ...map, filters:{} },{})).toMatchObject({ data:{ block:"map", unknown:{ value:60, count:2 } } });
        throw rollback;
      });
    } catch (error) { if (error !== rollback) throw error; }
    expect(await sql`select nspname from pg_namespace where nspname=${prefix}`).toHaveLength(0);
  },30000);

  // Data audit F16: a supplier sells to buyers in many counties, so its table
  // county is its own (entity_profile) on every path, never max() over buyers.
  it("shows a supplier's own county in bare, filtered and county-sorted tables", async () => {
    const sql = connection!.sql, prefix = `county_fixture_${process.pid}_${Date.now()}`;
    const rollback = new Error("rollback county fixture");
    try {
      await sql.begin(async tx => {
        await tx.unsafe(`create schema ${prefix}`);
        for (const table of ["da_transactions", "contract_transactions", "contract_transactions_held", "national_stats", "entity_profile", "entity_flags", "agg_top_entities"]) await tx.unsafe(`create table ${prefix}.${table} as table marts.${table} with no data`);
        const q = scoped(tx as unknown as DbSql, prefix);
        await q`insert into marts.national_stats (kind,year) values ('da',2025),('award',2025)`;
        await q`insert into marts.entity_profile (entity_id,role,name_display,county,n_contracts,n_das,is_foreign) values
          (1,'authority','Authority Bucuresti','Bucuresti',0,1,false),(2,'authority','Authority Vrancea','Vrancea',0,1,false),
          (10,'supplier','Supplier Ilfov','Ilfov',0,2,false),(11,'supplier','Supplier Cluj','Cluj',0,1,false)`;
        await q`insert into marts.da_transactions (sicap_da_id,da_code,authority_id,authority_name,supplier_id,supplier_name,county,cpv_code,closing_value,finalization_date) values
          (51,'DA51',1,'Authority Bucuresti',10,'Supplier Ilfov','Bucuresti','45000000-7',900,'2025-01-01'),
          (52,'DA52',2,'Authority Vrancea',10,'Supplier Ilfov','Vrancea','45000000-7',100,'2025-01-02'),
          (53,'DA53',2,'Authority Vrancea',11,'Supplier Cluj','Vrancea','45000000-7',50,'2025-01-03')`;
        await q`insert into marts.agg_top_entities (role,eid,nm,county,v_plaf,n_plaf,v_all,n_all) values
          ('supplier',10,'Supplier Ilfov','Ilfov',1000,2,1000,2),('supplier',11,'Supplier Cluj','Cluj',50,1,50,1)`;
        const table:AskSpec = { block:"table", dataset:"all", dim:"supplier", measure:"value", topN:5, filters:{} };
        const expected = [{ entityId:"10", county:"Ilfov" },{ entityId:"11", county:"Cluj" }];
        const bare = await runSpec(q,table,{});
        expect(bare).toMatchObject({ data:{ block:"table", rows:expected } });
        expect(await runSpec(q,{ ...table, filters:{ yearFrom:2025 } },{})).toMatchObject({ data:{ block:"table", rows:expected } });
        const paged:AskSpec = { block:"table", dataset:"all", dim:"supplier", measure:"value", filters:{ yearFrom:2025 } };
        const bySort = await runSpec(q,paged,{},{ sort:"county", dir:"asc" });
        expect(bySort).toMatchObject({ data:{ block:"table", rows:[{ entityId:"11", county:"Cluj" },{ entityId:"10", county:"Ilfov" }] } });
        expect(await runSpec(q,paged,{},{ sort:"name", dir:"desc" })).toMatchObject({ data:{ block:"table", rows:[{ entityId:"10", county:"Ilfov" },{ entityId:"11", county:"Cluj" }] } });
        // Paged totals come from the ranking's own count(*) over (); a page past the end counts on its own.
        expect(bySort).toMatchObject({ data:{ total:2, page:0 } });
        expect(await runSpec(q,paged,{})).toMatchObject({ data:{ block:"table", total:2, rows:[{ entityId:"10" },{ entityId:"11" }] } });
        expect(await runSpec(q,paged,{},{ page:5 })).toMatchObject({ data:{ block:"table", total:2, page:5, rows:[] } });
        expect(await runSpec(q,{ ...paged, dim:"county" },{})).toMatchObject({ data:{ block:"table", total:2, rows:[{ name:"Bucuresti" },{ name:"Vrancea" }] } });
        expect(await runSpec(q,{ ...paged, dim:"county" },{},{ page:1 })).toMatchObject({ data:{ block:"table", total:2, rows:[] } });
        if (!("data" in bare)) throw new Error("table expected");
        // The column's (?) sits next to the "Județ" header (AskPanel); the caveats say only where a firm's seat comes from
        // (F4, owner-seat-switch): here the marts build has not filled it, so the SEAP county stands in.
        expect(bare.caveats.filter(c => c.includes("Județ"))).toEqual([seatNote(false)]);
        expect(bare.caveats.some(c => c.includes("autorității cumpărătoare"))).toBe(false);
        throw rollback;
      });
    } catch (error) { if (error !== rollback) throw error; }
    expect(await sql`select nspname from pg_namespace where nspname=${prefix}`).toHaveLength(0);
  },30000);
});
