import type {DbSql} from '@seap/db';
import {addDays} from '../scrape/window.js';
import {advanceRecovery} from './advance.js';
import {isProxyFailure} from './award-backfill.js';
import {isDay} from './da-award.js';
import {BACKGROUND_PRIORITY,PAGE_TOTAL_CHANGED,task} from './plan.js';
import {insertTasks} from './runner.js';

/*
 * A notice day listed again from its first page (owner, 22 December 2026).
 *
 * The list of award notices and the list of participation notices are read once per publication day, the night after
 * it. A list that failed stayed failed: the award notices of 10 December 2026 were never listed, and those of
 * 16 December 2026 stopped at 100 of 328. Direct acquisitions never had this gap, their days are listed again for a
 * week.
 *
 * Two ways back, both metadata only (no source traffic here; the collector reads the queued list in its usual rhythm):
 *  - every night, after the new closed day is added, a failed list of the last NOTICE_RELIST_DAYS days is queued
 *    again, when it failed in a way known to pass on its own (isTransientListFailure);
 *  - an operator's command queues one day of one stream again, whatever stopped it.
 *
 * The new listing has its own partition (`relist` in the task's parameters), so it starts at page 0 and reuses no page
 * of the listing it replaces. The details and contract pages of the notices already listed keep their tasks (same
 * keys); only the notices never listed get new ones. The failed tasks it replaces are closed as `split`, with their
 * error kept and the replacement named: a failed list task is therefore always the latest attempt at its day, which is
 * what the nightly step reads, on the queue index.
 */

/** A failed list is queued again on each of this many nights after its own. */
export const NOTICE_RELIST_DAYS=7;
export const NOTICE_STREAMS=['awards','tenders'] as const;
export type NoticeStream=typeof NOTICE_STREAMS[number];
const isNoticeStream=(s:unknown):s is NoticeStream=>(NOTICE_STREAMS as readonly unknown[]).includes(s);

/** Failures the nightly step queues again on its own: a request that did not get through, and a day whose total kept
 * moving while it was paged. A rejected answer (shape, filter, identifiers) is a reason to look, not to ask again. */
export const isTransientListFailure=(error:unknown)=>isProxyFailure(error)||typeof error==='string'&&error.startsWith(PAGE_TOTAL_CHANGED);

export const relistTask=(batch:string,stream:NoticeStream,day:string,label:string)=>task(batch,stream,'list',{from:day,to:day,page:0,relist:label},10);

interface Replaced {id:string;key:string;error:string|null}
interface Actor {id:string;name:string;reason:'nightly'|'operator'}

/** Queues the new listing and closes the failed tasks it replaces, in the caller's transaction. Null when this label
 * already listed the day. */
async function queueRelist(tx:DbSql,batchId:string,stream:NoticeStream,day:string,label:string,replaced:Replaced[],actor:Actor){
 const replacement=relistTask(batchId,stream,day,label);
 if((await tx`select id from app.collection_tasks where batch_id=${batchId} and key=${replacement.key}`).length)return null;
 await insertTasks(tx,[replacement]);
 await tx`update app.collection_tasks set status='split',result=coalesce(result,'{}'::jsonb)||${JSON.stringify({supersededBy:replacement.key,previousStatus:'failed'})}::jsonb
  where id=any(${replaced.map(r=>r.id)}::bigint[])`;
 await tx`insert into app.collection_audit(actor_id,actor_name,action,before,after) values(${actor.id},${actor.name},'notice-relist',
  ${JSON.stringify({batchId,tasks:replaced})}::jsonb,${JSON.stringify({replacement:replacement.key,stream,day,label,reason:actor.reason})}::jsonb)`;
 return replacement.key;
}

/** The nightly step, metadata only. `target` is the closed day the batch has just reached; nothing happens when the
 * batch is not at that day or is not collecting. One listing per stream and day per night. A day with a failure
 * outside isTransientListFailure is left as it is and reported in `left`. */
export async function relistFailedNoticeDays(q:DbSql,target:string){
 if(!isDay(target))throw Error('The target day must be YYYY-MM-DD.');
 return q.begin(async tx=>{
  await tx`set local lock_timeout='10s'`;
  const batches=await tx`select id,status,end_day from app.collection_batches order by created_at for update`;
  const relisted:{stream:NoticeStream;day:string;key:string}[]=[],left:{stream:string;day:string;error:string|null}[]=[];
  if(batches.length!==1||batches[0]!.status!=='collecting'||String(batches[0]!.end_day)!==target)return {relisted,left};
  const batchId=String(batches[0]!.id);
  // Every failed list is the latest attempt at its day (see the note at the top): one index range, a handful of rows.
  const failed=await tx`select id::text,key,stream,params->>'from' as day,left(error,300) error from app.collection_tasks
   where batch_id=${batchId} and status='failed' and stream=any(${[...NOTICE_STREAMS]}::text[]) and priority<${BACKGROUND_PRIORITY} and kind='list'
    and not (params ? 'inventoryOnly') and params->>'from'=params->>'to' and params->>'from'>=${addDays(target,-NOTICE_RELIST_DAYS)} and params->>'from'<${target}
   order by id for update`;
  const days=new Map<string,{stream:NoticeStream;day:string;tasks:Replaced[]}>();
  for(const r of failed){
   if(!isNoticeStream(r.stream)||!isDay(r.day))continue;
   const k=`${r.stream}:${r.day}`,cur=days.get(k)??{stream:r.stream,day:r.day,tasks:[]};
   cur.tasks.push({id:String(r.id),key:String(r.key),error:r.error==null?null:String(r.error)});days.set(k,cur);
  }
  for(const d of days.values()){
   const other=d.tasks.find(t=>!isTransientListFailure(t.error));
   if(other){left.push({stream:d.stream,day:d.day,error:other.error});continue;}
   const key=await queueRelist(tx as unknown as DbSql,batchId,d.stream,d.day,target,d.tasks,{id:'system:collector',name:'Recitirea listei unei zile',reason:'nightly'});
   if(key)relisted.push({stream:d.stream,day:d.day,key});
  }
  return {relisted,left};
 });
}

