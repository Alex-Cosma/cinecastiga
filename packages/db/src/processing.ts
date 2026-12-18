import type { DbSql } from './client.js';
import { CONTRACT_REPORTING_VERSION } from './contract-reporting.js';
import { FLAGS_METHODOLOGY_VERSION } from './profile-flags.js';

/** Host runner holds the deployment lock before calling these operations. */
/** A scheduled run either rebuilds in place behind maintenance or, blue/green (owner, 9 November 2026), builds into the
 * shadow schemas with the site open; host configuration chooses (process-nightly.sh, PROCESSING_MODE). */
export type ProcessingMode = 'in-place' | 'shadow';

export async function claimProcessing(q: DbSql, at?: Date, mode: ProcessingMode = 'in-place') {
 await q`insert into app.collection_workers(id,kind,state) values('nightly-scheduler','scheduler','waiting')
   on conflict(id) do update set heartbeat_at=clock_timestamp(),state=excluded.state`;
 return q.begin(async tx=>{
  const [c]=await tx`with clock as (select coalesce(${at?.toISOString()??null}::timestamptz,clock_timestamp()) instant)
    select c.*,instant,(instant at time zone 'Europe/Bucharest')::date::text as scheduled_day,
    extract(dow from instant at time zone 'Europe/Bucharest')::int weekday,
    (((instant at time zone 'Europe/Bucharest')::date+processing_time::time) at time zone 'Europe/Bucharest') due
    from app.collection_control c cross join clock where id=1 for update of c`;
  if(!c?.processing_enabled || (c.maintenance&&!c.collection_during_maintenance) || !c.processing_enabled_at) return null;
  const [due]=await tx`select ${c.due}::timestamptz<=${c.instant}::timestamptz and ${c.due}::timestamptz>=${c.processing_enabled_at}::timestamptz eligible`;
  if(!due?.eligible) return null;
  const [orphan]=await tx`select id from app.processing_runs where status='running' limit 1`;
  if(orphan)throw Error('An unfinished publication requires operator recovery');
  // A failed publication can leave historical core rows changed. Rebuild risk
  // once on the next scheduled day rather than reusing its old provenance.
  const [previous]=await tx`select methodology from app.monitoring_refreshes where status='ready' order by version desc limit 1`;
  const reportingChanged=previous?.methodology?.contractReporting!==CONTRACT_REPORTING_VERSION;
  // A new signals methodology (rf-2026.18: the risk score) cannot keep the previous
  // risk: a daily run would refuse it and leave the site closed until the next day.
  const flagsChanged=previous?.methodology?.flags!==FLAGS_METHODOLOGY_VERSION;
  const scope=reportingChanged||flagsChanged||(c.maintenance&&c.collection_during_maintenance)||c.weekday===c.risk_weekday?'full':'daily';
  const [run]=await tx`insert into app.processing_runs(scheduled_day,scope,control_revision,before_control,mode)
    values(${c.scheduled_day}::date,${scope},${c.revision+1},${JSON.stringify({paused:c.paused,maintenance:c.maintenance,revision:c.revision})}::jsonb,${mode})
    on conflict(scheduled_day) where trigger='scheduled' do nothing returning id,scope`;
  if(!run)return null;
  // A shadow build pauses collection only: the site keeps serving the live schemas, untouched until the swap.
  if(mode==='shadow')await tx`update app.collection_control set paused=true,collection_during_maintenance=false,revision=revision+1,updated_at=clock_timestamp() where id=1`;
  else await tx`update app.collection_control set paused=true,maintenance=true,collection_during_maintenance=false,revision=revision+1,updated_at=clock_timestamp() where id=1`;
  await tx`insert into app.collection_audit(actor_id,actor_name,action,before,after)
    values('system:processor','Procesare programată','processing-start',${JSON.stringify({paused:c.paused})}::jsonb,${JSON.stringify({runId:run.id,scope,mode,maintenance:mode==='shadow'?Boolean(c.maintenance):true,reportingChanged,flagsChanged})}::jsonb)`;
  return {id:String(run.id),scope:String(run.scope),mode};
 });
}

