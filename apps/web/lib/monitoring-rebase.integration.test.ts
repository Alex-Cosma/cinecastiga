import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createDb, type DbSql } from "@seap/db";
import { MONITORING_METHODOLOGY, isPerWinnerRun, persistDeltas, persistPopulation, rebasedTotal } from "./monitoring-engine";
import { MONITORING_MAX_ROWS, type MonitoringPreferences } from "./monitoring-shared";

/*
 * A watch's rows changed basis on 15 December 2026: a contract with several winners is kept once, at its whole value,
 * where it used to be one row per winner at the winner's share. This replays a state stored by the old rows against
 * the new ones. The old writer and the old comparison stand below word for word as they were (monitoring-engine.ts
 * before the change): they write the stored state, and they are the judge of what the old logic would have alerted.
 * The claim: on the first check after the change, no contract already seen is alerted unless the old rows would have
 * alerted it; a contract never seen alerts once, by its whole value.
 *
 * Runs only against a dedicated, migrated seap_test_* database. It does not go through Întreabă: the selection is a
 * query of the shape runRows hands a capture, per winner (as before) or one row per contract.
 */
const url = process.env.TEST_DATABASE_URL;
if (url && !/^seap_test_[a-z0-9_]+$/i.test(new URL(url).pathname.slice(1))) throw new Error("Monitoring fixtures require a dedicated seap_test_* database");

type Fragment = ReturnType<DbSql>;

/** The rows of a check as they were written before 15 December 2026. */
async function legacyPersistPopulation(q: DbSql, runId: string, source: Fragment) {
  await q`insert into app.monitoring_run_rows(run_id,source_key,row_no,record,value_exact)
    select ${runId},src_key,row_number() over(order by src_key),record,value from (
      select case when r.src='da' then 'da:'||r.ref_id::text
        else 'contract:'||c.ca_notice_contract_id::text||':supplier:'||identity.supplier_key end src_key,
      jsonb_build_object('src',r.src,'refId',case when r.src='contracts' then c.ca_notice_contract_id::text else r.ref_id::text end,
        'daCode',r.da_code,'date',left(r.finalization_date,10),'authorityId',r.authority_id::text,'authority',r.authority_name,
        'supplierId',r.supplier_id::text,'supplier',r.supplier_name,'supplierIdentity',identity.supplier_key,'authorityIdentity',identity.authority_key,'county',r.county,'cpvCode',r.cpv_code,'cpvName',r.cpv_name,
        'valueExact',trim_scale(r.closing_value::numeric)::text,'caNoticeId',r.ca_notice_id::text,'tedPubnum',r.ted_pubnum,
        'state',r.state,'nWinners',r.n_winners,'contractValueFull',trim_scale(r.contract_value_full::numeric)::text,
        'valueSuspect',coalesce(r.value_suspect,false),
        'sourceUrl',case when r.src='da' then 'https://e-licitatie.ro/pub/direct-acquisition/view/'||r.ref_id::text
          when r.ca_notice_id is not null then 'https://e-licitatie.ro/pub/notices/ca-notices/view-c/'||r.ca_notice_id::text else null end,
        'tedUrl',case when r.ted_pubnum ~ '^[0-9-]+$' then 'https://ted.europa.eu/en/notice/-/detail/'||r.ted_pubnum else null end) record,
      r.closing_value::numeric value from (${source}) r left join core.contracts c on r.src='contracts' and c.id=r.ref_id
      left join core.entities supplier on supplier.id=r.supplier_id left join core.entities authority on authority.id=r.authority_id
      cross join lateral(select coalesce(
        case when supplier.cui_valid then 'cui:'||supplier.cui_canonical end,
        case when supplier.foreign_id_norm is not null and supplier.country_code is not null then 'foreign:'||supplier.country_code||':'||supplier.foreign_id_norm end,
        (select 'sicap:'||s.namespace||':'||s.sicap_id::text from core.entity_sicap_ids s where s.entity_id=r.supplier_id order by s.namespace,s.sicap_id limit 1),
        case when r.supplier_id is not null then 'unverified:'||r.supplier_id::text||':'||md5(concat_ws('|',supplier.name_normalized,supplier.country_code,supplier.county)) else 'unknown' end) supplier_key,
      coalesce(case when authority.cui_valid then 'cui:'||authority.cui_canonical end,
        case when authority.foreign_id_norm is not null and authority.country_code is not null then 'foreign:'||authority.country_code||':'||authority.foreign_id_norm end,
        (select 'sicap:'||s.namespace||':'||s.sicap_id::text from core.entity_sicap_ids s where s.entity_id=r.authority_id order by s.namespace,s.sicap_id limit 1),
        case when r.authority_id is not null then 'unverified:'||r.authority_id::text||':'||md5(concat_ws('|',authority.name_normalized,authority.country_code,authority.county)) else 'unknown' end) authority_key) identity
      limit ${MONITORING_MAX_ROWS + 1}
    ) frozen`;
}

