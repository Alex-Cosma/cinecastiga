import { randomUUID } from "node:crypto";
import { createDb, getMonitoringRefreshStatus, withMonitoringSnapshot, MonitoringRefreshUnavailableError, type DbSql, type MonitoringCheckpoint } from "@seap/db";
import { runRows, runSpec, useSnapshotCoverage } from "./ask/compile";
import type { AskSpec } from "./ask/spec";
import type { Grounding } from "./ask/ground";
import { isHistoricalProfile } from "./ask/population";
import { captureTransaction, CAPTURE_METHODOLOGY } from "./evidence-captures";
import { groupCheckNotes,membersOfQuestion,MonitoringError,monitoringHasLocalSelection,monitoringMembers,monitoringNewerError,movedWindowNote,MONITORING_LOCAL_SCOPE_NOTE } from "./monitoring-input";
import { MONITORING_MAX_ROWS, MONITORING_METHODOLOGY_CHANGED_NOTE, methodologiesDiffer, type MonitoringOptions, type MonitoringPreferences } from "./monitoring-shared";
import { answerVersion, isFirstAnswerVersion, sameAnswerCore } from "./ask/answer-core";
import { countWords } from "./ask/answer-text";
import { assertMonitoringBindings, resolveWatchMembers } from "./monitoring-identity";
import { formatBucharestDay } from "./format";

const globalDb=globalThis as unknown as {__monitoringSql?:DbSql};
export const monitoringDatabase=()=>globalDb.__monitoringSql??=createDb().sql;
const json=(value:unknown)=>JSON.stringify(value??null);
/*
 * What one row of a check is (owner, 15 December 2026). A contract with several winners is one row per winner in the
 * marts, at an estimated equal share. A check keeps the contract once ("contract"): its whole value, all its winners,
 * the key `contract:<SEAP id>`; the value threshold of a watch reads that whole value, and a new contract is one
 * change, not one per winner. Checks stored before this kept one row per winner, at the share, under
 * `contract:<SEAP id>:supplier:<identity>` (their methodology has no `rowBasis`): the first check after them compares
 * like with like (rebasedRows) and raises nothing the old rows would not have raised for a contract already seen.
 */
export const MONITORING_ROW_BASIS="contract";
export const MONITORING_METHODOLOGY={version:"monitoring-2",sources:CAPTURE_METHODOLOGY,rowBasis:MONITORING_ROW_BASIS,
  rows:"O înregistrare e o achiziție directă sau un contract. Un contract cu mai mulți câștigători e o singură înregistrare, la valoarea întreagă a contractului, cu toți câștigătorii; SEAP nu publică partea fiecăruia. Valoarea minimă a unei urmăriri se aplică valorii întregi.",
  identity:"DA: identificatorul SEAP; contract: identificatorul SEAP al contractului. Câștigătorii sunt păstrați cu identitatea fiscală sau SEAP; pentru un furnizor fără identificator natural folosim explicit o identitate provizorie; nu presupunem identități comune numai din nume. Entitățile fixate în selecție sunt reverificate după reconstruiri.",
  discovery:"Prima observare în această selecție nu dovedește data importului. Ieșirea din selecție nu dovedește ștergerea din SEAP.",
  classification:"Data achiziției este comparată cu ziua precedentei verificări: o dată ulterioară este recentă; o dată anterioară este istorică, observată acum. Datele lipsă sau viitoare rămân neclasificate.",
};
/** A stored check from before 15 December 2026: one row per winner of a contract, at the winner's share. */
export const isPerWinnerRun=(methodology:unknown):boolean=>(methodology as {rowBasis?:unknown}|null)?.rowBasis!==MONITORING_ROW_BASIS;
/** Said once, on the first check after the rows changed basis. */
export const MONITORING_REBASED_NOTE="De la această verificare, un contract cu mai mulți câștigători e o singură înregistrare, la valoarea întreagă a contractului; valoarea minimă se aplică valorii întregi. Reperul anterior a fost citit la fel, ca să nu apară schimbări care nu vin din date.";
export function refreshError(error:unknown):MonitoringError {
  if(error instanceof MonitoringError)return error;
  if(error instanceof MonitoringRefreshUnavailableError)return new MonitoringError("Datele nu au încă o actualizare completă și verificată. Urmărirea va putea fi verificată după încheierea actualizării; ultimul rezultat bun este păstrat.",409);
  if((error as {code?:string})?.code==="40001")return new MonitoringError("Urmărirea a fost modificată în timpul verificării. Nu am publicat rezultate parțiale; reîncearcă.",409);
  return new MonitoringError("Verificarea nu a putut fi încheiată. Ultimul rezultat complet este păstrat; această eroare nu înseamnă că nu s-a schimbat nimic.",503);
}