/** Explicit host invocation only. Never consumes or rewrites the scheduled run for today. */
export async function claimRepairProcessing(q: DbSql, repairId: string) {
 if(repairId!=='reference-import-v1')throw Error('Unknown manual repair');
 return q.begin(async tx=>{
  const [c]=await tx`select *, (clock_timestamp() at time zone 'Europe/Bucharest')::date::text as repair_day
    from app.collection_control where id=1 for update`;
  if(!c||c.maintenance)throw Error('An existing maintenance must be resolved first');
  if((await tx`select id from app.processing_runs where status='running' limit 1`).length)throw Error('An unfinished publication requires recovery');
  const [repair]=await tx`select status,scheduled_day from app.data_repairs where id=${repairId} for update`;
  if(repair?.status!=='scheduled'||repair.scheduled_day!==c.repair_day)throw Error('An explicit repair scheduled for today is required');
  const [run]=await tx`insert into app.processing_runs(scheduled_day,trigger,scope,control_revision,before_control)
    values(${c.repair_day}::date,'manual','full',${c.revision+1},${JSON.stringify({paused:c.paused,maintenance:c.maintenance,revision:c.revision,repairId})}::jsonb)
    returning id,scope`;
  await tx`update app.collection_control set paused=true,maintenance=true,collection_during_maintenance=false,revision=revision+1,updated_at=clock_timestamp() where id=1`;
  await tx`insert into app.collection_audit(actor_id,actor_name,action,before,after)
    values('system:processor','Intervenție autorizată','processing-start',${JSON.stringify({paused:c.paused})}::jsonb,
      ${JSON.stringify({runId:run!.id,scope:'full',trigger:'manual',repairId,maintenance:true})}::jsonb)`;
  return {id:String(run!.id),scope:'full'};
 });
}

/**
 * Explicit host invocation only (`process-nightly.sh --methodology-now`), with the
 * owner's consent: one full publication now, instead of waiting for the next
 * scheduled run, when the signals methodology changed since the last ready
 * publication (a deploy of a new FLAGS_METHODOLOGY_VERSION; the site shows no
 * risk until a full run). Refused in any other case, under maintenance, or with
 * a publication running. Never consumes or rewrites a scheduled run.
 */
export async function claimMethodologyProcessing(q: DbSql) {
 return q.begin(async tx=>{
  const [c]=await tx`select *, (clock_timestamp() at time zone 'Europe/Bucharest')::date::text as run_day
    from app.collection_control where id=1 for update`;
  if(!c||c.maintenance)throw Error('An existing maintenance must be resolved first');
  if((await tx`select id from app.processing_runs where status='running' limit 1`).length)throw Error('An unfinished publication requires recovery');
  const [previous]=await tx`select methodology from app.monitoring_refreshes where status='ready' order by version desc limit 1`;
  if(previous?.methodology?.flags===FLAGS_METHODOLOGY_VERSION)throw Error('The signals methodology is already published; wait for the scheduled run');
  const [run]=await tx`insert into app.processing_runs(scheduled_day,trigger,scope,control_revision,before_control)
    values(${c.run_day}::date,'manual','full',${c.revision+1},${JSON.stringify({paused:c.paused,maintenance:c.maintenance,revision:c.revision,methodology:FLAGS_METHODOLOGY_VERSION})}::jsonb)
    returning id,scope`;
  await tx`update app.collection_control set paused=true,maintenance=true,collection_during_maintenance=false,revision=revision+1,updated_at=clock_timestamp() where id=1`;
  await tx`insert into app.collection_audit(actor_id,actor_name,action,before,after)
    values('system:processor','Metodologie nouă, rulare autorizată','processing-start',${JSON.stringify({paused:c.paused})}::jsonb,
      ${JSON.stringify({runId:run!.id,scope:'full',trigger:'manual',methodology:FLAGS_METHODOLOGY_VERSION,maintenance:true})}::jsonb)`;
  return {id:String(run!.id),scope:'full'};
 });
}

