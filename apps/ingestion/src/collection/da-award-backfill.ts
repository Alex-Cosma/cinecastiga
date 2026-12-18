import type {DbSql} from '@seap/db';
import {BACKGROUND_PRIORITY} from './plan.js';
import {daAwardTask,isDay} from './da-award.js';

/** Background work, below the direct-award lines download (BACKGROUND_PRIORITY+20), whose counters read every DA
 * task at or above its own priority. */
export const DA_AWARD_BACKFILL_PRIORITY=BACKGROUND_PRIORITY+5;
export const DA_AWARD_BACKFILL_MAX_DAYS=4000;

/**
 * Metadata only, no source traffic. Queues the award-notice lists (all notices, and those SEAP marks as from the
 * catalogue; `lists:'online'` queues only the latter) for every publication day from
 * `from` to `to`, newest day first, as background work: it runs only in the background lanes the operator enabled,
 * after ordinary work, through the same request gate as the rest of the `da` stream. Nothing schedules it: an
 * operator runs, in the collection image,
 *
 *   node apps/ingestion/dist/scripts/collection.js backfill-da-awards --from=2018-01-01 --to=2026-12-16
 *
 * (`pnpm --filter ingestion exec tsx src/scripts/collection.ts …` in a checkout), and the work starts once
 * `collection background-lanes <n>` is above zero. Only closed days are accepted. The scan is named after the day the
 * operator queued it: running the same range again that day queues nothing new; on a later day it lists the days again.
 */
export async function enqueueDaAwardBackfill(q:DbSql,{from,to,actor='operator',now,lists='both'}:{from:string;to:string;actor?:string;now?:Date;lists?:'both'|'online'}){
 if(!isDay(from)||!isDay(to)||from>to)throw Error('--from and --to must be days (YYYY-MM-DD), from ≤ to.');
 return q.begin(async tx=>{
  const [clock]=await tx`select to_char(coalesce(${now?.toISOString()??null}::timestamptz,clock_timestamp()) at time zone 'Europe/Bucharest','YYYY-MM-DD') today`;
  const today=String(clock!.today);
  if(to>=today)throw Error('Only closed days can be queued: --to must be before today (Europe/Bucharest).');
  const days=(await tx`select d::date::text unit_day from generate_series(${to}::date,${from}::date,interval '-1 day') d`).map(r=>String(r.unit_day));
  if(days.length>DA_AWARD_BACKFILL_MAX_DAYS)throw Error(`At most ${DA_AWARD_BACKFILL_MAX_DAYS} days per call.`);
  const batches=await tx`select id,follow_latest from app.collection_batches order by created_at for update`;
  if(batches.length!==1||!batches[0]!.follow_latest)throw Error('One continuous recovery batch (follow_latest) is required.');
  const batchId=String(batches[0]!.id);
  const tasks=days.flatMap(day=>[...(lists==='both'?[daAwardTask(batchId,day,today,DA_AWARD_BACKFILL_PRIORITY,{backfill:true})]:[]),daAwardTask(batchId,day,today,DA_AWARD_BACKFILL_PRIORITY,{backfill:true,online:true})]);
  let queued=0;
  for(let i=0;i<tasks.length;i+=1000){
   const added=await tx`insert into app.collection_tasks(batch_id,key,partition,stream,kind,params,priority)
    select v->>'batch_id',v->>'key',v->>'partition',v->>'stream',v->>'kind',v->'params',(v->>'priority')::int
    from jsonb_array_elements(${JSON.stringify(tasks.slice(i,i+1000))}::jsonb) with ordinality e(v,n) order by n
    on conflict(batch_id,key) do nothing returning id`;
   queued+=added.length;
  }
  const [control]=await tx`select background_lanes from app.collection_control where id=1`;
  const result={batchId,from,to,lists,days:days.length,queued,alreadyQueued:tasks.length-queued,scan:today,priority:DA_AWARD_BACKFILL_PRIORITY,backgroundLanes:Number(control?.background_lanes??0)};
  await tx`insert into app.collection_audit(actor_id,actor_name,action,before,after) values('system:da-award-backfill',${`Operator — ${actor}`},'da-award-backfill','{}'::jsonb,${JSON.stringify(result)}::jsonb)`;
  if(queued)await tx`update app.collection_batches set status='collecting' where id=${batchId} and status<>'collecting'`;
  return result;
 });
}
