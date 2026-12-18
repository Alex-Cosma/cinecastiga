import {DA_RESCAN_DAYS,DA_STRATEGY} from './da-partition.js';
import {daAwardTask} from './da-award.js';
import {task} from './plan.js';
import {insertTasks} from './runner.js';
import {TED_OVERLAP_DAYS,tedPackageCandidates,tedPackageTask,tedReverifications,tedVerifyTask} from './ted.js';
import type {DbSql} from '@seap/db';
import {TED_PREFILTER_VERSION} from '../scrape/ted/package.js';

/** Metadata only, no traffic. Once `ted-enable` queued the first package: the next OJ S
 * issue (and, after a 404 in a later year, the new year's first issue), at most once per
 * hour per issue and one in flight; failed day verifications are searched again daily. */
export async function advanceTedPackages(tx:DbSql,batch:string,now?:Date){
 const attempts=await tx`select params->>'ojs' ojs,status,(result->>'published')::boolean published,extract(epoch from finished_at)*1000 finished_ms
  from app.collection_tasks where batch_id=${batch} and stream='ted' and kind='ted-package'`;
 if(!attempts.length)return 0;
 const [clock]=await tx`select extract(epoch from x)*1000 now_ms,to_char(x at time zone 'Europe/Bucharest','YYYY-MM-DD') today,to_char(x at time zone 'Europe/Bucharest','YYYY-MM-DD"T"HH24') attempt
  from (select coalesce(${now?.toISOString()??null}::timestamptz,clock_timestamp()) x) c`;
 const today=String(clock!.today);
 // A failed day verification of a package read before the current pre-filter: download that issue again.
 const redownload=(await tx`select distinct v.params->>'ojs' ojs from app.collection_tasks v
  where v.batch_id=${batch} and v.stream='ted' and v.kind='ted-list' and v.params ? 'ojs' and v.status='failed' and v.error like 'TED: verificare eșuată%'
   and not exists(select 1 from app.collection_tasks p where p.batch_id=${batch} and p.stream='ted' and p.kind='ted-package' and p.params->>'ojs'=v.params->>'ojs'
    and (p.status in ('pending','running') or p.status='complete' and coalesce((p.result->>'prefilter')::int,1)>=${TED_PREFILTER_VERSION}))`).map(r=>String(r.ojs));
 const candidates=tedPackageCandidates({redownload,attempts:attempts.map(a=>({ojs:String(a.ojs),status:String(a.status),published:a.published==null?null:Boolean(a.published),finishedMs:a.finished_ms==null?null:Number(a.finished_ms)})),nowMs:Number(clock!.now_ms),year:Number(today.slice(0,4))});
 const verifications=await tx`select params->>'ojs' as ojs,params->>'from' as day,params->>'tedScan' as scan,status,error from app.collection_tasks
  where batch_id=${batch} and stream='ted' and kind='ted-list' and params ? 'ojs' and (params->>'from')::date>=${today}::date-${TED_OVERLAP_DAYS+1}::int`;
 const again=tedReverifications(verifications.map(v=>({ojs:String(v.ojs),day:String(v.day),scan:String(v.scan),status:String(v.status),error:v.error==null?null:String(v.error)})),today);
 const tasks=[...candidates.map(ojs=>tedPackageTask(batch,ojs,String(clock!.attempt))),...again.map(v=>tedVerifyTask(batch,v.ojs,v.day,today))];
 if(!tasks.length)return 0;
 await insertTasks(tx,tasks);
 await tx`update app.collection_batches set status='collecting' where id=${batch} and status<>'collecting'`;
 return tasks.length;
}

