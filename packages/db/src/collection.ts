import {PROXY_RESTRICTED,proxyAdmission,recordProxyFailure,restrictProxy} from './collection-proxies.js';
import type {SeapProxy} from './proxy-config.js';
import { CollectionTransportError, diagnosticError, sanitizeDiagnostics, seapInternalErrorRedirect, seapSystemError, type CollectionDiagnostics } from './collection-diagnostics.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { DbSql } from './client.js';
import { collectionTaskId, scheduleCollectionTimeout, scheduleTedRateLimitRetry } from './collection-retry.js';
import { loadSeapProxies } from './proxy-config.js';
import { SEAP_PACE_BURST_SECONDS } from './collection-limits.js';
import { safeCollectionEndpoint, safeCollectionParameters, retryAfterSeconds, type CollectionStream } from './collection-policy.js';
export const COLLECTION_LOCK=[729114,4] as const;
const context=new AsyncLocalStorage<{stream:CollectionStream;context?:unknown}>();
export const withCollectionStream=<T>(stream:CollectionStream,work:()=>Promise<T>,metadata?:unknown)=>context.run({stream,context:metadata},work);
export const currentCollectionStream=()=>context.getStore()?.stream;
export const currentCollectionContext=()=>context.getStore()?.context;
export class CollectionLocalError extends Error {}
export class CollectionProxyFailureError extends Error {constructor(message:string){super(message);this.name='CollectionProxyFailureError';}}
export class CollectionSuspendedError extends Error {constructor(message='Colectarea SEAP este oprită din administrare.'){super(message);this.name='CollectionSuspendedError';}}
export async function collectionHeartbeat(q:DbSql,id:string,kind:string,state:string){
 await q`insert into app.collection_workers(id,kind,state) values(${id},${kind},${state}) on conflict(id) do update set heartbeat_at=clock_timestamp(),state=excluded.state`;
}
/** Document sessions are a separate subsystem: their transport failures stop only their own stream.
 * Recorded in the audit with the reason; resumed from the stream control in administration. */
export const UNCLASSIFIED_PROXY_LIMIT=3,UNCLASSIFIED_PROXY_WINDOW_MINUTES=10,PROVEN_PROXY_DAYS=7;
/** Caller owns the transaction (also used by the task runner for TED task failures). */
export async function pauseCollectionStreamInTransaction(q:DbSql,stream:CollectionStream,reason:string){
 const [c]=await q`select paused_streams from app.collection_control where id=1 for update`;
 const before=(c?.paused_streams as string[]|undefined)??[];
 if(!before.includes(stream)){
  const after=[...before,stream];
  await q`update app.collection_control set paused_streams=${JSON.stringify(after)}::jsonb,revision=revision+1,updated_at=clock_timestamp() where id=1`;
  await q`insert into app.collection_audit(actor_id,actor_name,action,before,after) values('system:stream-circuit','Sistem','stream-auto-paused',${JSON.stringify({pausedStreams:before})}::jsonb,${JSON.stringify({pausedStreams:after,stream,reason})}::jsonb)`;
 }
}
export async function pauseCollectionStream(q:DbSql,stream:CollectionStream,reason:string){
 await q`begin`;
 try{await pauseCollectionStreamInTransaction(q,stream,reason);await q`commit`;}
 catch(error){await q`rollback`.catch(()=>{});throw error;}
}
/** 404/410 is handled by the task (an OJ S issue not published yet), not a source stop.
 * A challenge (WAF header, 202 or a 2xx without the expected content) is never a success. */
export function tedFailureReason(status:number,retryAfter:string|null,challenge=false):string|null{
 if(challenge)return `TED a răspuns HTTP ${status} fără conținutul așteptat (verificare anti-robot WAF sau fișier nevalid). Fluxul TED este pe pauză; SEAP continuă.`;
 if(status===404||status===410)return null;
 const after=retryAfterSeconds(retryAfter);
 if(status===429)return `TED a răspuns cu 429${after===null?'':`; Retry-After ${after} secunde`}. Fluxul TED este pe pauză; SEAP continuă. Reia fluxul după termen.`;
 if(status===403)return 'TED a refuzat accesul (403). Fluxul TED este pe pauză; SEAP continuă.';
 return `TED a răspuns HTTP ${status}. Fluxul TED este pe pauză; SEAP continuă.`;
}
export const collectionWorkerId=(kind:string)=>`${kind}:${process.pid}:${randomUUID().slice(0,8)}`;
export interface CollectionRequestInfo {stream:CollectionStream;worker:string;method:string;url:string;parameters?:unknown;fileDownload?:boolean;context?:unknown;proxyId?:string;documentJobId?:string}
export interface CollectionResult<T>{value:T;status:number;bytes?:number;records?:number;retryAfter?:string|null;challenge?:boolean;diagnostics?:CollectionDiagnostics}