/** The comparison of two checks as it was before 15 December 2026. */
async function legacyPersistDeltas(q: DbSql, runId: string, previousId: string, previousAt: string, observedAt: string, prefs: MonitoringPreferences) {
  await q`insert into app.monitoring_deltas(run_id,row_no,source_key,type,classification,before_record,after_record,changed_fields,amount_difference_exact,relevant)
    select ${runId},row_number() over(order by source_key),source_key,type,
      case when type='removed' then 'left_selection' when type='changed' then 'source_changed'
        when source_date is null or source_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or source_date>left(${observedAt}::text,10) then 'date_unknown'
        when source_date>left(${previousAt}::text,10) then 'new_dated_record' else 'historical_first_observed' end,
      before_record,after_record,
      coalesce((select jsonb_agg(k order by k) from jsonb_object_keys(coalesce(before_record,'{}'::jsonb)||coalesce(after_record,'{}'::jsonb)) k
        where k not in ('authorityId','supplierId') and before_record->k is distinct from after_record->k),'[]'::jsonb),
      case when (before_record is not null and before_value is null) or (after_record is not null and after_value is null) then null
        else coalesce(after_value,0)-coalesce(before_value,0) end,
      type=any(${prefs.types}::text[]) and ((${prefs.minimumValueExact}::numeric=0) or coalesce(greatest(abs(before_value),abs(after_value))>=${prefs.minimumValueExact}::numeric,false))
    from (select coalesce(a.source_key,b.source_key) source_key,b.record before_record,a.record after_record,b.value_exact before_value,a.value_exact after_value,
      case when b.source_key is null then 'added' when a.source_key is null then 'removed' else 'changed' end type,
      a.record->>'date' source_date
      from (select * from app.monitoring_run_rows where run_id=${runId}) a
      full outer join (select * from app.monitoring_run_rows where run_id=${previousId}) b using(source_key)
      where (a.record-array['authorityId','supplierId']) is distinct from (b.record-array['authorityId','supplierId'])) differences`;
}