/**
 * Explicit host invocation only (`process-nightly.sh --publish-now`), with the owner's consent (18 December 2026): one
 * more publication today, when a deployed change must not wait for the next scheduled run. Only as a shadow build
 * (blue/green): the site stays open and nothing live changes until the swap; a failure leaves the previous
 * publication. Scope as a scheduled run's. Refused under maintenance or with a publication running. Never consumes or
 * rewrites a scheduled run: tomorrow's starts as usual.
 */
export async function claimPublishNowProcessing(q: DbSql) {
 return q.begin(async tx=>{
  const [c]=await tx`select *, (clock_timestamp() at time zone 'Europe/Bucharest')::date::text as run_day,
    extract(dow from clock_timestamp() at time zone 'Europe/Bucharest')::int weekday
    from app.collection_control where id=1 for update`;
  if(!c||c.maintenance)throw Error('An existing maintenance must be resolved first');
  if((await tx`select id from app.processing_runs where status='running' limit 1`).length)throw Error('An unfinished publication requires recovery');
  const [previous]=await tx`select methodology from app.monitoring_refreshes where status='ready' order by version desc limit 1`;
  const reportingChanged=previous?.methodology?.contractReporting!==CONTRACT_REPORTING_VERSION;
  const flagsChanged=previous?.methodology?.flags!==FLAGS_METHODOLOGY_VERSION;
  const scope=reportingChanged||flagsChanged||c.weekday===c.risk_weekday?'full':'daily';
  const [run]=await tx`insert into app.processing_runs(scheduled_day,trigger,scope,control_revision,before_control,mode)
    values(${c.run_day}::date,'manual',${scope},${c.revision+1},${JSON.stringify({paused:c.paused,maintenance:c.maintenance,revision:c.revision})}::jsonb,'shadow')
    returning id,scope`;
  // As a scheduled shadow build: collection pauses, the site keeps serving the live schemas.
  await tx`update app.collection_control set paused=true,collection_during_maintenance=false,revision=revision+1,updated_at=clock_timestamp() where id=1`;
  await tx`insert into app.collection_audit(actor_id,actor_name,action,before,after)
    values('system:processor','Publicare autorizată acum','processing-start',${JSON.stringify({paused:c.paused})}::jsonb,
      ${JSON.stringify({runId:run!.id,scope,trigger:'manual',mode:'shadow',maintenance:false,reportingChanged,flagsChanged})}::jsonb)`;
  return {id:String(run!.id),scope:String(run!.scope),mode:'shadow' as const};
 });
}

/** Explicit host invocation only: one full publication retry for the latest
 * failed run, while its retained maintenance and operator control are unchanged.
 * Never resets the failed run; the scheduled run for a later day stays separate. */
export async function claimRecoveryProcessing(q: DbSql, failedRunId: string) {
 return q.begin(async tx=>{
  const [c]=await tx`select *, (clock_timestamp() at time zone 'Europe/Bucharest')::date::text as recovery_day
    from app.collection_control where id=1 for update`;
  const [failed]=await tx`select * from app.processing_runs where id=${failedRunId}::uuid for update`;
  const [latest]=await tx`select id from app.processing_runs order by started_at desc limit 1`;
  if(!c||!failed||failed.status!=='failed'||latest?.id!==failed.id)throw Error('Only the latest failed publication can be recovered');
  if((await tx`select id from app.processing_runs where status='running' limit 1`).length)throw Error('An unfinished publication requires recovery');
  // failProcessing bumps the revision exactly once; any later operator change needs a fresh inspection.
  if(!c.maintenance||c.revision!==failed.control_revision+1)throw Error('Operator control changed after the failed publication; inspect before recovery');
  // The pause failProcessing added is not an operator choice (no operator change is allowed since):
  // a verified recovery restores collection as it was before the failed run. A live block still pauses it.
  const [run]=await tx`insert into app.processing_runs(scheduled_day,trigger,scope,control_revision,before_control)
    values(${c.recovery_day}::date,'manual','full',${c.revision+1},${JSON.stringify({paused:Boolean(failed.before_control?.paused),maintenance:c.maintenance,revision:c.revision,recoveryOf:failed.id})}::jsonb)
    returning id,scope`;
  await tx`update app.collection_control set paused=true,maintenance=true,collection_during_maintenance=false,revision=revision+1,updated_at=clock_timestamp() where id=1`;
  await tx`insert into app.collection_audit(actor_id,actor_name,action,before,after)
    values('system:processor','Recuperare autorizată','processing-start',${JSON.stringify({paused:c.paused})}::jsonb,
      ${JSON.stringify({runId:run!.id,scope:'full',trigger:'manual',recoveryOf:failed.id,maintenance:true})}::jsonb)`;
  return {id:String(run!.id),scope:'full'};
 });
}