/** The SEAP streams that may take the gate's fast admission. Documents (sessions, batches, reservations, files), TED and
 * any pinned request keep the full gate below. */
const FAST_STREAMS=new Set<CollectionStream>(['da','tenders','awards','catalogue']);
type FastAdmission={kind:'admitted';id:number;proxy:SeapProxy}|{kind:'wait';delay:number}|{kind:'full'};
/** The day's quiet window, as collectionQuietWindow (collection-quiet-window.ts) computes it, for `t`. */
const QUIET=(t:string)=>`(${t}>=((${t} at time zone 'Europe/Bucharest')::date+time '02:59') at time zone 'Europe/Bucharest' and ${t}<((${t} at time zone 'Europe/Bucharest')::date+time '03:30') at time zone 'Europe/Bucharest')`;

/**
 * The gate's fast admission (owner, 14 November 2026: with 1,000 proxies and 50 lanes the full gate admitted ~32
 * requests a second, every lane queueing on the collection_control row for the whole admission). Same rules, other
 * order: everything is read without the control row; a lane claims a free proxy with FOR UPDATE SKIP LOCKED (two lanes
 * never take the same IP), writes its request and takes its locks, and only the last statement locks the control row:
 * a conditional UPDATE, run under that lock, that takes the global slot when the collection is still running, outside
 * the quiet window, the pace allows it and the requests in flight stay within the ceiling (the running requests with
 * their lock held, committed or this lane's own: another lane's request counts once that lane is admitted).
 * Anything unusual (a pause, a block, maintenance, a daily limit, a paused stream, the quiet window, a pending
 * retry, a request without owner, the pool off) answers 'full': the full gate decides, as before.
 */