describe.skipIf(!url)("a watch stored per winner, replayed on rows kept per contract (isolated PostgreSQL)", () => {
  let sql: DbSql;
  const uid = `rebase-${randomUUID()}`, watchId = randomUUID();
  const authority = "889780001", firms = ["889780011", "889780012", "889780013", "889780014"] as const;
  // [contract, natural id, winners, whole value]: three winners, one winner, two winners; a fourth appears later.
  const contracts: [string, string, readonly string[], string][] = [
    ["889780101", "889780201", [firms[0], firms[1], firms[2]], "900000"],
    ["889780102", "889780202", [firms[0]], "50000"],
    ["889780103", "889780203", [firms[0], firms[1]], "150000"],
  ];
  const ALL: MonitoringPreferences = { types: ["added", "removed", "changed", "recalculated", "methodology"], minimumValueExact: "0", digest: false };
  const at = { previous: "2026-12-14T06:00:00", now: "2026-12-16T06:00:00" };
  const runs: string[] = [], checkpoints: string[] = [];

  async function addContract([id, natural, winners, whole]: [string, string, readonly string[], string]) {
    await sql`insert into core.contracts(id,raw_id,ca_notice_contract_id,ca_notice_id,contract_value,currency,title,contract_date) values(${id},1,${natural},889780088,${whole},'RON','Rebase fixture','2025-03-04')`;
    // The shares as the marts write them: equal parts, the last one taking what rounding leaves.
    for (const [i, firm] of winners.entries()) {
      await sql`insert into marts.contract_transactions(contract_id,supplier_id,authority_id,authority_name,supplier_name,county,closing_value,contract_value_full,n_winners,ca_notice_id,finalization_date,cpv_code,cpv_name)
        values(${id},${firm},${authority},'Rebase Authority',${"Rebase Firm " + firm.slice(-1)},'Cluj',
          case when ${i}::int=${winners.length - 1}::int then ${whole}::numeric-round(${whole}::numeric/${winners.length},2)*${winners.length - 1} else round(${whole}::numeric/${winners.length},2) end,
          ${whole},${winners.length},889780088,'2025-03-04','45000000-7','Lucrări de construcții')`;
    }
  }
  /** The selection as a capture hands it (the whole value as exact text): every winner's row, or (Întreabă from 15 December 2026) a contract once, on its winner with the smallest id. */
  const selection = (perContract = false): Fragment => sql`
    select 'da'::text src, t.sicap_da_id ref_id, t.da_code, t.finalization_date, t.authority_id, t.authority_name, t.supplier_id, t.supplier_name, t.county, t.cpv_code, t.cpv_name,
      t.closing_value, null::bigint ca_notice_id, null::text ted_pubnum, 'Oferta acceptata'::text state, null::int n_winners, null::text contract_value_full, false value_suspect
    from marts.da_transactions t where t.authority_id = ${authority}
    union all
    select 'contracts', t.contract_id, null, t.finalization_date, t.authority_id, t.authority_name, t.supplier_id, t.supplier_name, t.county, t.cpv_code, t.cpv_name,
      t.closing_value, t.ca_notice_id, null, null, t.n_winners, t.contract_value_full::text, false
    from marts.contract_transactions t where t.authority_id = ${authority}
      and (not ${perContract} or t.supplier_id = (select min(o.supplier_id) from marts.contract_transactions o where o.contract_id = t.contract_id))`;
  async function run(methodology: Record<string, unknown>): Promise<string> {
    // A watch has one check per data version: each stored check gets a version of its own.
    const id = randomUUID(), checkpointId = randomUUID(); runs.push(id); checkpoints.push(checkpointId);
    await sql`insert into app.monitoring_refreshes(id,kind,status,methodology,source_coverage,validation,completed_at) values(${checkpointId},'baseline','ready','{}','{}','{}',now())`;
    await sql`insert into app.monitoring_runs(id,watch_id,checkpoint_id,kind,row_count,known_value_exact,counts,relevant_counts,preferences,result,methodology,checkpoint,notes)
      values(${id},${watchId},${checkpointId},'baseline',0,0,'{}','{}','{}','{}',${JSON.stringify(methodology)}::jsonb,'{}','[]')`;
    return id;
  }
  /** A check written by the old rows, and one written by the new, of the selection as it stands. */
  const legacyRun = async () => { const id = await run({ version: "monitoring-1" }); await legacyPersistPopulation(sql, id, selection()); return id; };
  const currentRun = async (perContract = false) => { const id = await run(MONITORING_METHODOLOGY); const figures = await persistPopulation(sql, id, selection(perContract)); return { id, figures }; };
  const rows = async (id: string) => (await sql`select source_key, record, value_exact::text value from app.monitoring_run_rows where run_id = ${id} order by source_key`) as unknown as { source_key: string; record: Record<string, unknown>; value: string }[];
  const deltas = async (id: string) => (await sql`select source_key, type, relevant, changed_fields, amount_difference_exact::text diff from app.monitoring_deltas where run_id = ${id} order by source_key`) as unknown as
    { source_key: string; type: string; relevant: boolean; changed_fields: string[]; diff: string | null }[];
  const contractOf = (key: string) => key.split(":supplier:")[0]!;
  /**
   * One replay: the stored check (old rows), today's check (new rows) compared with it, and what the old logic would
   * have said of today (old rows of today against the stored ones).
   */
  async function replay(stored: string, prefs: MonitoringPreferences, perContract = false) {
    const today = await currentRun(perContract), oldToday = await legacyRun();
    await persistDeltas(sql, today.id, stored, at.previous, at.now, prefs, true);
    await legacyPersistDeltas(sql, oldToday, stored, at.previous, at.now, prefs);
    const now = await deltas(today.id), old = await deltas(oldToday);
    const seen = new Set((await rows(stored)).map((r) => contractOf(r.source_key)));
    const oldAlerted = new Set(old.filter((d) => d.relevant).map((d) => contractOf(d.source_key)));
    // The claim, on every replay: nothing already seen is alerted that the old rows would not have alerted.
    for (const d of now) if (d.relevant && seen.has(d.source_key)) expect(oldAlerted.has(d.source_key), `${d.source_key} alerted only by the new rows`).toBe(true);
    return { today, now, old };
  }

  beforeAll(async () => {
    sql = createDb(url).sql;
    await sql`insert into auth.users(id,name,email,email_verified) values(${uid},'Rebase owner',${uid + "@example.invalid"},true)`;
    await sql`insert into app.monitoring_watches(id,owner_user_id,title,spec,options,grounding,preferences) values(${watchId},${uid},'Rebase fixture','{}','{}','{}','{}')`;
    await sql`insert into core.entities(id,name_display,name_normalized,county,cui_canonical,cui_valid) values
      (${authority},'Rebase Authority','rebase authority','Cluj','88978001',true),
      (${firms[0]},'Rebase Firm 1','rebase firm 1','Cluj','88978011',true),(${firms[1]},'Rebase Firm 2','rebase firm 2','Cluj','88978012',true),
      (${firms[2]},'Rebase Firm 3','rebase firm 3','Cluj','88978013',true),(${firms[3]},'Rebase Firm 4','rebase firm 4','Cluj','88978014',true)`;
    await sql`insert into marts.da_transactions(sicap_da_id,da_code,authority_id,authority_name,supplier_id,supplier_name,county,closing_value,finalization_date,cpv_code)
      values(889780301,'DA rebase',${authority},'Rebase Authority',${firms[0]},'Rebase Firm 1','Cluj',10,'2025-01-02','45000000-7')`;
    for (const c of contracts) await addContract(c);
  });
  afterAll(async () => {
    if (!sql) return;
    await sql`delete from app.monitoring_watches where id=${watchId}`;
    await sql`delete from app.monitoring_runs where id=any(${runs}::uuid[])`;
    await sql`delete from app.monitoring_refreshes where id=any(${checkpoints}::uuid[])`;
    await sql`delete from auth.users where id=${uid}`;
    await sql`delete from marts.da_transactions where authority_id=${authority}`;
    await sql`delete from marts.contract_transactions where authority_id=${authority}`;
    await sql`delete from core.contracts where id between 889780101 and 889780199`;
    await sql`delete from core.entities where id in (${authority},${firms[0]},${firms[1]},${firms[2]},${firms[3]})`;
    await sql.end();
  });

  it("keeps a contract once, at its whole value, with all its winners, whichever rows the selection hands over", async () => {
    const perWinner = await currentRun(false), perContract = await currentRun(true);
    // Seven rows by winner (1 + 3 + 1 + 2), four records; the sum of the shares is the sum of the whole values here.
    expect(perWinner.figures).toEqual({ rows: 7, shares: "1100010", whole: "3050010" });
    expect(perContract.figures).toMatchObject({ rows: 4, whole: "1100010" });
    const kept = await rows(perWinner.id);
    expect(kept.map((r) => [r.source_key, r.value])).toEqual([["contract:889780201", "900000"], ["contract:889780202", "50000"], ["contract:889780203", "150000"], ["da:889780301", "10"]]);
    expect(await rows(perContract.id)).toEqual(kept);
    expect(kept[0]!.record).toMatchObject({ valueExact: "900000", contractValueFull: "900000", nWinners: 3, supplier: "Rebase Firm 1", supplierIdentity: "cui:88978011",
      winners: [{ name: "Rebase Firm 1", identity: "cui:88978011" }, { name: "Rebase Firm 2", identity: "cui:88978012" }, { name: "Rebase Firm 3", identity: "cui:88978013" }], winnerIds: [...contracts[0]![2]] });
    // One winner, or a direct acquisition: the record is what it was, with no list of winners.
    expect(kept[1]!.record).not.toHaveProperty("winners");
    expect(kept[3]!.record).not.toHaveProperty("winners");
    expect(isPerWinnerRun(MONITORING_METHODOLOGY)).toBe(false);
    expect(isPerWinnerRun({ version: "monitoring-1" })).toBe(true);
  });

  it("finds no change, and so no alert, when the data did not change", async () => {
    const stored = await legacyRun();
    expect((await rows(stored)).filter((r) => r.source_key.includes(":supplier:"))).toHaveLength(6);
    for (const perContract of [false, true]) {
      const { now, old } = await replay(stored, ALL, perContract);
      expect(now).toEqual([]);
      expect(old).toEqual([]);
    }
    // The stored total read on today's basis: every contract once, whole (the old rows summed the same here).
    expect(await rebasedTotal(sql, stored)).toBe("1100010");
  });

  it("reads a firm's stored rows at the whole value of its contracts: the total moves once, by the rebase, not as a change", async () => {
    // A watch on one firm held only that firm's rows: its shares.
    const id = await run({ version: "monitoring-1" });
    await legacyPersistPopulation(sql, id, sql`select * from (${selection()}) s where s.supplier_id = ${firms[1]}`);
    expect((await sql`select trim_scale(sum(value_exact))::text total from app.monitoring_run_rows where run_id=${id}`)[0]!.total).toBe("375000");
    expect(await rebasedTotal(sql, id)).toBe("1050000");
    const today = await run(MONITORING_METHODOLOGY);
    await persistPopulation(sql, today, sql`select * from (${selection()}) s where s.supplier_id = ${firms[1]}`);
    await persistDeltas(sql, today, id, at.previous, at.now, ALL, true);
    expect(await deltas(today)).toEqual([]);
    expect((await sql`select trim_scale(sum(value_exact))::text total from app.monitoring_run_rows where run_id=${today}`)[0]!.total).toBe("1050000");
  });

  it("does not alert a contract already seen because its whole value passes a threshold its shares never passed", async () => {
    const stored = await legacyRun();
    const prefs = { ...ALL, minimumValueExact: "500000" };
    // A correction on the contract of 900.000 lei (shares of 300.000) and the contract of 150.000 leaving the selection.
    await sql`update marts.contract_transactions set cpv_name='Lucrări de construcții de clădiri' where contract_id=${contracts[0]![0]}`;
    await sql`delete from marts.contract_transactions where contract_id=${contracts[2]![0]}`;
    try {
      const { now, old } = await replay(stored, prefs);
      expect(old.map((d) => [d.type, d.relevant])).toEqual([["changed", false], ["changed", false], ["changed", false], ["removed", false], ["removed", false]]);
      expect(now).toEqual([
        { source_key: "contract:889780201", type: "changed", relevant: false, changed_fields: ["cpvName"], diff: "0" },
        { source_key: "contract:889780203", type: "removed", relevant: false, changed_fields: expect.any(Array), diff: "-150000" },
      ]);
      // From the second check on, the threshold reads the whole value: the same correction alerts.
      const before = await currentRun(), after = await run(MONITORING_METHODOLOGY);
      await sql`update marts.contract_transactions set cpv_name='Lucrări de construcții' where contract_id=${contracts[0]![0]}`;
      await persistPopulation(sql, after, selection());
      await persistDeltas(sql, after, before.id, at.previous, at.now, prefs);
      expect(await deltas(after)).toEqual([{ source_key: "contract:889780201", type: "changed", relevant: true, changed_fields: ["cpvName"], diff: "0" }]);
    } finally {
      await sql`update marts.contract_transactions set cpv_name='Lucrări de construcții' where contract_id=${contracts[0]![0]}`;
      await sql`delete from marts.contract_transactions where contract_id=${contracts[2]![0]}`;
      await sql`delete from core.contracts where id=${contracts[2]![0]}`;
      await addContract(contracts[2]!);
    }
  });

  it("alerts a contract already seen once where the old rows alerted it once per winner, and a new contract once, by its whole value", async () => {
    const stored = await legacyRun();
    const fresh: [string, string, readonly string[], string] = ["889780104", "889780204", [firms[2], firms[3]], "800000"];
    await sql`update marts.contract_transactions set cpv_name='Lucrări de construcții de clădiri' where contract_id=${contracts[0]![0]}`;
    await addContract(fresh);
    try {
      // No threshold: the old rows alert the correction three times and the new contract twice; the new rows, once each.
      const open = await replay(stored, ALL);
      expect(open.old.filter((d) => d.relevant)).toHaveLength(5);
      expect(open.now.map((d) => [d.source_key, d.type, d.relevant])).toEqual([["contract:889780201", "changed", true], ["contract:889780204", "added", true]]);
      // 500.000 lei: the new contract (800.000, shares of 400.000) is the watch's to hear of now, once; the old one stays quiet.
      const bounded = await replay(stored, { ...ALL, minimumValueExact: "500000" });
      expect(bounded.old.filter((d) => d.relevant)).toHaveLength(0);
      expect(bounded.now.map((d) => [d.source_key, d.type, d.relevant])).toEqual([["contract:889780201", "changed", false], ["contract:889780204", "added", true]]);
      // 250.000 lei, between the shares (300.000) and nothing else: old and new agree on the old contract.
      const low = await replay(stored, { ...ALL, minimumValueExact: "250000" });
      expect(low.now.map((d) => [d.source_key, d.relevant])).toEqual([["contract:889780201", true], ["contract:889780204", true]]);
    } finally {
      await sql`update marts.contract_transactions set cpv_name='Lucrări de construcții' where contract_id=${contracts[0]![0]}`;
      await sql`delete from marts.contract_transactions where contract_id=${fresh[0]}`;
      await sql`delete from core.contracts where id=${fresh[0]}`;
    }
  });

  it("follows the old rows where a contract's winner was replaced: a change only for a watch that hears of entries and exits", async () => {
    const stored = await legacyRun();
    // The one winner of the contract of 50.000 lei is another firm now: the old rows saw one row leave and one enter.
    await sql`update marts.contract_transactions set supplier_id=${firms[3]}, supplier_name='Rebase Firm 4' where contract_id=${contracts[1]![0]}`;
    try {
      const all = await replay(stored, ALL);
      expect(all.old.map((d) => [d.type, d.relevant]).sort()).toEqual([["added", true], ["removed", true]]);
      expect(all.now.map((d) => [d.source_key, d.type, d.relevant])).toEqual([["contract:889780202", "changed", true]]);
      const onlyChanges = await replay(stored, { ...ALL, types: ["changed"] });
      expect(onlyChanges.old.filter((d) => d.relevant)).toEqual([]);
      expect(onlyChanges.now.map((d) => d.relevant)).toEqual([false]);
    } finally {
      await sql`update marts.contract_transactions set supplier_id=${firms[0]}, supplier_name='Rebase Firm 1' where contract_id=${contracts[1]![0]}`;
    }
  });
});