type Fragment=ReturnType<DbSql>;
/** An entity's identity as a check keeps it: fiscal, foreign or SEAP, else an explicit provisional one (never the name alone). */
const identityKey=(q:DbSql,entity:Fragment,id:Fragment):Fragment=>q`coalesce(
  case when ${entity}.cui_valid then 'cui:'||${entity}.cui_canonical end,
  case when ${entity}.foreign_id_norm is not null and ${entity}.country_code is not null then 'foreign:'||${entity}.country_code||':'||${entity}.foreign_id_norm end,
  (select 'sicap:'||s.namespace||':'||s.sicap_id::text from core.entity_sicap_ids s where s.entity_id=${id} order by s.namespace,s.sicap_id limit 1),
  case when ${id} is not null then 'unverified:'||${id}::text||':'||md5(concat_ws('|',${entity}.name_normalized,${entity}.country_code,${entity}.county)) else 'unknown' end)`;

/** What the selection's rows were before they were kept: how many, and their two sums (the shares, the whole values). */
export interface PopulationFigures{rows:number;shares:string;whole:string}
/**
 * Keeps the selection's records for one check, a contract once. `source`: the selection's rows as runRows hands them
 * (src, ref_id, the parties, closing_value, n_winners, contract_value_full …; the amounts as numbers or as exact text),
 * one per winner of a contract or one per contract. The row kept for a contract with several winners carries its whole value and all its winners, read from
 * the marts by the contract, so it is the same row whichever of its winners the selection holds.
 */