async function fastAdmission(q:DbSql,info:CollectionRequestInfo,endpoint:string,parameters:unknown,taskId:number|null):Promise<FastAdmission>{
 const stream=JSON.stringify([info.stream]);
 await q`begin`;
 let transaction=true,requestId:number|null=null,proxyKey:number|null=null;
 const undo=async()=>{
  if(transaction){transaction=false;await q`rollback`.catch(()=>{});}
  // Session locks outlive the rollback.
  if(requestId!==null){await q`select pg_advisory_unlock(729119,${requestId}::int)`.catch(()=>{});requestId=null;}
  if(proxyKey!==null){await q`select pg_advisory_unlock(729120,${proxyKey}::int)`.catch(()=>{});proxyKey=null;}
 };
 try{
  // The state, read without locking the control row; reservations left by finished jobs are released as before.
  const [state]=await q`with released as (update app.collection_proxies p set reserved_job=null where reserved_job is not null
     and not exists(select 1 from app.document_jobs j where j.id::text=p.reserved_job and j.status='running') returning 1)
   select c.paused,c.maintenance,c.blocked_reason,c.daily_limit,c.paused_streams @> ${stream}::jsonb stream_paused,
    ${q.unsafe(QUIET('clock_timestamp()'))} quiet,greatest(0,extract(epoch from(c.next_allowed_at-clock_timestamp()))*1000-${SEAP_PACE_BURST_SECONDS*1000}) wait_ms,
    p.enabled pool,p.max_in_flight,p.requests_per_minute,p.min_seconds,p.max_seconds
   from app.collection_control c cross join app.collection_proxy_control p where c.id=1 and p.id=1`;
  if(!state||state.paused||state.maintenance||state.blocked_reason||state.daily_limit!==null||state.stream_paused||state.quiet||!state.pool){await undo();return {kind:'full'};}
  const [retry]=await q`select x.task_id from app.collection_retries x join app.collection_requests r on r.id=x.last_request_id where x.status='pending' and ((r.proxy_id is null and r.stream<>'ted') or x.task_id=${taskId}) limit 1`;
  if(retry){await undo();return {kind:'full'};}
  const [held]=await q`with held as materialized (select objid from pg_locks where database=(select oid from pg_database where datname=current_database()) and locktype='advisory' and classid=729119::oid and objsubid=2 and granted)
   select (select r.id from app.collection_requests r where outcome='running' and not exists(select 1 from held h where h.objid=r.id::oid) limit 1) id,
    (select count(*)::int from app.collection_requests r where r.outcome='running' and exists(select 1 from held h where h.objid=r.id::oid)) n`;
  if(held?.id!=null){await undo();return {kind:'full'};}
  // The full gate's order: a request without owner stops everything before any pacing wait.
  if(Number(held?.n??0)>=Number(state.max_in_flight)||Number(state.wait_ms)>0){await undo();return {kind:'wait',delay:Math.max(Number(held?.n??0)>=Number(state.max_in_flight)?1000:0,Number(state.wait_ms))};}
  const pool=await loadSeapProxies();
  if(!pool.length){await undo();return {kind:'full'};}
  const [row]=await q`select p.id,p.server from app.collection_proxies p where p.configured and p.enabled
    and (p.next_allowed_at is null or p.next_allowed_at<=clock_timestamp()) and p.reserved_job is null
    and not exists(select 1 from pg_locks l where l.database=(select oid from pg_database where datname=current_database()) and l.locktype='advisory' and l.classid=729120::oid and l.objid=substring(p.id from 7)::int::oid and l.objsubid=2 and l.granted)
   order by p.next_allowed_at nulls first,p.id limit 1 for update of p skip locked`;
  if(!row){
   const [next]=await q`select count(*) filter(where next_allowed_at is null or next_allowed_at<=clock_timestamp())::int ready,
     greatest(0,extract(epoch from(min(next_allowed_at)-clock_timestamp()))*1000) ms from app.collection_proxies where configured and enabled and reserved_job is null`;
   // Ready IPs another lane is claiming at this instant (or holding for a request): try again shortly.
   await undo();return {kind:'wait',delay:Number(next?.ready??0)>0?25:Math.max(50,Number(next?.ms??1000))};
  }
  const proxy=pool.find(p=>p.id===row.id&&p.server===row.server);
  if(!proxy){await undo();return {kind:'full'};}
  const key=Number(proxy.id.slice(6));
  const jitter=Math.floor(Number(state.min_seconds)+Math.random()*(Number(state.max_seconds)-Number(state.min_seconds)+1));
  const [request]=await q`with r as (insert into app.collection_requests(stream,worker,method,endpoint,parameters,proxy_id,started_at) values(${info.stream},${info.worker},${info.method},${endpoint},${JSON.stringify(parameters)}::jsonb,${proxy.id},clock_timestamp()) returning id)
   select id,pg_advisory_lock(729119,id::int) request_lock,pg_try_advisory_lock(729120,${key}::int) proxy_lock from r`;
  requestId=Number(request!.id);
  if(request!.proxy_lock!==true){await undo();return {kind:'wait',delay:20};}
  proxyKey=key;
  await q`update app.collection_proxies set next_allowed_at=clock_timestamp()+${jitter}*interval '1 second' where id=${proxy.id}`;
  // The control row last, and only for the slot: lock it, then (a statement with a snapshot taken under the lock, so
  // every lane admitted before is committed and seen) take the global slot when the collection still runs, outside
  // the quiet window, the pace allows it and the requests in flight, this one included, fit.
  await q`select 1 from app.collection_control where id=1 for update`;
  const [slot]=await q`with held as materialized (select objid from pg_locks where database=(select oid from pg_database where datname=current_database()) and locktype='advisory' and classid=729119::oid and objsubid=2 and granted)
   update app.collection_control c set next_allowed_at=greatest(coalesce(c.next_allowed_at,clock_timestamp()),clock_timestamp())+${60/Number(state.requests_per_minute)}*interval '1 second'
   where c.id=1 and not c.paused and not c.maintenance and c.blocked_reason is null and c.daily_limit is null and not (c.paused_streams @> ${stream}::jsonb)
    and (c.next_allowed_at is null or c.next_allowed_at<=clock_timestamp()+${SEAP_PACE_BURST_SECONDS}*interval '1 second') and not ${q.unsafe(QUIET('clock_timestamp()'))}
    and (select count(*) from app.collection_requests r where r.outcome='running' and exists(select 1 from held h where h.objid=r.id::oid))<=${Number(state.max_in_flight)}
   returning 1 admitted`;
  if(!slot){
   const [next]=await q`select greatest(0,extract(epoch from(next_allowed_at-clock_timestamp()))*1000-${SEAP_PACE_BURST_SECONDS*1000}) ms from app.collection_control where id=1`;
   await undo();return {kind:'wait',delay:Math.max(5,Number(next?.ms??25))};
  }
  await q`commit`;transaction=false;
  const admitted={kind:'admitted' as const,id:requestId,proxy};
  requestId=null;proxyKey=null;
  return admitted;
 }catch(error){await undo();throw error;}
}
/** Caller supplies a RESERVED physical DB session. Shared drain lock and exclusive request/IP locks span the full response body.
 * No lease expiry can admit a second live request. A broken session aborts transport;
 * an unfinished ledger entry stops future traffic until manually acknowledged. */
