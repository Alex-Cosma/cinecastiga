import {DA_STRATEGY} from './da-partition.js';
import {NoticeDetailValidationError} from './notice-details.js';
import {CollectionProxyFailureError,collectionQuietWindow,seapInternalErrorLocation,diagnosticError,sanitizeDiagnostics,CollectionSuspendedError,collectionHeartbeat,collectionWorkerId,pauseCollectionStreamInTransaction,withCollectionStream,type DbSql} from '@seap/db';
import {searchTedNotices,tedCountryWindowQuery,type TedClient} from '@seap/scraper-clients';
import {fetchTedDailyPackage,getTedCollectionClient,type TedPackageResponse} from '../scrape/ted/collection-client.js';
import {readTedDailyPackage} from '../scrape/ted/package.js';
import {LEGACY_TED_TASK,TED_NOTICE_TYPE,TED_PAGE_SIZE,TedVerificationError,verifyTedDay,type TedPackageFetch} from './ted.js';
import {daAwardFilter} from './da-award.js';
import {listDaAwardNotices,searchCpvs,getDirectAcquisitionDetail,getNoticeContracts,getNoticeDetailPart,type NoticeDetailParams,ScrapeError,listContractingAuthorities,listDirectAcquisitions,listNotices,NOTICE_TYPE_IDS,type ElicitatieClient} from '@seap/scraper-clients';
import {archiveDocumentsSql} from '../scrape/archive.js';
import {isoDaysAgo} from '../scrape/window.js';
import {planResponse,task,noticePageSize,NoticePageOverlapError,PageTotalChangedError,TOTAL_RESTART_LIMIT,BACKGROUND_PRIORITY,type Task,type PageResult} from './plan.js';
import {compareNoticeInventory} from './inventory.js';
import type {NoticeListItem} from '@seap/scraper-clients';
export const RECOVERY_LOCK=[729114,5] as const;
export const recoveryWorker=collectionWorkerId('recovery');
const streams=['da','tenders','awards','catalogue','ted'] as const;
export async function insertTasks(q:DbSql,tasks:Task[]){
 for(const t of tasks)await q`insert into app.collection_tasks(batch_id,key,partition,stream,kind,params,priority,status,error) values(${t.batch_id},${t.key},${t.partition},${t.stream},${t.kind},${JSON.stringify(t.params)}::jsonb,${t.priority},${t.status??'pending'},${t.error??null}) on conflict(batch_id,key) do nothing`;
}
/** No source traffic. Freeze the last closed day and seed known authorities. */
export async function seedRecovery(q:DbSql,end=isoDaysAgo(1)){
 if(!/^2026-\d{2}-\d{2}$/.test(end)||end<'2026-07-01'||end>isoDaysAgo(1))throw Error('Recovery end must be a closed 2026 day after July 1.');
 const batch=`recovery-${end}`;
 await q.begin(async tx=>{
  const [existing]=await tx`select id from app.collection_batches limit 1`;
  if(existing){if(existing.id!==batch)throw Error('An existing recovery batch must be inspected before starting another.');return;}
  await tx`insert into app.collection_batches(id,end_day,seed_end_day) values(${batch},${end},${end})`;
  await tx`insert into app.collection_tasks(batch_id,key,partition,stream,kind,params,priority)
   select ${batch},'da:da:'||s.sicap_id||':2026-07-01:'||${end}||':0','da:da:'||s.sicap_id||':2026-07-01:'||${end},'da','da',jsonb_build_object('authorityId',s.sicap_id,'from','2026-07-01','to',${end}::text,'page',0),case when e.name_normalized='municipiul buzau' then 0 else 10 end
   from core.entity_sicap_ids s join core.entities e on e.id=s.entity_id where s.namespace='authority'`;
  await tx`insert into app.collection_tasks(batch_id,key,partition,stream,kind,params,priority)
   select ${batch},f||':list::'||d::date||':'||d::date||':0',f||':list::'||d::date||':'||d::date,f,'list',jsonb_build_object('from',d::date::text,'to',d::date::text,'page',0),case when d::date=${end}::date then 0 else 10 end
   from generate_series('2026-01-01'::date,${end}::date,interval '1 day') d cross join unnest(array['tenders','awards']) f`;
  await insertTasks(tx as unknown as DbSql,[task(batch,'catalogue','catalogue',{page:0},0)]);
 });
 return batch;
}
/** The package body is read (gunzip + strict tar) after the gated request has finished. */
export async function fetchTedPackage(ojs:string,download:(ojs:string)=>Promise<TedPackageResponse>=fetchTedDailyPackage):Promise<TedPackageFetch>{
 const r=await download(ojs);
 if(r.status!==200||!r.bytes)return {status:r.status,filename:r.filename};
 return {status:r.status,filename:r.filename,...await readTedDailyPackage(r.bytes)};
}
export async function fetchTask(client:ElicitatieClient,t:Task,ted:()=>TedClient=getTedCollectionClient,tedPackage:(ojs:string)=>Promise<TedPackageResponse>=fetchTedDailyPackage):Promise<unknown>{
 return withCollectionStream(t.stream,async()=>{
  const p=t.params;
  // Legacy per-notice XML / unlinked day searches are never fetched (ted-enable supersedes them).
  if(t.kind==='ted-xml'||t.kind==='ted-list'&&!p.ojs)throw Error(LEGACY_TED_TASK);
  // TED: TED's own client, through the same gate and proxies; TED pages are 1-based.
  if(t.kind==='ted-list')return searchTedNotices(ted(),{query:tedCountryWindowQuery({country:'ROU',noticeType:TED_NOTICE_TYPE,start:p.from!,end:p.from!}),page:p.page+1,limit:TED_PAGE_SIZE});
  if(t.kind==='ted-package')return fetchTedPackage(p.ojs!,tedPackage);
  if(t.kind==='cpv-catalogue')return searchCpvs(client,{pageIndex:p.page,pageSize:50});
  if(t.kind==='catalogue')return listContractingAuthorities(client,{pageIndex:p.page,pageSize:2000});
  if(t.kind==='da-detail')return (await getDirectAcquisitionDetail(client,p.noticeId!)).data;
  if(t.kind==='da-award')return (await listDaAwardNotices(client,daAwardFilter(t))).data;
  if(t.kind==='da')return (await listDirectAcquisitions(client,{finalizationDateStart:p.from!,finalizationDateEnd:p.to!,contractingAuthorityId:p.authorityId??null,...(p.cpvPrefix?{cpvCodeText:p.cpvPrefix}:{}),pageIndex:p.page,pageSize:2000})).data;
  if(t.kind==='list')return (await listNotices(client,{sysNoticeTypeIds:t.stream==='tenders'?NOTICE_TYPE_IDS.participation:NOTICE_TYPE_IDS.award,startPublicationDate:p.from!,endPublicationDate:p.to!,pageIndex:p.page,pageSize:noticePageSize(t)})).data;
  if(t.kind==='detail')return (await getNoticeDetailPart(client,p as NoticeDetailParams)).data;
  return (await getNoticeContracts(client,{caNoticeId:p.noticeId!,skip:p.page*200,take:200})).data;
 },{taskId:t.id,batchId:t.batch_id,partition:t.partition,kind:t.kind,parameters:t.params});
}
/** Replace an unstable small daily pagination with one bounded source response.
 * Original attempts/results remain audited; the replacement must still prove
 * every distinct identity and exactly the same source total. No recursive retry. */