export async function persistPopulation(q:DbSql,runId:string,source:Fragment):Promise<PopulationFigures>{
  // The extra row is an explicit overflow detector, never a published sample.
  const [figures]=await q`with selection as materialized (select r.* from (${source}) r limit ${MONITORING_MAX_ROWS+1}),
    kept as (
      insert into app.monitoring_run_rows(run_id,source_key,row_no,record,value_exact)
      select ${runId},src_key,row_number() over(order by src_key),record,value from (
        select case when r.src='da' then 'da:'||r.ref_id::text else 'contract:'||c.ca_notice_contract_id::text end src_key,
        jsonb_build_object('src',r.src,'refId',case when r.src='contracts' then c.ca_notice_contract_id::text else r.ref_id::text end,
          'daCode',r.da_code,'date',left(r.finalization_date,10),'authorityId',r.authority_id::text,'authority',r.authority_name,
          'supplierId',coalesce(joint.first_id,r.supplier_id)::text,'supplier',coalesce(joint.first_name,r.supplier_name),'supplierIdentity',coalesce(joint.first_key,identity.supplier_key),
          'authorityIdentity',identity.authority_key,'county',r.county,'cpvCode',r.cpv_code,'cpvName',r.cpv_name,
          'valueExact',trim_scale(coalesce(r.contract_value_full::numeric,r.closing_value::numeric))::text,'caNoticeId',r.ca_notice_id::text,'tedPubnum',r.ted_pubnum,
          'state',r.state,'nWinners',r.n_winners,'contractValueFull',trim_scale(r.contract_value_full::numeric)::text,
          'valueSuspect',coalesce(r.value_suspect,false),
          'sourceUrl',case when r.src='da' then 'https://e-licitatie.ro/pub/direct-acquisition/view/'||r.ref_id::text
            when r.ca_notice_id is not null then 'https://e-licitatie.ro/pub/notices/ca-notices/view-c/'||r.ca_notice_id::text else null end,
          'tedUrl',case when r.ted_pubnum ~ '^[0-9-]+$' then 'https://ted.europa.eu/en/notice/-/detail/'||r.ted_pubnum else null end)
          ||case when joint.winners is null then '{}'::jsonb else jsonb_build_object('winners',joint.winners,'winnerIds',joint.winner_ids) end record,
        coalesce(r.contract_value_full::numeric,r.closing_value::numeric) value
        from (select s.*,row_number() over(partition by s.src,s.ref_id order by s.supplier_id nulls last) member_no from selection s) r
        left join core.contracts c on r.src='contracts' and c.id=r.ref_id
        left join core.entities supplier on supplier.id=r.supplier_id left join core.entities authority on authority.id=r.authority_id
        cross join lateral(select ${identityKey(q,q`supplier`,q`r.supplier_id`)} supplier_key,${identityKey(q,q`authority`,q`r.authority_id`)} authority_key) identity
        -- Every winner of a contract with several, by identity: the first names the row, all are listed.
        left join lateral(
          select jsonb_agg(jsonb_build_object('name',w.supplier_name,'identity',w.winner_key) order by w.winner_key,w.supplier_id) winners,
            jsonb_agg(w.supplier_id::text order by w.winner_key,w.supplier_id) winner_ids,
            (array_agg(w.supplier_id order by w.winner_key,w.supplier_id))[1] first_id,
            (array_agg(w.supplier_name order by w.winner_key,w.supplier_id))[1] first_name,
            (array_agg(w.winner_key order by w.winner_key,w.supplier_id))[1] first_key
          from (select t.supplier_id,t.supplier_name,${identityKey(q,q`winner`,q`t.supplier_id`)} winner_key
            from marts.contract_transactions t left join core.entities winner on winner.id=t.supplier_id where t.contract_id=r.ref_id) w
        ) joint on r.src='contracts' and r.n_winners>1
        where r.member_no=1
      ) frozen returning 1)
    select (select count(*) from selection)::int "rows",(select trim_scale(coalesce(sum(closing_value::numeric),0)) from selection)::text shares,
      (select trim_scale(coalesce(sum(coalesce(contract_value_full::numeric,closing_value::numeric)),0)) from selection)::text whole,(select count(*) from kept)::int kept`;
  return {rows:Number(figures!.rows),shares:String(figures!.shares),whole:String(figures!.whole)};
}

/**
 * A check stored with one row per winner, read as the rows are kept now: a contract once, from its stored rows alone
 * (nothing is recomputed from today's data). The row of the winner with the smallest identity carries the contract's
 * fields; its value is the whole value the rows stored beside the share. `share_min`, `share_max`: the smallest and
 * the largest share they held (what the old threshold read, row by row); `identities`: the winners the selection held.
 */
const rebasedRows=(q:DbSql,runId:string):Fragment=>q`(
  select x.source_key,x.share_min,x.share_max,x.identities,
    case when x.record->>'src'='contracts' then x.record||jsonb_build_object('valueExact',coalesce(x.record->>'contractValueFull',x.record->>'valueExact'),'rebased',true) else x.record end record,
    case when x.record->>'src'='contracts' then coalesce((x.record->>'contractValueFull')::numeric,x.value_exact) else x.value_exact end value_exact
  from (
    select k.source_key,r.record,r.value_exact,row_number() over w member_no,
      min(r.value_exact) over (partition by k.source_key) share_min,max(r.value_exact) over (partition by k.source_key) share_max,
      jsonb_agg(r.record->>'supplierIdentity') over (partition by k.source_key) identities
    from app.monitoring_run_rows r
    cross join lateral(select case when r.record->>'src'='contracts' then split_part(r.source_key,':supplier:',1) else r.source_key end source_key) k
    where r.run_id=${runId}
    window w as (partition by k.source_key order by r.record->>'supplierIdentity',r.source_key)
  ) x where x.member_no=1)`;

/** The previous check's total on the basis of today's rows, when it was stored per winner. */
export async function rebasedTotal(q:DbSql,runId:string):Promise<string|null>{
  const [row]=await q`select case when count(*) filter(where value_exact is null)=0 then trim_scale(coalesce(sum(value_exact),0))::text end total from ${rebasedRows(q,runId)} p`;
  return row?.total==null?null:String(row.total);
}