/** Metadata only. Append immutable closed windows; never rewrite existing tasks or retry budgets. */
export async function advanceRecovery(q:DbSql,{enable=false,now}:{enable?:boolean;now?:Date}={}){
 return q.begin(async tx=>{
  const [control]=await tx`select maintenance,collection_during_maintenance from app.collection_control where id=1 for update`;
  if(!control||(control.maintenance&&!control.collection_during_maintenance))return null;
  if(control.maintenance&&(await tx`select id from app.processing_runs where status='running' limit 1`).length)return null;
  const batches=await tx`select * from app.collection_batches order by created_at for update`;
  if(!batches.length)return null;
  if(batches.length!==1)throw Error('Inspect multiple recovery batches before advancing their scope.');
  const b=batches[0]!;
  if(!enable&&!b.follow_latest)return null;
  // TED runs on OJ S issues, not closed days: checked on every tick, at most hourly per issue.
  const tedTasks=await advanceTedPackages(tx as unknown as DbSql,String(b.id),now);
  const [clock]=await tx`select (d::date-case when d::time<'02:00'::time then 2 else 1 end)::text target from
   (select coalesce(${now?.toISOString()??null}::timestamptz,clock_timestamp()) at time zone 'Europe/Bucharest' d) x`;
  const target=String(clock!.target);
  if(target<=String(b.end_day)){
   if(enable&&!b.follow_latest){
    await tx`update app.collection_batches set follow_latest=true,seed_end_day=coalesce(seed_end_day,end_day) where id=${b.id}`;
    await tx`insert into app.collection_audit(actor_id,actor_name,action,before,after) values('system:recovery-scope','Colector','recovery-scope',${JSON.stringify({batchId:b.id,endDay:b.end_day,followLatest:false})}::jsonb,${JSON.stringify({batchId:b.id,endDay:b.end_day,followLatest:true,added:0})}::jsonb)`;
   }
   return {batchId:b.id,endDay:b.end_day,added:0,...(tedTasks?{tedTasks}:{})};
  }
  const [range]=await tx`select (${b.end_day}::date+1)::text start`;
  const from=String(range!.start);
  // Include catalogue-discovered authorities even if nightly core processing has not published them yet.
  let da:{id:unknown}[]=[],daAward:{id:unknown}[]=[];
  if(b.da_strategy===DA_STRATEGY){
   // Revisit the trailing week: source values/states change without changing dates.
   const days=await tx`select d::date::text unit_day from generate_series(least(${from}::date,greatest('2026-07-01'::date,${target}::date-${DA_RESCAN_DAYS-1}::int)),${target}::date,interval '1 day') d`;
   const tasks=days.map(d=>task(String(b.id),'da','da',{from:String(d.unit_day),to:String(d.unit_day),daStrategy:DA_STRATEGY,daScan:target,page:0},10));
   await insertTasks(tx as unknown as DbSql,tasks);da=tasks.map(t=>({id:t.key}));
   // The award notices of direct acquisitions (online and offline), and separately the ones SEAP marks as from the
   // catalogue: the same days, the same scan.
   const awards=days.flatMap(d=>[daAwardTask(String(b.id),String(d.unit_day),target,10),daAwardTask(String(b.id),String(d.unit_day),target,10,{online:true})]);
   await insertTasks(tx as unknown as DbSql,awards);daAward=awards.map(t=>({id:t.key}));
   const [week]=await tx`select date_trunc('week',${target}::date)::date::text unit_day`;
   await insertTasks(tx as unknown as DbSql,[task(String(b.id),'catalogue','cpv-catalogue',{from:String(week!.unit_day),to:String(week!.unit_day),page:0},0)]);
  }else da=await tx`with authorities as (
   select sicap_id id from core.entity_sicap_ids where namespace='authority'
   union select (params->>'authorityId')::bigint from app.collection_tasks where batch_id=${b.id} and kind='da'
  ) insert into app.collection_tasks(batch_id,key,partition,stream,kind,params,priority)
   select ${b.id},'da:da:'||id||':'||${from}||':'||${target}||':0','da:da:'||id||':'||${from}||':'||${target},'da','da',jsonb_build_object('authorityId',id,'from',${from}::text,'to',${target}::text,'page',0),10 from authorities where id is not null
   on conflict(batch_id,key) do nothing returning id`;
  const notices=await tx`insert into app.collection_tasks(batch_id,key,partition,stream,kind,params,priority)
   select ${b.id},f||':list::'||d::date||':'||d::date||':0',f||':list::'||d::date||':'||d::date,f,'list',jsonb_build_object('from',d::date::text,'to',d::date::text,'page',0),10
   from generate_series(${from}::date,${target}::date,interval '1 day') d cross join unnest(array['tenders','awards']) f
   on conflict(batch_id,key) do nothing returning id`;
  const catalogue=await tx`insert into app.collection_tasks(batch_id,key,partition,stream,kind,params,priority)
   values(${b.id},${`catalogue:catalogue::${from}:${target}:0`},${`catalogue:catalogue::${from}:${target}`},'catalogue','catalogue',${JSON.stringify({from,to:target,page:0})}::jsonb,10)
   on conflict(batch_id,key) do nothing returning id`;
  const added=da.length+daAward.length+notices.length+catalogue.length+tedTasks;
  await tx`update app.collection_batches set seed_end_day=coalesce(seed_end_day,end_day),end_day=${target},follow_latest=true,status='collecting' where id=${b.id}`;
  await tx`insert into app.collection_audit(actor_id,actor_name,action,before,after) values('system:recovery-scope','Colector','recovery-scope',${JSON.stringify({batchId:b.id,endDay:b.end_day,followLatest:b.follow_latest})}::jsonb,${JSON.stringify({batchId:b.id,from,endDay:target,followLatest:true,added,direct:da.length,directAwardNotices:daAward.length,noticeDays:notices.length,catalogue:catalogue.length})}::jsonb)`;
  return {batchId:b.id,from,endDay:target,added,...(tedTasks?{tedTasks}:{})};
 });
}