export async function scheduleNoticeOverlapRecovery(q:DbSql,t:Task,total:number){
 if(t.kind!=='list'||!['awards','tenders'].includes(t.stream)||t.params.singlePageTotal!==undefined||!t.params.from||t.params.from!==t.params.to||!Number.isSafeInteger(total)||total<1||total>2000)return false;
 const replacement=task(t.batch_id,t.stream,'list',{...t.params,page:0,singlePageTotal:total},0);
 await q.begin(async tx=>{
  const rows=await tx`select * from app.collection_tasks where batch_id=${t.batch_id} and partition=${t.partition} for update`;
  if(!rows.some(r=>String(r.id)===String(t.id)&&r.status==='running')||rows.some(r=>!['complete','running'].includes(r.status)))throw Error('Notice partition ownership changed');
  if((await tx`select id from app.collection_tasks where batch_id=${t.batch_id} and key=${replacement.key}`).length)throw Error('Notice single-page recovery was already attempted');
  await insertTasks(tx as unknown as DbSql,[replacement]);
  await tx`insert into app.collection_audit(actor_id,actor_name,action,before,after) values('system:collector','Reverificare paginare','notice-pagination-recovery',${JSON.stringify({tasks:rows})}::jsonb,${JSON.stringify({replacement:replacement.key,total,pageSize:2000})}::jsonb)`;
  await tx`update app.collection_tasks set status='split',finished_at=clock_timestamp(),error='Paginare suprapusă; reverificare într-o singură pagină.',result=coalesce(result,'{}'::jsonb)||${JSON.stringify({supersededBy:replacement.key})}::jsonb where batch_id=${t.batch_id} and partition=${t.partition}`;
  await tx`update app.collection_retries set status='resolved',retry_at=null,updated_at=clock_timestamp() where task_id=${t.id!} and status='pending'`;
 });
 return true;
}
/** A day's list whose total moved between pages is listed again from its first page, under its own partition; the
 * superseded pages stay audited. A recent day still growing at the source is the usual cause, so this is no reason to
 * stop the collection. Returns false (and the caller stops as before) when the partition is not in a clean state. */