export async function processingStage(q:DbSql,id:string,stage:string) {
 const rows=await q`update app.processing_runs set
   stages=case when stage<>${stage} then stages||jsonb_build_object(stage,jsonb_build_object('startedAt',stage_started_at,'completedAt',clock_timestamp(),'durationMs',round(extract(epoch from(clock_timestamp()-stage_started_at))*1000))) else stages end,
   stage_started_at=case when stage<>${stage} then clock_timestamp() else stage_started_at end,
   stage=${stage},heartbeat_at=clock_timestamp() where id=${id}::uuid and status='running' returning id`;
 if(!rows.length)throw Error('Publication is no longer running');
}

export async function failProcessing(q:DbSql,id:string) {
 return q.begin(async tx=>{
  const [control]=await tx`select * from app.collection_control where id=1 for update`;
  const [shadow]=await tx`select mode from app.processing_runs where id=${id}::uuid and status='running' and mode='shadow'`;
  if(shadow){
   // Nothing live changed (blue/green, 9 November 2026): the site stays on the previous publication, collection
   // resumes as it was, and the next scheduled build starts over. The shadow schemas stay for inspection until then.
   const [run]=await tx`update app.processing_runs set status='failed',completed_at=clock_timestamp(),
     error='Construirea în umbră s-a oprit. Site-ul a rămas pe publicarea precedentă; verifică etapa și jurnalul de pe server.'
     where id=${id}::uuid and status='running' returning *`;
   const paused=!!run!.before_control.paused||!!control?.blocked_reason;
   // A repair this build applied changed only the shadow schemas, now discarded: it is scheduled again, its report kept.
   const reset=await tx`update app.data_repairs set status='scheduled',processing_run_id=null,applied_at=null,
     error='Aplicată într-o construire în umbră care a eșuat; nepublicată, rămâne programată.'
     where processing_run_id=${id}::uuid and status='applied' returning id`;
   await tx`update app.collection_control set paused=${paused},revision=revision+1,updated_at=clock_timestamp() where id=1`;
   await tx`insert into app.collection_audit(actor_id,actor_name,action,before,after)
     values('system:processor','Procesare programată','processing-failed','{}',${JSON.stringify({id:run!.id,stage:run!.stage,mode:'shadow',paused,repairsRescheduled:reset.map(r=>String(r.id))})}::jsonb)`;
   return;
  }
  const [run]=await tx`update app.processing_runs set status='failed',completed_at=clock_timestamp(),
    error='Procesarea s-a oprit. Mentenanța rămâne activă; verifică etapa și jurnalul de pe server înainte de recuperare.'
    where id=${id}::uuid and status='running' returning *`;
  if(!run)return;
  const [busy]=await tx`select (select count(*) from app.processing_runs where status='running')+
    (select count(*) from app.collection_requests where outcome='running')+
    (select count(*) from app.document_jobs where status='running')+
    (select count(*) from app.collection_tasks where status='running') n`;
  const rawCollection=!!run.raw_boundary&&!!run.stages?.['backup-verified']&&Number(busy?.n)===0&&control?.revision===run.control_revision;
  const paused=!rawCollection||!!run.before_control.paused||!!control?.blocked_reason;
  await tx`update app.collection_control set paused=${paused},maintenance=true,collection_during_maintenance=${rawCollection},revision=revision+1,updated_at=clock_timestamp() where id=1`;
  await tx`insert into app.collection_audit(actor_id,actor_name,action,before,after)
    values('system:processor','Procesare programată','processing-failed','{}',${JSON.stringify({id:run.id,stage:run.stage,rawCollection,paused})}::jsonb)`;
 });
}