export async function runCollectionRequest<T>(q:DbSql,info:CollectionRequestInfo,work:(signal:AbortSignal,proxy:SeapProxy|null)=>Promise<CollectionResult<T>>,parentSignal?:AbortSignal):Promise<T>{
 const endpoint=safeCollectionEndpoint(info.url),parameters=safeCollectionParameters(info.parameters),taskId=collectionTaskId(info.context);
 let locked=false,requestLocked=false,proxyLocked=false,id:number|undefined,finished=false,selectedProxy:SeapProxy|null=null;
 let abortReason:string|null=null,transportDiagnostics:CollectionDiagnostics|undefined;
 const diagnostics=(error?:unknown)=>JSON.stringify(sanitizeDiagnostics({version:1,timeoutMs:info.fileDownload?600000:45000,abortReason,context:info.context,...transportDiagnostics,...(error instanceof CollectionTransportError?error.diagnostics:{}),...(error!==undefined?{exception:diagnosticError(error)}:{})}));
 const controller=new AbortController();const abort=()=>{abortReason="parent_cancelled";controller.abort();};parentSignal?.addEventListener('abort',abort,{once:true});
 let heartbeat:ReturnType<typeof setInterval>|undefined,deadline:ReturnType<typeof setTimeout>|undefined;
 try{
  for(;;){
   parentSignal?.throwIfAborted();
   await collectionHeartbeat(q,info.worker,info.stream==='documents'?'documents':'ingestion','waiting');
   const [lock]=await q`select pg_try_advisory_lock_shared(${COLLECTION_LOCK[0]},${COLLECTION_LOCK[1]}) acquired,pg_backend_pid() pid`;
   if(!lock?.acquired){await sleep(2000,undefined,{signal:parentSignal});continue;}locked=true;
   let delay=0;
   const fast=FAST_STREAMS.has(info.stream)&&!info.documentJobId&&!info.fileDownload&&!info.proxyId?await fastAdmission(q,info,endpoint,parameters,taskId):{kind:'full' as const};
   if(fast.kind==='admitted'){id=fast.id;selectedProxy=fast.proxy;requestLocked=true;proxyLocked=true;}
   else if(fast.kind==='wait')delay=fast.delay;
   else{
   await q`begin`;
   let transaction=true;
   try{
    // Stable result shape across additive migrations while an old worker drains.
    const [c]=await q`select paused,maintenance,collection_during_maintenance,paused_streams,blocked_reason,daily_limit,min_seconds,max_seconds,
      extract(epoch from clock_timestamp())*1000 now_ms,extract(epoch from next_allowed_at)*1000 next_ms,extract(epoch from last_file_at)*1000 file_ms,
      -- the daily quiet window, as collectionQuietWindow (collection-quiet-window.ts) computes it, in the same statement
      (select t>=((t at time zone 'Europe/Bucharest')::date+time '02:59') at time zone 'Europe/Bucharest'
        and t<((t at time zone 'Europe/Bucharest')::date+time '03:30') at time zone 'Europe/Bucharest' from (select clock_timestamp() t) i) quiet
      from app.collection_control where id=1 for update`;
    if(!c)throw new CollectionSuspendedError('Configurația colectării lipsește. Aplică migrațiile.');
    if(c.paused||(c.maintenance&&(!c.collection_during_maintenance||info.stream==='documents'))||(c.paused_streams as string[]).includes(info.stream))throw new CollectionSuspendedError();
    if(c.maintenance&&(await q`select id from app.processing_runs where status='running' limit 1`).length)throw new CollectionSuspendedError();
    if(c.blocked_reason)throw new CollectionSuspendedError(String(c.blocked_reason));
    const [retry]=await q`select x.task_id,x.retry_at>clock_timestamp() waiting,r.endpoint,r.method,r.parameters from app.collection_retries x join app.collection_requests r on r.id=x.last_request_id where x.status='pending' and ((r.proxy_id is null and r.stream<>'ted') or x.task_id=${taskId}) order by (r.proxy_id is null) desc,x.retry_at,x.task_id limit 1`;
    if(retry){
     if(Number(retry.task_id)!==taskId||retry.waiting)throw new CollectionSuspendedError('SEAP așteaptă reîncercarea programată după timeout.');
     const [same]=await q`select ${JSON.stringify(parameters)}::jsonb=${JSON.stringify(retry.parameters)}::jsonb matched`;
     if(retry.endpoint!==endpoint||retry.method!==info.method||!same?.matched)throw Error('Retry request identity differs from the timed-out query');
    }
    // The held request locks are read once (pg_lock_status per running row was the old plan) and give both the
    // orphan check and the requests in flight. Under the control row nothing is admitted meanwhile, so the count can
    // only fall before the admission below: it is never too low.
    let inFlight=0;
    for(;;){
     const [held]=await q`with held as materialized (select objid from pg_locks where database=(select oid from pg_database where datname=current_database()) and locktype='advisory' and classid=729119::oid and objsubid=2 and granted)
      select (select r.id from app.collection_requests r where outcome='running' and not exists(select 1 from held h where h.objid=r.id::oid) limit 1) id,(select count(*)::int from held) n`;
     inFlight=Number(held?.n??0);
     const orphan=held?.id==null?null:{id:held.id};
     if(!orphan)break;
     // pg_locks is live, but the ledger scan uses a statement snapshot. A peer can
     // finish and unlock during that scan. Lock/re-read the candidate before
     // declaring it orphaned; a locked running row cannot finish and then unlock.
     const [candidate]=await q`select outcome from app.collection_requests where id=${orphan.id} for update`;
     const [owner]=await q`select exists(select 1 from pg_locks where database=(select oid from pg_database where datname=current_database()) and locktype='advisory' and classid=729119::oid and objid=${orphan.id}::oid and objsubid=2 and granted) present`;
     if(candidate?.outcome==='running'&&!owner?.present){await q`update app.collection_control set blocked_reason='O cerere a rămas fără rezultat după întreruperea unui worker. Verifică înainte de reluare.',blocked_until=clock_timestamp()+interval '120 seconds' where id=1`;await q`commit`;transaction=false;throw new CollectionSuspendedError('O cerere anterioară a fost întreruptă. Verifică jurnalul.');}
    }
    if(c.daily_limit!==null){const [n]=await q`select count(*)::int n from app.collection_requests where started_at >= ((clock_timestamp() at time zone 'Europe/Bucharest')::date::timestamp at time zone 'Europe/Bucharest')`;if(Number(n?.n)>=Number(c.daily_limit))throw new CollectionSuspendedError('Limita zilnică SEAP a fost atinsă.');}
    const admission=await proxyAdmission(q,info.proxyId,info.documentJobId,false,info.stream);
    selectedProxy=admission?.proxy??null;
    // Batch policy is read from the DB, not a caller-controlled rate-limit bypass.
    const [documentBatch]=info.documentJobId?await q`select b.id,b.status,b.max_requests,b.requests_started,j.status job_status from app.document_jobs j join app.document_batches b on b.id=j.batch_id where j.id=${info.documentJobId}`:[];
    if(documentBatch&&(documentBatch.status!=='running'||documentBatch.job_status!=='running'||Number(documentBatch.requests_started)>=Number(documentBatch.max_requests)))throw new CollectionSuspendedError('SEAP: limita lotului de documente a fost atinsă sau lotul este oprit.');
    const [automatic]=info.documentJobId?await q`select j.automatic,j.status,c.enabled,c.paused from app.document_jobs j cross join app.document_collection_control c where j.id=${info.documentJobId} and c.id=1`:[];
    if(automatic?.automatic&&(automatic.status!=='running'||!automatic.enabled||automatic.paused))throw new CollectionSuspendedError('Colectarea automată a documentelor este oprită.');
    if((documentBatch||automatic?.automatic)&&!admission)throw new CollectionSuspendedError('Lotul de documente necesită poolul proxy activ.');
    const concurrency=admission?Number(admission.settings.max_in_flight):1;
    // Files people request: a minute apart only in direct mode; through the proxy pool they keep its pace (owner, 3 Nov 2026).
    delay=Math.max(inFlight>=concurrency?1000:0,admission?.delay??0,Number(c.next_ms??0)-Number(c.now_ms)-(admission?SEAP_PACE_BURST_SECONDS*1000:0),info.fileDownload&&!documentBatch&&!automatic?.automatic&&!admission?Number(c.file_ms??0)+60000-Number(c.now_ms):0);
    if(delay<=0){
     // Recheck after taking the control-row lock and on every rate-limit retry.
     // Suspension precedes the ledger: no HTTP attempt, error or manual-pause mutation.
     if(c.quiet)throw new CollectionSuspendedError('Pauză SEAP programată: 02:59–03:30, ora României. Reluare automată după încheierea pauzei.');
     if(documentBatch)await q`update app.document_batches set requests_started=requests_started+1 where id=${documentBatch.id}`;
     const policy=admission?.settings??c;
     const jitter=Math.floor(Number(policy.min_seconds)+Math.random()*(Number(policy.max_seconds)-Number(policy.min_seconds)+1));
     const globalDelay=admission?60/Number(policy.requests_per_minute):jitter;
     // A unique session lock proves ownership; elapsed time alone never frees a live request. The row, its lock and
     // the proxy's lock come in one statement (the proxy's is null without one).
     const proxyKey=selectedProxy?Number(selectedProxy.id.slice(6)):null;
     const [request]=await q`with r as (insert into app.collection_requests(stream,worker,method,endpoint,parameters,proxy_id,started_at) values(${info.stream},${info.worker},${info.method},${endpoint},${JSON.stringify(parameters)}::jsonb,${selectedProxy?.id??null},clock_timestamp()) returning id)
      select id,pg_advisory_lock(729119,id::int) request_lock,case when ${proxyKey}::int is not null then pg_advisory_lock(729120,${proxyKey}::int) end proxy_lock from r`;
     id=Number(request!.id);requestLocked=true;if(selectedProxy)proxyLocked=true;
     await q`with control as (update app.collection_control set next_allowed_at=(case when ${!!admission} then greatest(coalesce(next_allowed_at,clock_timestamp()),clock_timestamp()) else clock_timestamp() end)+${globalDelay}*interval '1 second',last_file_at=case when ${!!info.fileDownload} then clock_timestamp() else last_file_at end where id=1 returning 1)
      update app.collection_proxies set next_allowed_at=clock_timestamp()+${jitter}*interval '1 second' where id=${selectedProxy?.id??null}::text`;
    }
    await q`commit`;transaction=false;
   }catch(e){if(transaction)await q`rollback`.catch(()=>{});throw e;}
   }
   if(id!==undefined){
    const pid=lock.pid;
    // Protect against postgres.js reconnecting onto a session without our lock.
    let checking=false,ticks=0;
    heartbeat=setInterval(()=>{if(checking)return;checking=true;void q`select pg_backend_pid() pid,exists(select 1 from pg_locks where pid=pg_backend_pid() and locktype='advisory' and classid=729119::oid and objid=${id!}::oid and objsubid=2 and granted) owns`.then(async r=>{if(r[0]?.pid!==pid||!r[0]?.owns){abortReason="lock_session_changed";controller.abort();}else if(++ticks%5===0)await collectionHeartbeat(q,info.worker,info.stream==='documents'?'documents':'ingestion','request');}).catch(()=>{abortReason="lock_connection_lost";controller.abort();}).finally(()=>checking=false);},1000);
    break;
   }
   await q`select pg_advisory_unlock_shared(${COLLECTION_LOCK[0]},${COLLECTION_LOCK[1]})`;locked=false;
   await sleep(Math.min(2000,Math.ceil(delay)),undefined,{signal:parentSignal});
  }
  controller.signal.throwIfAborted();deadline=setTimeout(()=>{abortReason="request_timeout";controller.abort();},info.fileDownload?600000:45000);
  await collectionHeartbeat(q,info.worker,info.stream==='documents'?'documents':'ingestion','request');
  const result=await work(controller.signal,selectedProxy);transportDiagnostics=result.diagnostics;controller.signal.throwIfAborted();
  const failure=result.status<200||result.status>=300||!!result.challenge;
  // TED is another source behind the same gate: its refusals and outages pause
  // only the 'ted' stream (audited, operator alert), never SEAP or the proxy circuit.
  const ted=info.stream==='ted';
  const tedReason=ted&&failure?tedFailureReason(result.status,result.retryAfter??null,!!result.challenge):null;
  // A 403 through a proxy (owner, 11 November 2026): see restrictProxy.
  const ipRefused=!ted&&!!selectedProxy&&result.status===403&&!result.challenge;
  const reason=ted||ipRefused?null:result.challenge?'SEAP solicită o verificare suplimentară.':result.status===429?'SEAP a răspuns cu 429. Verifică limita înainte de reluare.':result.status===403?'SEAP a refuzat accesul (403).':null;
  if(reason){const after=retryAfterSeconds(result.retryAfter??null);await q`update app.collection_control set blocked_reason=${reason},blocked_until=case when ${after}::int is null then null else clock_timestamp()+${after}::int*interval '1 second' end where id=1`;}
  await q`update app.collection_requests set status=${result.status},outcome=${failure?'failed':'success'},bytes=${result.bytes??null},records=${result.records??null},error=${reason??tedReason??(ipRefused?PROXY_RESTRICTED:failure?`HTTP ${result.status}`:null)},diagnostics=${failure?diagnostics():JSON.stringify(sanitizeDiagnostics({...transportDiagnostics,response:transportDiagnostics?.response?{...(transportDiagnostics.response as object),body:undefined}:undefined,context:info.context}))}::jsonb,finished_at=clock_timestamp() where id=${id!}`;
  if(selectedProxy)await q`update app.collection_proxies set consecutive_failures=case when ${failure} then consecutive_failures else 0 end,last_error=${failure?(reason??(ipRefused?PROXY_RESTRICTED:`HTTP ${result.status}`)):null} where id=${selectedProxy.id}`;
  finished=true;
  if(selectedProxy&&!ted&&!result.challenge&&[407,408,500,502,503,504].includes(result.status)){
   await recordProxyFailure(q,selectedProxy.id);
   if(await scheduleCollectionTimeout(q,id!,taskId,true))throw new CollectionSuspendedError('Cererea va fi reîncercată; celelalte proxy-uri continuă.');
   throw new CollectionProxyFailureError('Cerere prin proxy eșuată; celelalte proxy-uri continuă.');
  }
  // SEAP's own database failures answer 400 "Eroare de sistem", other internal failures a redirect to its
  // error page: the same 5/10-minute task retries, whatever the proxy. Once exhausted the task fails as
  // before (an isolated detail gap, no block).
  if(!ted&&(result.status===400&&seapSystemError(transportDiagnostics)||seapInternalErrorRedirect(result.status,transportDiagnostics))&&await scheduleCollectionTimeout(q,id!,taskId,'source'))throw new CollectionSuspendedError('Eroare de sistem SEAP; cererea va fi reîncercată.');
  // TED 5xx/408: the same 5/10-minute task retries as SEAP's proxy failures; the stream pauses only once they are exhausted.
  if(ted&&tedReason&&[408,500,502,503,504].includes(result.status)&&await scheduleCollectionTimeout(q,id!,taskId,true))throw new CollectionSuspendedError('TED indisponibil temporar; cererea va fi reîncercată.');
  // A TED 429 does not pause the stream (owner, 21 November 2026): the task goes again later.
  if(ted&&result.status===429&&!result.challenge){const wait=await scheduleTedRateLimitRetry(q,id!,taskId,retryAfterSeconds(result.retryAfter??null));if(wait!==null)throw new CollectionSuspendedError(`TED a răspuns cu 429; cererea va fi reîncercată după ${Math.round(wait/60)} minute.`);}
  // A pending retry stays pending, the task returns to the queue (CollectionSuspendedError).
  if(ipRefused)throw new CollectionSuspendedError(await restrictProxy(q,selectedProxy!.id,id!,endpoint)??'Proxy oprit (403); sarcina revine în coadă.');
  if(failure&&taskId!==null)await q`update app.collection_retries set status='stopped',retry_at=null,updated_at=clock_timestamp() where task_id=${taskId} and status='pending'`;
  if(reason)throw new CollectionSuspendedError(reason);
  if(tedReason){
   await pauseCollectionStream(q,'ted',tedReason);
   // Exhausted outage retries leave a task gap (a later overlap scan re-lists it); a refusal keeps the task queued.
   if([408,500,502,503,504].includes(result.status))throw new CollectionProxyFailureError(tedReason);
   throw new CollectionSuspendedError(tedReason);
  }
  return result.value;
 }catch(error){
  if(id!==undefined&&!finished){
   if(abortReason==='parent_cancelled'){
    await q`update app.collection_requests set outcome='failed',error='Cerere întreruptă la oprirea workerului; operațiunea poate fi reluată.',diagnostics=${diagnostics(error)}::jsonb,finished_at=clock_timestamp() where id=${id}`;
    throw new CollectionSuspendedError('Workerul a fost oprit; progresul se păstrează.');
   }
   if(error instanceof CollectionLocalError){await q`update app.collection_requests set outcome='failed',error=${error.message.slice(0,500)},diagnostics=${diagnostics(error)}::jsonb,finished_at=clock_timestamp() where id=${id}`;throw error;}
   // Our own deadline aborted the request: a timeout, retried as one. The client cannot tell an abort from an unknown
   // transport error, so the mark is dropped here; a few timeouts are ordinary, not a source outage.
   if(abortReason==='request_timeout'&&error instanceof CollectionTransportError)delete (error.diagnostics as Record<string,unknown>).unclassifiedTransport;
   if(selectedProxy)await q`update app.collection_proxies set last_error='Eroare de transport; verifică jurnalul.' where id=${selectedProxy.id}`;
   const response=(error instanceof CollectionTransportError?error.diagnostics.response:transportDiagnostics?.response) as {status?:number;receivedBytes?:number}|undefined;
   const scoped=selectedProxy&&(abortReason==='request_timeout'||(!abortReason&&error instanceof CollectionTransportError&&error.diagnostics.retryableProxyTransport===true))&&(!response?.status||(response.status>=200&&response.status<300)||[407,408,500,502,503,504].includes(response.status));
   const transportReason='Eroare de transport. Verifică jurnalul înainte de reluare.';
   const ownStream=info.stream==='documents'||info.stream==='ted';
   const stopTransport=()=>ownStream?pauseCollectionStream(q,info.stream,info.stream==='ted'?'Eroare de transport TED. Verifică jurnalul înainte de reluare.':transportReason):q`update app.collection_control set blocked_reason=coalesce(blocked_reason,${transportReason}),blocked_until=case when blocked_reason is null then clock_timestamp()+interval '120 seconds' else blocked_until end where id=1`;
   if(!scoped&&abortReason!=='request_timeout')await stopTransport();
   // Keep every attempt and its diagnostics before considering replay.
   await q`update app.collection_requests set outcome='failed',status=coalesce(status,${response?.status??null}),bytes=coalesce(bytes,${response?.receivedBytes??null}),error=${abortReason==='request_timeout'?`Timeout după ${info.fileDownload?600:45} de secunde.`:'Cerere întreruptă, răspuns nevalid sau eroare de transport. Fără reîncercare automată.'},diagnostics=${diagnostics(error)}::jsonb,finished_at=clock_timestamp() where id=${id}`;

   if(scoped){
    // A TED outage looks like failures on every proxy; it must not disable SEAP's pool.
    if(info.stream!=='ted')await recordProxyFailure(q,selectedProxy!.id);
    if(error instanceof CollectionTransportError&&error.diagnostics.unclassifiedTransport===true){
     // One proxy failing is the proxy; several distinct proxies failing alike points at the source.
     // Only proxies that worked recently count: a dead proxy (never answering, e.g. re-enabled after weeks
     // off) is disabled by its own circuit and says nothing about the source.
     const [spread]=await q`select count(distinct r.proxy_id)::int n from app.collection_requests r where r.stream=${info.stream} and r.outcome='failed' and r.proxy_id is not null
      and r.diagnostics->>'unclassifiedTransport'='true' and r.error not like 'Timeout %' and r.started_at>clock_timestamp()-${UNCLASSIFIED_PROXY_WINDOW_MINUTES}*interval '1 minute'
      and exists(select 1 from app.collection_requests s where s.proxy_id=r.proxy_id and s.outcome='success' and s.started_at>clock_timestamp()-${PROVEN_PROXY_DAYS}*interval '1 day')`;
     if(Number(spread?.n)>=UNCLASSIFIED_PROXY_LIMIT){
      const reason=`Erori de transport neclasificate pe ${spread!.n} proxy-uri diferite în ${UNCLASSIFIED_PROXY_WINDOW_MINUTES} minute. Verifică jurnalul înainte de reluare.`;
      if(ownStream)await pauseCollectionStream(q,info.stream,reason);
      else await q`update app.collection_control set blocked_reason=coalesce(blocked_reason,${reason}),blocked_until=case when blocked_reason is null then clock_timestamp()+interval '120 seconds' else blocked_until end where id=1`;
     }
    }
    if(await scheduleCollectionTimeout(q,id,taskId,true))throw new CollectionSuspendedError('Cererea va fi reîncercată; celelalte proxy-uri continuă.');
    if(info.stream==='ted')await pauseCollectionStream(q,'ted','TED nu a răspuns după trei încercări prin proxy-uri diferite. Verifică jurnalul înainte de reluare.');
    throw new CollectionProxyFailureError('Cerere prin proxy eșuată; celelalte proxy-uri continuă.');
   }
   if(abortReason==='request_timeout'&&await scheduleCollectionTimeout(q,id,taskId))throw new CollectionSuspendedError('Timeout SEAP. Reîncercarea a fost programată.');
   if(taskId!==null)await q`update app.collection_retries set status='stopped',retry_at=null,updated_at=clock_timestamp() where task_id=${taskId} and status='pending'`;
   await stopTransport();
  }
  throw error;
 }finally{
  if(deadline)clearTimeout(deadline);if(heartbeat)clearInterval(heartbeat);controller.abort();parentSignal?.removeEventListener('abort',abort);
  if(proxyLocked&&selectedProxy)await q`select pg_advisory_unlock(729120,${Number(selectedProxy.id.slice(6))})`.catch(()=>{});
  if(requestLocked)await q`select pg_advisory_unlock(729119,${id!}::int)`.catch(()=>{});
  if(locked)await q`select pg_advisory_unlock_shared(${COLLECTION_LOCK[0]},${COLLECTION_LOCK[1]})`.catch(()=>{});
 }
}