export async function scheduleTotalRestart(q:DbSql,t:Task){
 if(!['list','catalogue','da','da-award'].includes(t.kind)||t.params.singlePageTotal!==undefined)return false;
 const attempt=Number(t.params.totalRestart??0);
 if(attempt>=TOTAL_RESTART_LIMIT)return false;
 const replacement=task(t.batch_id,t.stream,t.kind,{...t.params,page:0,totalRestart:attempt+1},t.priority);
 return q.begin(async tx=>{
  const rows=await tx`select id,key,status from app.collection_tasks where batch_id=${t.batch_id} and partition=${t.partition} for update`;
  if(!rows.some(r=>String(r.id)===String(t.id)&&r.status==='running')||rows.some(r=>!['complete','running'].includes(r.status)))return false;
  if((await tx`select id from app.collection_tasks where batch_id=${t.batch_id} and key=${replacement.key}`).length)return false;
  await insertTasks(tx as unknown as DbSql,[replacement]);
  await tx`insert into app.collection_audit(actor_id,actor_name,action,before,after) values('system:collector','Reluarea listei zilei','list-total-restart',${JSON.stringify({tasks:rows.map(r=>({id:String(r.id),key:r.key,status:r.status}))})}::jsonb,${JSON.stringify({replacement:replacement.key,attempt:attempt+1,limit:TOTAL_RESTART_LIMIT})}::jsonb)`;
  await tx`update app.collection_tasks set status='split',finished_at=coalesce(finished_at,clock_timestamp()),error='Totalul s-a modificat între pagini; lista zilei se reia de la prima pagină.',result=coalesce(result,'{}'::jsonb)||${JSON.stringify({supersededBy:replacement.key})}::jsonb where batch_id=${t.batch_id} and partition=${t.partition}`;
  await tx`update app.collection_retries set status='resolved',retry_at=null,updated_at=clock_timestamp() where task_id=${t.id!} and status='pending'`;
  return true;
 });
}
/** Caller holds RECOVERY_LOCK for the entire worker lifetime, including archive commits. */
export async function recoverInterrupted(q:DbSql){
 const rows=await q`update app.collection_tasks set status='failed',error='Worker întrerupt. Verifică răspunsul și arhiva înainte de reprogramare.',finished_at=now() where status='running' returning id`;
 if(rows.length)await q`update app.collection_control set blocked_reason='Colector întrerupt înainte de confirmarea arhivei. Verifică sarcinile eșuate.',blocked_until=clock_timestamp()+interval '120 seconds' where id=1`;
 return rows.length;
}
export async function recoveryStep(q:DbSql,fetcher:(t:Task)=>Promise<unknown>,lane='0'){
 await collectionHeartbeat(q,`${recoveryWorker}:${lane}`,'ingestion','idle');
 if((await collectionQuietWindow(q)).active)return false;
 const claimed=await q.begin(async tx=>{
  const [c]=await tx`select paused,maintenance,collection_during_maintenance,blocked_reason,daily_limit,paused_streams,background_lanes from app.collection_control where id=1`;
  if(!c||c.paused||(c.maintenance&&!c.collection_during_maintenance)||c.blocked_reason)return null;
  if(c.maintenance&&(await tx`select id from app.processing_runs where status='running' limit 1`).length)return null;
  if(c.daily_limit!==null){const [n]=await tx`select count(*)::int n from app.collection_requests where started_at>=((now() at time zone 'Europe/Bucharest')::date::timestamp at time zone 'Europe/Bucharest')`;if(Number(n?.n)>=c.daily_limit)return null;}
  const [b]=await tx`select * from app.collection_batches where status='collecting' order by created_at limit 1 for update`;
  if(!b)return null;
  const [retry]=await tx`select x.task_id,x.retry_at>clock_timestamp() waiting from app.collection_retries x join app.collection_requests r on r.id=x.last_request_id join app.collection_tasks t on t.id=x.task_id where x.status='pending' and ((r.proxy_id is null and r.stream<>'ted') or (x.retry_at<=clock_timestamp() and t.status='pending' and t.batch_id=${b.id} and not (t.stream=any(${c.paused_streams}::text[])))) order by (r.proxy_id is null) desc,x.retry_at,x.task_id limit 1`;
  if(retry){
   const [t]=await tx`select * from app.collection_tasks where id=${retry.task_id} for update`;
   if(!t||t.status!=='pending'||t.batch_id!==b.id||retry.waiting||c.paused_streams.includes(t.stream))return null;
   await tx`update app.collection_tasks set status='running',started_at=clock_timestamp() where id=${t.id}`;
   return {t:t as unknown as Task,end:String(b.seed_end_day??b.end_day)};
  }
  for(let i=0;i<streams.length;i++){
   const index=(Number(b.next_stream)+i)%streams.length,stream=streams[index]!;
   if(c.paused_streams.includes(stream))continue;
   const [t]=await tx`select * from app.collection_tasks where batch_id=${b.id} and stream=${stream} and status='pending' and priority<${BACKGROUND_PRIORITY} and not exists(select 1 from app.collection_retries r where r.task_id=app.collection_tasks.id and r.status in ('pending','stopped')) order by priority,id limit 1 for update`;
   if(t){await tx`update app.collection_tasks set status='running',started_at=clock_timestamp() where id=${t.id}`;await tx`update app.collection_batches set next_stream=${(index+1)%streams.length} where id=${b.id}`;return {t:t as unknown as Task,end:String(b.seed_end_day??b.end_day)};}
  }
  // Background work (historical backfill) only after every stream had no ordinary work,
  // and only in the lowest lanes the operator enabled. It shares the same request gate.
  if(Number(lane)<Number(c.background_lanes??0)){
   const candidates=[];
   for(const stream of streams){
    if(c.paused_streams.includes(stream))continue;
    const [t]=await tx`select id,priority from app.collection_tasks where batch_id=${b.id} and stream=${stream} and status='pending' and priority>=${BACKGROUND_PRIORITY} and not exists(select 1 from app.collection_retries r where r.task_id=app.collection_tasks.id and r.status in ('pending','stopped')) order by priority,id limit 1`;
    if(t)candidates.push(t);
   }
   const next=candidates.sort((a,b)=>Number(a.priority)-Number(b.priority)||Number(a.id)-Number(b.id))[0];
   const [t]=next?await tx`select * from app.collection_tasks where id=${next.id} and status='pending' for update`:[];
   if(t){await tx`update app.collection_tasks set status='running',started_at=clock_timestamp() where id=${t.id}`;return {t:t as unknown as Task,end:String(b.seed_end_day??b.end_day)};}
  }
  // Nothing to claim: close the batch only once nothing is pending or running. Existence checks on the queue index, not a
  // count of the whole batch: idle lanes run this every second under the batch lock, and the count took seconds with a
  // million tasks, stalling every lane behind it (11 November 2026).
  const [left]=await tx`select exists(select 1 from app.collection_tasks where batch_id=${b.id} and status in ('pending','running')) pending,
   exists(select 1 from app.collection_tasks where batch_id=${b.id} and status in ('failed','deferred')) gaps`;
  if(!left?.pending)await tx`update app.collection_batches set status=${left?.gaps?'incomplete':'collected'} where id=${b.id}`;
  return null;
 });
 if(!claimed)return false;
 const {t,end}=claimed;
 console.log(JSON.stringify({event:'recovery-task',task:t.id,stream:t.stream,kind:t.kind,parameters:t.params}));
 let response:unknown,rejected=false;
 try{
  response=await fetcher(t);
  const prior=await q`select result from app.collection_tasks where batch_id=${t.batch_id} and partition=${t.partition} and status='complete' order by (params->>'page')::int`;
  const plan=(()=>{try{return planResponse(t,response,prior.map(r=>r.result as PageResult),end);}catch(error){rejected=true;throw error;}})();
  await q.begin(async tx=>{
   const [scope]=t.kind==='catalogue'?await tx`select end_day,da_strategy from app.collection_batches where id=${t.batch_id} for share`:[];
   const [current]=await tx`select status from app.collection_tasks where id=${t.id!} for update`;
   if(current?.status!=='running')throw Error('Task ownership changed before archive commit');
   const inventory=t.params.inventoryOnly?await compareNoticeInventory(tx as unknown as DbSql,t,(response as {items:NoticeListItem[]}).items):undefined;
   const archive=await archiveDocumentsSql(tx as unknown as DbSql,plan.docs);
   if(t.kind==='catalogue'&&!t.params.daFallback&&scope?.da_strategy===DA_STRATEGY)plan.children=plan.children.filter(c=>c.kind!=='da');
   if(t.kind==='catalogue'&&!t.params.daFallback){
    const ids=plan.children.filter(c=>c.kind==='da').map(c=>c.params.authorityId!);
    const known=await tx`select distinct (params->>'authorityId')::bigint id from app.collection_tasks where batch_id=${t.batch_id} and kind='da' and (params->>'authorityId')::bigint=any(${ids}::bigint[])`;
    const seen=new Set(known.map(r=>Number(r.id)));
    plan.children=plan.children.map(child=>child.kind==='da'&&!seen.has(child.params.authorityId!)?task(t.batch_id,'da','da',{...child.params,from:'2026-07-01',to:String(scope!.end_day)},child.priority):child);
   }
   // The last page of a day verification must match the archived package exactly.
   const verified=t.kind==='ted-list'?await verifyTedDay(tx as unknown as DbSql,t,plan):null;
   if(verified)(plan.result as Record<string,unknown>).verified=verified;
   if(t.kind==='da'&&t.params.daStrategy===DA_STRATEGY&&plan.status==='complete'&&!t.params.authorityId){
    // Compare against the independently normalized day. Missing IDs get their own
    // metered detail tasks; never delete a record because a list no longer shows it.
    const p=t.params,ids=(plan.result as PageResult).ids;
    const missing=await tx`select sicap_da_id::text id from core.direct_acquisitions
     where finalization_date>=(${p.from!}::date::timestamp at time zone 'Europe/Bucharest')
     and finalization_date<((${p.from!}::date+1)::timestamp at time zone 'Europe/Bucharest')
     and (${p.cpvPrefix??null}::text is null or cpv_code like ${`${p.cpvPrefix??''}%`} or (${p.cpvPrefix==='00000000'} and cpv_code is null))
     and not(sicap_da_id=any(${ids}::bigint[]))`;
    plan.children.push(...missing.map(r=>task(t.batch_id,'da','da-detail',{...p,noticeId:Number(r.id),page:0},3)));
   }
   await insertTasks(tx as unknown as DbSql,plan.children);
   const result=JSON.stringify({...plan.result,...(inventory?{inventory}:{}),archived:archive.inserted,duplicates:archive.skipped}).replace(/\\u0000/g,'');
   await tx`update app.collection_tasks set status=${plan.status},result=${result}::jsonb,finished_at=clock_timestamp() where id=${t.id!}`;
   await tx`update app.collection_retries set status='resolved',retry_at=null,updated_at=clock_timestamp() where task_id=${t.id!} and status='pending'`;
  });
  console.log(JSON.stringify({event:'recovery-archived',task:t.id,status:plan.status,documents:plan.docs.length,children:plan.children.length}));
 }catch(error){
  if(error instanceof CollectionProxyFailureError){await q`update app.collection_tasks set status='failed',error=${error.message},finished_at=clock_timestamp() where id=${t.id!}`;return true;}
  if(error instanceof CollectionSuspendedError){await q`update app.collection_tasks set status='pending',started_at=null where id=${t.id!}`;return false;}
  // Only gate-confirmed timeouts are requeued above. Other failures may have partly succeeded. Keep
  // the exact task identity and stop admission until an operator inspects it.
  // A package/search difference is a visible gap for that issue only; the next issues continue.
  const tedGap=error instanceof TedVerificationError;
  // A redirect to SEAP's error page is its internal failure, like the 400 "Eroare de sistem" (the gate has already
  // retried both twice): an award's gap for a detail, never a global stop (15 November 2026).
  const unavailable=error instanceof ScrapeError&&([400,404,410].includes(error.status??0)||seapInternalErrorLocation(error.location));
  // A contracts audit only verifies archived records: a rejected page or a missing notice is that task's gap.
  // 403/429/challenge already stopped the gate; transport, SQL and ownership errors still stop everything.
  const auditGap=t.kind==='contracts'&&!!t.params.audit&&(rejected||unavailable);
  // A historical direct-award detail is one award's lines: a rejected or missing one is that award's gap.
  const daDetailGap=t.kind==='da-detail'&&t.params.backfill===true&&t.priority>=BACKGROUND_PRIORITY&&(rejected||unavailable);
  // The award-notice list's item shape is not known yet: a rejected answer or a refused day is that day's gap.
  const daAwardGap=t.kind==='da-award'&&(rejected||unavailable);
  // A day whose total kept moving after TOTAL_RESTART_LIMIT fresh listings is that day's gap; a later scan lists it again.
  const totalGap=error instanceof PageTotalChangedError&&Number(t.params.totalRestart??0)>=TOTAL_RESTART_LIMIT;
  const isolatedDetailFailure=tedGap||auditGap||daDetailGap||daAwardGap||totalGap||t.kind==='detail'&&(error instanceof NoticeDetailValidationError||unavailable);
  if(t.kind==='ted-package'&&response&&typeof response==='object'){const {candidates,...rest}=response as TedPackageFetch;response={...rest,candidates:candidates?.map(c=>c.name)};}
  const message=daAwardGap&&error instanceof ScrapeError?`SEAP: lista anunțurilor de atribuire AD nu este disponibilă (HTTP ${error.status}); celelalte liste continuă.`:auditGap&&error instanceof ScrapeError?`SEAP: contractele anunțului nu sunt disponibile (HTTP ${error.status}); verificarea continuă.`:isolatedDetailFailure&&error instanceof ScrapeError?`Detaliu SEAP indisponibil (HTTP ${error.status}); celelalte anunțuri continuă.`:error instanceof Error?error.message:'Eroare de colectare';
  const safe=/^(Structur|Detaliu|Identitatea|O singură|Fereastra|Dimensiunea|Totalul|Lipsește|Lista|SEAP|TED|Numărul|Data|Filtrul|Tip de|Anunț)/.test(message)?message:'Cererea sau arhivarea nu a fost confirmată. Verifică jurnalul înainte de reluare.';
  await q`update app.collection_requests set diagnostics=coalesce(diagnostics,'{}'::jsonb)||${JSON.stringify(sanitizeDiagnostics({taskFailure:{taskId:t.id,exception:diagnosticError(error),...(response===undefined?{}:{response})}}))}::jsonb where id=(select id from app.collection_requests where diagnostics->'context'->>'taskId'=${String(t.id)} order by id desc limit 1)`;
  if(error instanceof NoticePageOverlapError&&await scheduleNoticeOverlapRecovery(q,t,error.total)){console.log(JSON.stringify({event:'notice-pagination-recovery',task:t.id,total:error.total}));return true;}
  if(error instanceof PageTotalChangedError&&await scheduleTotalRestart(q,t)){console.log(JSON.stringify({event:'list-total-restart',task:t.id,attempt:Number(t.params.totalRestart??0)+1}));return true;}
  await q.begin(async tx=>{await tx`update app.collection_retries set status='stopped',retry_at=null,updated_at=clock_timestamp() where task_id=${t.id!} and status='pending'`;await tx`update app.collection_tasks set status='failed',error=${safe.slice(0,500)},finished_at=clock_timestamp() where id=${t.id!}`;if(isolatedDetailFailure)return;
   // A TED problem stops only the TED stream (audited, alerted); SEAP keeps collecting.
   if(t.stream==='ted')await pauseCollectionStreamInTransaction(tx as unknown as DbSql,'ted',`Sarcina ${t.id}: ${safe}`);
   else await tx`update app.collection_control set blocked_reason=coalesce(blocked_reason,${`Sarcina ${t.id}: ${safe}`}) where id=1`;});
  console.error(JSON.stringify({event:auditGap?'contracts-audit-gap':isolatedDetailFailure?'recovery-detail-gap':'recovery-stopped',task:t.id,error:safe}));
 }
 return true;
}