/**
 * The differences between two checks. `perWinnerBefore`: the previous check kept one row per winner. It is then read
 * a contract once (rebasedRows) and the two are compared on what both hold: the contract's own fields, never the list
 * of winners or which of them names the row, which the old rows could not say. On that one check a contract already
 * seen is alerted only if the old rows would have alerted it: the threshold reads the share, as it did (bounded from
 * below, so a share a ban under the threshold never passes), and a change counts only where one of the winners kept
 * then is still a winner (otherwise the old rows saw one leave and another enter, and the watch must follow those).
 * A contract never seen is judged as from now on: once, by its whole value.
 */
export async function persistDeltas(q:DbSql,runId:string,previousId:string,previousAt:string,observedAt:string,prefs:MonitoringPreferences,perWinnerBefore=false){
  const before:Fragment=perWinnerBefore?rebasedRows(q,previousId)
    :q`(select source_key,record,value_exact,null::numeric share_min,null::numeric share_max,null::jsonb identities from app.monitoring_run_rows where run_id=${previousId})`;
  // Entity ids change when entities are rebuilt: the identities beside them are what is compared.
  const compared=(record:Fragment):Fragment=>perWinnerBefore
    ?q`(${record}-array['authorityId','supplierId','winnerIds','winners','rebased']-case when coalesce((${record}->>'nWinners')::int,1)>1 then array['supplier','supplierIdentity'] else array[]::text[] end)`
    :q`(${record}-array['authorityId','supplierId','winnerIds'])`;
  const threshold=(a:Fragment,b:Fragment):Fragment=>q`((${prefs.minimumValueExact}::numeric=0) or coalesce(greatest(abs(${a}),abs(${b}))>=${prefs.minimumValueExact}::numeric,false))`;
  const wants=(type:string):Fragment=>q`${type}=any(${prefs.types}::text[])`;
  // No winner's share of a contract kept now is below this: the equal part, less the ban a rounding can move.
  const afterShare:Fragment=q`case when coalesce((after_record->>'nWinners')::int,1)>1 then after_value/(after_record->>'nWinners')::int-0.01 else after_value end`;
  const relevant:Fragment=perWinnerBefore
    ?q`type=any(${prefs.types}::text[]) and case
        when type='added' then ${threshold(q`before_value`,q`after_value`)}
        when type='removed' then ${threshold(q`share_max`,q`null::numeric`)}
        when kept_winner then ${threshold(q`share_min`,afterShare)}
        else (${wants("removed")} and ${threshold(q`share_max`,q`null::numeric`)}) or (${wants("added")} and ${threshold(afterShare,q`null::numeric`)}) end`
    :q`type=any(${prefs.types}::text[]) and ${threshold(q`before_value`,q`after_value`)}`;
  await q`insert into app.monitoring_deltas(run_id,row_no,source_key,type,classification,before_record,after_record,changed_fields,amount_difference_exact,relevant)
    select ${runId},row_number() over(order by source_key),source_key,type,
      case when type='removed' then 'left_selection' when type='changed' then 'source_changed'
        when source_date is null or source_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or source_date>left(${observedAt}::text,10) then 'date_unknown'
        when source_date>left(${previousAt}::text,10) then 'new_dated_record' else 'historical_first_observed' end,
      before_record,after_record,
      coalesce((select jsonb_agg(k order by k) from jsonb_object_keys(coalesce(before_compared,'{}'::jsonb)||coalesce(after_compared,'{}'::jsonb)) k
        where before_compared->k is distinct from after_compared->k),'[]'::jsonb),
      case when (before_record is not null and before_value is null) or (after_record is not null and after_value is null) then null
        else coalesce(after_value,0)-coalesce(before_value,0) end,
      ${relevant}
    from (select coalesce(a.source_key,b.source_key) source_key,b.record before_record,a.record after_record,b.value_exact before_value,a.value_exact after_value,
      ${compared(q`b.record`)} before_compared,${compared(q`a.record`)} after_compared,b.share_min,b.share_max,
      -- One of the winners the old rows held is a winner of the contract as kept now.
      exists(select 1 from jsonb_array_elements_text(coalesce(b.identities,'[]'::jsonb)) held(identity)
        where held.identity=a.record->>'supplierIdentity' or held.identity in (select w->>'identity' from jsonb_array_elements(coalesce(a.record->'winners','[]'::jsonb)) w)) kept_winner,
      case when b.source_key is null then 'added' when a.source_key is null then 'removed' else 'changed' end type,
      a.record->>'date' source_date
      from (select * from app.monitoring_run_rows where run_id=${runId}) a
      full outer join ${before} b using(source_key)
      where ${compared(q`a.record`)} is distinct from ${compared(q`b.record`)}) differences`;
}