/** Reopen only the exact verified run; never overwrite later operator settings. */
export async function finishProcessing(q:DbSql,id:string) {
 return q.begin(async tx=>{
  const [c]=await tx`select * from app.collection_control where id=1 for update`;
  const [r]=await tx`select * from app.processing_runs where id=${id}::uuid for update`;
  const [latest]=await tx`select id,status from app.monitoring_refreshes order by version desc limit 1`;
  if(!r||r.status!=='running'||r.stage!=='reopen'||!r.search_verified||latest?.id!==r.checkpoint_id||latest?.status!=='ready'
     ||!c?.maintenance||!c.paused||c.revision!==r.control_revision)throw Error('Publication or operator state changed; maintenance retained');
  await processingStage(tx as unknown as DbSql,id,'complete');
  await tx`update app.processing_runs set status='ready',completed_at=clock_timestamp() where id=${id}::uuid`;
  await tx`update app.data_repairs set status='completed',completed_at=clock_timestamp()
    where processing_run_id=${id}::uuid and status='applied'`;
  // A source failure is independent of data publication. Keep its block and pause.
  await tx`update app.collection_control set maintenance=false,collection_during_maintenance=false,paused=${Boolean(r.before_control.paused)||!!c.blocked_reason},revision=revision+1,updated_at=clock_timestamp() where id=1`;
  await tx`insert into app.collection_audit(actor_id,actor_name,action,before,after)
    values('system:processor','Procesare programată','processing-complete','{}',${JSON.stringify({runId:id,scope:r.scope})}::jsonb)`;
 });
}

/**
 * Inside the swap's transaction (blue/green, owner 9 November 2026), after the schema rename: publishes the shadow
 * build's validated checkpoint as the newest ready one, completes the run, and resumes collection as it was. Refuses
 * when the run or the operator control changed since the claim, which rolls the rename back with it.
 */
export async function finishShadowProcessing(tx: DbSql | Parameters<Parameters<DbSql['begin']>[1]>[0], id: string,
  publish: (pending: Record<string, unknown>) => Promise<string>): Promise<string> {
 const [c]=await tx`select * from app.collection_control where id=1 for update`;
 const [r]=await tx`select * from app.processing_runs where id=${id}::uuid for update`;
 if(!r||r.status!=='running'||r.mode!=='shadow'||r.stage!=='swap'||!r.pending_checkpoint||!r.search_verified
    ||!c?.paused||c.revision!==r.control_revision)throw Error('Shadow build or operator state changed; nothing swapped');
 const checkpointId=await publish(r.pending_checkpoint as Record<string, unknown>);
 await processingStage(tx as unknown as DbSql,id,'complete');
 // The migrations applied at the swap: a rollback to yesterday's schemas is refused once a deploy migrated the live ones.
 await tx`update app.processing_runs set status='ready',completed_at=clock_timestamp(),checkpoint_id=${checkpointId}::uuid,
   pending_checkpoint=pending_checkpoint||jsonb_build_object('migrationsAtSwap',(select count(*) from drizzle.__drizzle_migrations))
   where id=${id}::uuid`;
 await tx`update app.data_repairs set status='completed',completed_at=clock_timestamp()
   where processing_run_id=${id}::uuid and status='applied'`;
 // A maintenance left by an earlier in-place failure ends with this verified publication; a source block keeps its pause.
 await tx`update app.collection_control set maintenance=false,collection_during_maintenance=false,paused=${Boolean(r.before_control.paused)||!!c.blocked_reason},revision=revision+1,updated_at=clock_timestamp() where id=1`;
 await tx`insert into app.collection_audit(actor_id,actor_name,action,before,after)
   values('system:processor','Procesare programată','processing-complete','{}',${JSON.stringify({runId:id,scope:r.scope,mode:'shadow',checkpointId})}::jsonb)`;
 return checkpointId;
}