/** The collector's nightly step: the new closed day, then the failed lists of the last days. The second is an addition
 * to the first and never undoes or stops it: its failure is logged and the same lists are looked at again the next
 * night. */
export async function advanceAndRelist(q:DbSql,options:{now?:Date}={}){
 const scope=await advanceRecovery(q,options);
 if(scope&&'from' in scope){
  try{
   const r=await relistFailedNoticeDays(q,String(scope.endDay));
   if(r.relisted.length||r.left.length)console.log(JSON.stringify({event:'notice-relist',...r,networkRequests:0}));
  }catch(error){console.error(JSON.stringify({event:'notice-relist-failed',error:error instanceof Error?error.message.slice(0,300):String(error)}));}
 }
 return scope;
}

/** Operator command, metadata only: one closed day of one stream is listed again from its first page. Refused while
 * that day's list is queued or running, and when a listing of it is complete (every page read, as many notices as the
 * source's total): the command fills a gap, it does not verify a day again. The label carries the hour, so a listing
 * that failed again can be ordered again the next hour. */
export async function relistNoticeDay(q:DbSql,{stream,day,actor,now}:{stream:string;day:string;actor:string;now?:Date}){
 if(!isNoticeStream(stream))throw Error('--stream must be awards or tenders.');
 if(!isDay(day))throw Error('--day must be YYYY-MM-DD.');
 return q.begin(async tx=>{
  await tx`set local statement_timeout='120s'`;await tx`set local lock_timeout='10s'`;
  const batches=await tx`select id from app.collection_batches order by created_at`;
  if(batches.length!==1)throw Error('Exactly one recovery batch is required.');
  if((await tx`select id from app.processing_runs where status='running' limit 1`).length)throw Error('A processing run is running; retry after it finishes.');
  const batchId=String(batches[0]!.id);
  const [b]=await tx`select status,end_day::text end_day from app.collection_batches where id=${batchId} for update`;
  if(!b)throw Error('The recovery batch is gone.');
  if(day>String(b.end_day))throw Error(`The collection has reached ${String(b.end_day)}; ${day} is not a closed day in it yet.`);
  const rows=await tx`select id::text,key,partition,status,left(error,300) error,
    case when status='complete' then jsonb_array_length(result->'ids') end listed,case when status='complete' then (result->>'total')::int end total
   from app.collection_tasks where batch_id=${batchId} and stream=${stream} and kind='list' and params->>'from'=${day} and params->>'to'=${day}
    and not (params ? 'inventoryOnly') order by id for update`;
  if(!rows.length)throw Error(`No ${stream} list of ${day} exists in this batch; the command only lists again a day that was listed before.`);
  if(rows.some(r=>r.status==='pending'||r.status==='running'))throw Error(`The ${stream} list of ${day} is already queued or running.`);
  const parts=new Map<string,(typeof rows)[number][]>();
  for(const r of rows)parts.set(String(r.partition),[...(parts.get(String(r.partition))??[]),r]);
  let best=0;
  for(const pages of parts.values()){
   const listed=pages.reduce((n,r)=>n+Number(r.listed??0),0),total=pages.find(r=>r.total!=null)?.total;
   if(pages.every(r=>r.status==='complete')&&total!=null&&listed===Number(total))throw Error(`The ${stream} list of ${day} is complete (${listed} notices); nothing to list again.`);
   best=Math.max(best,listed);
  }
  const [clock]=await tx`select to_char(coalesce(${now?.toISOString()??null}::timestamptz,clock_timestamp()) at time zone 'Europe/Bucharest','YYYY-MM-DD"T"HH24') label`;
  const replaced=rows.filter(r=>r.status==='failed'||r.status==='deferred').map(r=>({id:String(r.id),key:String(r.key),error:r.error==null?null:String(r.error)}));
  const key=await queueRelist(tx as unknown as DbSql,batchId,stream,day,String(clock!.label),replaced,{id:'system:notice-relist',name:`Operator — recitirea listei unei zile (${actor.slice(0,80)})`,reason:'operator'});
  if(!key)throw Error(`The ${stream} list of ${day} was already ordered again this hour.`);
  // A batch with nothing left to do is closed; the new task reopens it, or no lane would claim it.
  await tx`update app.collection_batches set status='collecting' where id=${batchId} and status<>'collecting'`;
  return {batchId,stream,day,queued:key,replaced:replaced.map(r=>r.key),listedBefore:best};
 });
}