/** All publication and source copying happens under the coordinated refresh gate. */
export async function evaluateMonitoringWatch(watchId:string,expectedCheckpointId?:string,sql=monitoringDatabase()):Promise<string|null>{
  const attemptAt=new Date().toISOString();
  try{return await withMonitoringSnapshot(sql,async(q,checkpoint)=>{
    const [lock]=await q`select pg_try_advisory_xact_lock(hashtextextended(${"monitoring:"+watchId},0)) locked`;
    if(!lock?.locked)return null;
    const [watch]=await q`select * from app.monitoring_watches where id=${watchId}`;
    if(!watch||watch.paused)return null;
    const [existing]=await q`select id::text from app.monitoring_runs where watch_id=${watchId} and checkpoint_id=${checkpoint.id}`;
    if(existing)return String(existing.id);
    const previous=watch.last_success_run_id?(await q`select *,to_char(checked_at at time zone 'Europe/Bucharest','YYYY-MM-DD"T"HH24:MI:SS') observed_at from app.monitoring_runs where id=${watch.last_success_run_id} and watch_id=${watchId}`)[0]:null;
    if(previous&&BigInt((previous.checkpoint as MonitoringCheckpoint).version)>=BigInt(checkpoint.version))throw new MonitoringError("Această actualizare a fost deja verificată.",409);
    const spec=watch.spec as AskSpec,grounding=watch.grounding as Grounding,prefs=watch.preferences as MonitoringPreferences;
    // Stored by a newer release (a key or a fixed group this code does not apply):
    // refused, so the last good result stays and is never replaced by the whole selection.
    const newer=monitoringNewerError(watch.spec,watch.options);if(newer)throw new MonitoringError(newer,422);
    await assertMonitoringBindings(q,spec,grounding,watch.options);
    // A group's fixed members (plan §2.8): followed through redirects, outside the strict bindings; the answer and the sources are theirs.
    const {members:storedMembers,...selection}=(watch.options??{}) as MonitoringOptions;
    const members=storedMembers===undefined?null:monitoringMembers(storedMembers);
    const mismatch=members?membersOfQuestion(spec,members):null;if(mismatch)throw mismatch;
    const resolved=members?await resolveWatchMembers(q,members):null;
    const fixed=members&&resolved?{role:members.role,ids:resolved.ids,frozen:members.ids.length,frozenAt:members.frozenAt}:undefined;
    const database=useSnapshotCoverage(captureTransaction(q)),answer=await runSpec(database,spec,grounding,fixed?{fixedMembers:fixed}:{});
    if("error"in answer)throw new MonitoringError(answer.error,422);
    // answer: the version of this question's answer (lib/ask/answer-core.ts), so a release that changes one block or key alerts only its watches.
    // Stored only once a release bumped it: absent reads the same, and code from before F0 (jsonb equality) then sees no false change after a revert.
    const version=answerVersion(spec,answer);
    const runId=randomUUID(),methodology={...MONITORING_METHODOLOGY,refresh:checkpoint.methodology,...(isFirstAnswerVersion(version,spec.block)?{}:{answer:version})};
    const [time]=await q`select to_char(transaction_timestamp() at time zone 'Europe/Bucharest','YYYY-MM-DD"T"HH24:MI:SS') observed_at`;
    const observedAt=String(time!.observed_at);
    await q`insert into app.monitoring_runs(id,watch_id,checkpoint_id,previous_run_id,kind,row_count,known_value_exact,counts,relevant_counts,preferences,result,methodology,checkpoint,notes)
      values(${runId},${watchId},${checkpoint.id},${previous?.id??null},'baseline',0,0,'{}','{}',${json(prefs)}::jsonb,${json(answer.data)}::jsonb,${json(methodology)}::jsonb,${json(checkpoint)}::jsonb,'[]')`;
    let selected:PopulationFigures|null=null;
    const sources=await runRows(database,spec,grounding,0,{...selection,...(fixed?{fixedMembers:fixed}:{}),capture:{maxRows:MONITORING_MAX_ROWS,persist:async(database,query)=>{selected=await persistPopulation(database,runId,query);}}});
    if("error"in sources)throw new MonitoringError(sources.error,422);
    const figures=selected as PopulationFigures|null;
    if(sources.total>MONITORING_MAX_ROWS)throw new MonitoringError(`Selecția are ${countWords(sources.total,"înregistrare","înregistrări")}; o urmărire poate include cel mult 200.000. Restrânge perioada, instituția sau domeniul. Nu am salvat un eșantion.`,422);
    // The rows handed over are the whole selection: as many as the selection counts, and their sum is the selection's
    // (the sum of the shares, or of the whole values where the selection's records are contracts). What is kept is
    // then counted from the kept rows themselves: contracts once, at their whole value.
    const [reconciled]=figures?await q`select ${figures.shares}::numeric=${sources.value}::numeric or ${figures.whole}::numeric=${sources.value}::numeric ok`:[];
    if(!figures||figures.rows!==sources.total||!reconciled?.ok)throw new MonitoringError("Lista surselor nu se reconciliază cu selecția. Verificarea nu a fost publicată.",422);
    const [totals]=await q`select count(*)::int n,trim_scale(coalesce(sum(value_exact),0))::text known,count(*) filter(where value_exact is null)::int unknown
      from app.monitoring_run_rows where run_id=${runId}`;
    // The first check after one stored per winner: the previous rows and total are read a contract once, as today's.
    const rebase=!!previous&&isPerWinnerRun(previous.methodology);
    const previousTotal:string|null=!previous?null:rebase?await rebasedTotal(q,String(previous.id)):previous.total_exact==null?null:String(previous.total_exact);
    if(previous)await persistDeltas(q,runId,String(previous.id),String(previous.observed_at),observedAt,prefs,rebase);
    const [counts]=await q`select count(*) filter(where type='added')::int added,count(*) filter(where type='removed')::int removed,count(*) filter(where type='changed')::int changed,
      count(*) filter(where type='added' and relevant)::int relevant_added,count(*) filter(where type='removed' and relevant)::int relevant_removed,count(*) filter(where type='changed' and relevant)::int relevant_changed
      from app.monitoring_deltas where run_id=${runId}`;
    const [comparisons]=await q`select case when ${previousTotal}::numeric is not null and ${totals!.unknown}=0 then ${totals!.known}::numeric-${previousTotal}::numeric else null end::text difference`;
    // The parent result does not describe an optional drawer subgroup/search.
    // Retain it as context, but it cannot alert on changes outside that list.
    // Both sides are compared as stored JSON: the core of the answer, and the
    // methodology with the answer versions read the same way (a run from before F0 has none).
    const localSelection=monitoringHasLocalSelection(selection);
    const resultChanged=!localSelection&&!!previous&&!sameAnswerCore(spec.block,previous.result,answer.data);
    const methodologyChanged=!!previous&&methodologiesDiffer(previous.methodology as Record<string,unknown>|null,methodology,spec.block);
    const all={added:counts!.added,removed:counts!.removed,changed:counts!.changed},relevant={added:counts!.relevant_added,removed:counts!.relevant_removed,changed:counts!.relevant_changed};
    const sourceChanges=all.added+all.removed+all.changed;
    // Ordinary aggregates naturally change with their rows. Historical profile
    // recalculations remain an independent event even when records also change.
    // A methodology alert explains a changed result: one alert, not a second "recalculated".
    // A watch that does not follow methodology changes still hears of the new result.
    // The change of the rows' basis is the site's, not the data's (owner, 15 December 2026: watches move without
    // alerts): on that one check neither the new methodology nor a result recomputed under it alerts. The check still
    // says the methodology changed, and what did.
    const methodologyAlert=methodologyChanged&&!rebase&&prefs.types.includes("methodology");
    const recalculated=resultChanged&&!rebase&&!methodologyAlert&&(isHistoricalProfile(spec)||sourceChanges===0);
    const hasAlert=!!previous&&(relevant.added+relevant.removed+relevant.changed>0||recalculated&&prefs.types.includes("recalculated")||methodologyAlert);
    // A trend's group and window (plan §2.8): where the fixed members stand in the live group, and a moved `auto` window.
    const groupNotes=members&&resolved?groupCheckNotes(members,{day:formatBucharestDay(members.frozenAt),missing:resolved.missing,redirected:resolved.redirected,movement:answer.movement??null}):[];
    const windowNote=spec.block==="trend"?movedWindowNote(previous?.result,answer.data):null;
    const notes=[...answer.caveats,...sources.scopeNotes,...groupNotes,...(windowNote?[windowNote]:[]),...(localSelection?[MONITORING_LOCAL_SCOPE_NOTE]:[]),"Primele observații istorice nu sunt confirmări ale datei importului.",...(previous?[]:["Acesta este punctul de plecare. Înregistrările existente nu generează alerte."]),...(resultChanged?["Rezultatul calculat s-a schimbat; sursele și metodologia pot fi verificate separat."]:[]),...(rebase?[MONITORING_REBASED_NOTE]:methodologyChanged?[MONITORING_METHODOLOGY_CHANGED_NOTE]:[])];
    // A pause/preference edit committed during the read aborts this RR
    // publication; it cannot publish under an outdated owner decision.
    await q`select id from app.monitoring_watches where id=${watchId} for update`;
    await q`update app.monitoring_runs set kind=${!previous?"baseline":sourceChanges||resultChanged||methodologyChanged?"update":"unchanged"},
      row_count=${totals!.n},total_exact=${totals!.unknown?null:totals!.known},known_value_exact=${totals!.known},unknown_values=${totals!.unknown},previous_total_exact=${previousTotal},total_difference_exact=${comparisons!.difference},
      counts=${json(all)}::jsonb,relevant_counts=${json(relevant)}::jsonb,has_alert=${hasAlert},result_changed=${resultChanged},methodology_changed=${methodologyChanged},notes=${json(notes)}::jsonb where id=${runId}`;
    await q`update app.monitoring_watches set last_success_run_id=${runId},last_success_at=now(),last_attempt_at=now(),last_error=null where id=${watchId}`;
    return runId;
  },expectedCheckpointId);}catch(error){
    const failure=refreshError(error);
    await sql`update app.monitoring_watches set last_error=${failure.message},last_attempt_at=${attemptAt}::timestamptz
      where id=${watchId} and (last_attempt_at is null or last_attempt_at<=${attemptAt}::timestamptz)`;
    throw failure;
  }
}

export async function checkAllMonitoringWatches(opts:{checkpointId?:string;limit?:number}={},sql=monitoringDatabase()){
  const limit=opts.limit??100;
  if(!Number.isSafeInteger(limit)||limit<1||limit>1000)throw new MonitoringError("Limita verificărilor trebuie să fie între 1 și 1.000.");
  const status=await getMonitoringRefreshStatus(sql);
  if(!status.available||!status.current||opts.checkpointId&&opts.checkpointId!==status.current.id)throw new MonitoringError("Nu există o actualizare completă și verificată potrivită. Nu am verificat urmăriri.",409);
  const checkpointId=status.current.id;
  const watches=await sql`select w.id::text from app.monitoring_watches w where not w.paused
    and not exists(select 1 from app.monitoring_runs r where r.watch_id=w.id and r.checkpoint_id=${checkpointId})
    order by w.last_attempt_at nulls first,w.created_at,w.id limit ${limit}`;
  let completed=0,failed=0,skipped=0;
  for(const watch of watches){try{const id=await evaluateMonitoringWatch(watch.id,checkpointId,sql);if(id)completed++;else skipped++;}catch{failed++;}}
  return {checkpointId,selected:watches.length,completed,failed,skipped,moreMayRemain:watches.length===limit};
}