/** Stages before a run changes any data: workers finish what they started, then
 * the private backup is written and checked. The runner records `backup-verified`
 * right before the first data change, so that stage already closes the site. */
export const PUBLIC_OPEN_STAGES=['drain','backup'] as const;
export type PublicGateState={maintenance:unknown;revision:unknown;running:unknown};

/** Owner decision (23 October 2026): readers keep the site while a publication
 * drains and backs up; private writes made then are not in that run's backup.
 * Anything else under maintenance stays closed: no control row, maintenance
 * without a running run (operator or failed publication), a later stage, more
 * than one running run, a run claimed while the site was already closed (a
 * recovery or the run after a failure may start on mixed data), or any control
 * change since the claim. */
export function publicSiteOpen(state:PublicGateState|undefined):boolean{
 if(!state)return false;
 if(state.maintenance===false)return true;
 if(state.maintenance!==true||!Array.isArray(state.running)||state.running.length!==1)return false;
 const run=state.running[0] as {stage?:unknown;controlRevision?:unknown;maintenanceBefore?:unknown}|null;
 return !!run&&(PUBLIC_OPEN_STAGES as readonly unknown[]).includes(run.stage)&&run.maintenanceBefore===false
  &&typeof run.controlRevision==='number'&&run.controlRevision===state.revision;
}

/** One small read for every public request. Callers fail closed if it throws. */
export async function publicSiteGate(q:DbSql):Promise<boolean>{
 const [state]=await q`select c.maintenance,c.revision,case when c.maintenance then coalesce((
   select jsonb_agg(jsonb_build_object('stage',r.stage,'controlRevision',r.control_revision,'maintenanceBefore',r.before_control->'maintenance'))
   from app.processing_runs r where r.status='running'),'[]'::jsonb) else '[]'::jsonb end running
  from app.collection_control c where c.id=1`;
 return publicSiteOpen(state as PublicGateState|undefined);
}

/** Romanian wall-clock schedule, computed in PostgreSQL; one row/day handles DST repeats. */
export async function processingSchedule(q:DbSql) {
 const [schedule]=await q`with policy as (
   select coalesce((select methodology->>'contractReporting' from app.monitoring_refreshes where status='ready' order by version desc limit 1),'')<>${CONTRACT_REPORTING_VERSION}
     or coalesce((select methodology->>'flags' from app.monitoring_refreshes where status='ready' order by version desc limit 1),'')<>${FLAGS_METHODOLOGY_VERSION} changed
 ), days as (
   select c.*,d::date as scheduled_day,((d::date+c.processing_time::time) at time zone 'Europe/Bucharest') as scheduled_at
   from app.collection_control c cross join generate_series((now() at time zone 'Europe/Bucharest')::date,
     (now() at time zone 'Europe/Bucharest')::date+8,interval '1 day') d where c.id=1
 ) select min(scheduled_at) filter(where processing_enabled and scheduled_at>=processing_enabled_at and not exists(select 1 from app.processing_runs r where r.scheduled_day=days.scheduled_day and r.trigger='scheduled')) next_at,
   min(scheduled_at) filter(where processing_enabled and ((select changed from policy) or (maintenance and collection_during_maintenance) or extract(dow from scheduled_day)=risk_weekday) and scheduled_at>=processing_enabled_at and not exists(select 1 from app.processing_runs r where r.scheduled_day=days.scheduled_day and r.trigger='scheduled')) next_risk_at
   from days`;
 return schedule??{next_at:null,next_risk_at:null};
}

/**
 * Whether a running processing run may write its data now (blue/green, owner 9 November 2026), given the run row with
 * its `mode` and the collection control's `maintenance` and `paused`: collection always paused; an in-place run behind
 * maintenance, as before; a shadow build with the site open (it writes only core_next / marts_next / reference_next).
 * The callers keep their own checks of status, stage, scope and revision.
 */
export function processingWritable(row: { mode?: unknown; maintenance?: unknown; paused?: unknown }): boolean {
  return Boolean(row.paused) && (row.mode === 'shadow' || Boolean(row.maintenance));
}
