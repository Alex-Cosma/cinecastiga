import {afterAll,beforeEach,describe,expect,it} from 'vitest';
import {createDb} from '../src/client.js';
import {claimProcessing,claimRepairProcessing,claimRecoveryProcessing,claimMethodologyProcessing,claimPublishNowProcessing,processingStage,failProcessing,finishProcessing,processingSchedule,publicSiteGate} from '../src/processing.js';
import {CONTRACT_REPORTING_VERSION} from '../src/contract-reporting.js';
import {FLAGS_METHODOLOGY_VERSION} from '../src/profile-flags.js';
const url=process.env['TEST_DATABASE_URL'];
if(url&&!/^seap_test_/.test(new URL(url).pathname.slice(1)))throw Error('Isolated test database required');
const suite=url?describe:describe.skip;
suite('scheduled publication state machine (no network)',()=>{
 const {sql:q}=createDb(url);
 beforeEach(async()=>{
  await q`truncate app.data_repairs,app.processing_runs,app.collection_audit,app.monitoring_refreshes cascade`;
  await q`insert into app.collection_control(id) values(1) on conflict do nothing`;
  await q`update app.collection_control set revision=1,paused=false,maintenance=false,collection_during_maintenance=false,blocked_reason=null,
    processing_enabled=true,processing_enabled_at='2026-09-26T00:00:00Z',processing_time='05:00',risk_weekday=0 where id=1`;
  await q`insert into app.monitoring_refreshes(kind,status,completed_at,methodology)
    values('coordinated','ready',clock_timestamp(),${JSON.stringify({contractReporting:CONTRACT_REPORTING_VERSION,flags:FLAGS_METHODOLOGY_VERSION})}::jsonb)`;
 });
 afterAll(async()=>{await q.end({timeout:5});});
 const sunday=new Date('2026-09-27T02:00:00Z'),monday=new Date('2026-09-28T02:00:00Z');
 it('uses Romanian 05:00, runs risk on Sunday, and admits only one concurrent claimant',async()=>{
  expect(await claimProcessing(q,new Date('2026-09-27T01:59:59Z'))).toBeNull();
  const claims=await Promise.all([claimProcessing(q,sunday),claimProcessing(q,sunday)]);
  expect(claims.filter(Boolean)).toHaveLength(1);expect(claims.find(Boolean)?.scope).toBe('full');
  expect((await q`select paused,maintenance,revision from app.collection_control`)[0]).toMatchObject({paused:true,maintenance:true,revision:2});
 });
 it('runs daily without risk on Monday and never starts immediately upon late activation',async()=>{
  await q`update app.collection_control set processing_enabled_at='2026-09-28T03:00:00Z'`;
  expect(await claimProcessing(q,new Date('2026-09-28T04:00:00Z'))).toBeNull();
  await q`update app.collection_control set processing_enabled_at='2026-09-26T00:00:00Z'`;
  expect((await claimProcessing(q,monday))?.scope).toBe('daily');
 });
 it('starts one authorized full run now only after a new signals methodology, never under maintenance or twice',async()=>{
  await expect(claimMethodologyProcessing(q)).rejects.toThrow('already published');
  await q`update app.monitoring_refreshes set methodology=methodology||${JSON.stringify({flags:'rf-2026.17'})}::jsonb`;
  const run=await claimMethodologyProcessing(q);
  expect(run.scope).toBe('full');
  expect((await q`select trigger,scope,status from app.processing_runs where id=${run.id}::uuid`)[0]).toMatchObject({trigger:'manual',scope:'full',status:'running'});
  expect((await q`select paused,maintenance from app.collection_control`)[0]).toMatchObject({paused:true,maintenance:true});
  await expect(claimMethodologyProcessing(q)).rejects.toThrow('maintenance');
 });
 // Owner, 18 December 2026: a deployed change published the same day, with the site open.
 it('starts one authorized shadow publication now: site open, collection paused, the scheduled runs untouched',async()=>{
  // Today's scheduled run has already been published.
  const [day]=await q`select (clock_timestamp() at time zone 'Europe/Bucharest')::date::text d, extract(dow from clock_timestamp() at time zone 'Europe/Bucharest')::int w`;
  await q`insert into app.processing_runs(scheduled_day,scope,control_revision,before_control,status,completed_at) values(${day!.d}::date,'daily',1,'{}','ready',clock_timestamp())`;
  await q`update app.collection_control set risk_weekday=${(Number(day!.w)+3)%7}`;
  const run=await claimPublishNowProcessing(q);
  expect(run).toMatchObject({scope:'daily',mode:'shadow'});
  expect((await q`select trigger,scope,status,mode,before_control from app.processing_runs where id=${run.id}::uuid`)[0])
   .toMatchObject({trigger:'manual',scope:'daily',status:'running',mode:'shadow',before_control:{paused:false,maintenance:false}});
  expect((await q`select paused,maintenance,collection_during_maintenance from app.collection_control`)[0]).toEqual({paused:true,maintenance:false,collection_during_maintenance:false});
  expect(await publicSiteGate(q)).toBe(true);
  expect((await q`select actor_name,after from app.collection_audit where action='processing-start'`)[0]).toMatchObject({actor_name:'Publicare autorizată acum',after:{trigger:'manual',mode:'shadow',maintenance:false}});
  // Never two at once; a failure leaves the site open and collection as it was.
  await expect(claimPublishNowProcessing(q)).rejects.toThrow('unfinished publication');
  await failProcessing(q,run.id);
  expect((await q`select paused,maintenance from app.collection_control`)[0]).toEqual({paused:false,maintenance:false});
  expect(await publicSiteGate(q)).toBe(true);
  // The next day's scheduled run is claimed as usual.
  const [next]=await q`select (((clock_timestamp() at time zone 'Europe/Bucharest')::date+1+time '05:30') at time zone 'Europe/Bucharest') at`;
  expect(await claimProcessing(q,new Date(next!.at),'shadow')).not.toBeNull();
 });
 it('refuses a publication now under maintenance, and takes the scheduled scope: full after a new methodology',async()=>{
  await q`update app.collection_control set maintenance=true`;
  await expect(claimPublishNowProcessing(q)).rejects.toThrow('maintenance');
  await q`update app.collection_control set maintenance=false`;
  await q`update app.monitoring_refreshes set methodology=methodology||${JSON.stringify({flags:'rf-2026.17'})}::jsonb`;
  expect((await claimPublishNowProcessing(q)).scope).toBe('full');
 });
 it('runs full on a weekday after a new signals methodology, so the risk is rebuilt before a daily run needs it',async()=>{
  await q`update app.monitoring_refreshes set methodology=methodology||${JSON.stringify({flags:'rf-2026.17'})}::jsonb`;
  expect((await claimProcessing(q,monday))?.scope).toBe('full');
  expect((await q`select after->>'flagsChanged' changed from app.collection_audit where action='processing-start'`)[0]?.changed).toBe('true');
 });
 it('accounts for winter offset and does not repeat a local day',async()=>{
  expect(await claimProcessing(q,new Date('2026-10-25T02:59:59Z'))).toBeNull();
  const run=await claimProcessing(q,new Date('2026-10-25T03:00:00Z'));expect(run?.scope).toBe('full');
  await failProcessing(q,run!.id);
  await q`update app.collection_control set maintenance=false,paused=false`;
  expect(await claimProcessing(q,new Date('2026-10-25T04:00:00Z'))).toBeNull();
 });
 it('disabled schedule or existing maintenance prevents starting',async()=>{
  await q`update app.collection_control set processing_enabled=false`;expect(await claimProcessing(q,sunday)).toBeNull();
  await q`update app.collection_control set processing_enabled=true,maintenance=true`;expect(await claimProcessing(q,sunday)).toBeNull();
 });
 it('retains maintenance on failures and records the failing stage without retry',async()=>{
  const run=(await claimProcessing(q,monday))!;await processingStage(q,run.id,'backup');await failProcessing(q,run.id);
  expect((await q`select status,stage,error from app.processing_runs`)[0]).toMatchObject({status:'failed',stage:'backup'});
  expect((await q`select maintenance,paused from app.collection_control`)[0]).toMatchObject({maintenance:true,paused:true});
  expect(await claimProcessing(q,monday)).toBeNull();
 });
 async function backedUp(id:string){
  await q`update app.processing_runs set raw_boundary=123,stages='{"backup-verified":{"completedAt":"2026-09-28T02:01:00Z"}}',stage='normalize' where id=${id}::uuid`;
 }
 it('resumes archive collection after a backed-up failure, keeps publication closed, and retries full next day',async()=>{
  const run=(await claimProcessing(q,monday))!;await backedUp(run.id);await failProcessing(q,run.id);
  expect((await q`select maintenance,paused,collection_during_maintenance from app.collection_control`)[0]).toEqual({maintenance:true,paused:false,collection_during_maintenance:true});
  expect(await claimProcessing(q,monday)).toBeNull();
  const next=await claimProcessing(q,new Date('2026-09-29T02:00:00Z'));expect(next?.scope).toBe('full');
  expect((await q`select maintenance,paused,collection_during_maintenance from app.collection_control`)[0]).toEqual({maintenance:true,paused:true,collection_during_maintenance:false});
 });
 it.each(['manual','source','revision','busy'])('keeps collection paused for %s despite a verified backup',async why=>{
  if(why==='manual')await q`update app.collection_control set paused=true`;
  if(why==='source')await q`update app.collection_control set blocked_reason='source failure'`;
  const run=(await claimProcessing(q,monday))!;await backedUp(run.id);
  if(why==='revision')await q`update app.collection_control set revision=revision+1`;
  if(why==='busy')await q`insert into app.collection_requests(stream,worker,method,endpoint,parameters,outcome) values('da','test','GET','/fixture','{}','running')`;
  try{await failProcessing(q,run.id);
   expect((await q`select maintenance,paused,collection_during_maintenance from app.collection_control`)[0]).toEqual({maintenance:true,paused:true,collection_during_maintenance:why==='manual'||why==='source'});
  }finally{await q`delete from app.collection_requests where worker='test'`;}
 });
 async function verified(id:string){
  const [cp]=await q`insert into app.monitoring_refreshes(kind,status,completed_at) values('coordinated','ready',now()) returning id`;
  await q`update app.processing_runs set checkpoint_id=${cp!.id},search_verified='{"documents":3}' where id=${id}::uuid`;
  await processingStage(q,id,'reopen');
 }
 it('requires both checkpoint and search checks before reopening',async()=>{
  const run=(await claimProcessing(q,monday))!;
  await expect(finishProcessing(q,run.id)).rejects.toThrow('maintenance retained');
  await verified(run.id);await finishProcessing(q,run.id);
  expect((await q`select maintenance,paused from app.collection_control`)[0]).toMatchObject({maintenance:false,paused:false});
  expect((await q`select status,stages from app.processing_runs`)[0]).toMatchObject({status:'ready',stages:{reopen:expect.any(Object)}});
  expect(await claimProcessing(q,monday)).toBeNull();
 });
 it('marks a one-time repair completed only when its verified publication reopens',async()=>{
  const run=(await claimProcessing(q,sunday))!;
  await q`insert into app.data_repairs(id,scheduled_day,status,processing_run_id,applied_at)
    values('contract-money-v1','2026-09-27','applied',${run.id}::uuid,now())`;
  await expect(finishProcessing(q,run.id)).rejects.toThrow('maintenance retained');
  expect((await q`select status from app.data_repairs`)[0]?.status).toBe('applied');
  await verified(run.id);await finishProcessing(q,run.id);
  expect((await q`select status,completed_at is not null completed from app.data_repairs`)[0]).toMatchObject({status:'completed',completed:true});
 });
 it('does not override a subsequent administrator change',async()=>{
  const run=(await claimProcessing(q,monday))!;await verified(run.id);
  await q`update app.collection_control set revision=revision+1`;
  await expect(finishProcessing(q,run.id)).rejects.toThrow('operator state changed');
  expect((await q`select maintenance from app.collection_control`)[0]!.maintenance).toBe(true);
 });
 it('preserves manual pauses and independent source blocks after publication',async()=>{
  for(const state of ['paused','blocked']){
   await q`truncate app.processing_runs,app.monitoring_refreshes cascade`;
   await q`update app.collection_control set paused=${state==='paused'},maintenance=false,blocked_reason=${state==='blocked'?'source failure':null}`;
   const run=(await claimProcessing(q,monday))!;await verified(run.id);await finishProcessing(q,run.id);
   expect((await q`select paused,maintenance from app.collection_control`)[0]).toMatchObject({paused:true,maintenance:false});
  }
 });
 it('reports no next run for a disabled schedule',async()=>{
  await q`update app.collection_control set processing_enabled=false`;
  expect(await processingSchedule(q)).toEqual({next_at:null,next_risk_at:null});
 });
 it('allows an explicit full repair today without replacing the completed scheduled run',async()=>{
  const [clock]=await q`select (now() at time zone 'Europe/Bucharest')::date::text as repair_day`;
  const [old]=await q`insert into app.processing_runs(scheduled_day,scope,status,completed_at,control_revision,before_control)
    values(${clock!.repair_day}::date,'full','ready',now(),1,'{}') returning id`;
  await expect(claimRepairProcessing(q,'reference-import-v1')).rejects.toThrow('scheduled for today');
  await q`insert into app.data_repairs(id,scheduled_day) values('reference-import-v1',${clock!.repair_day}::date)`;
  const run=await claimRepairProcessing(q,'reference-import-v1');expect(run.scope).toBe('full');
  expect((await q`select status,trigger from app.processing_runs where id=${old!.id}`)[0]).toMatchObject({status:'ready',trigger:'scheduled'});
  expect((await q`select trigger from app.processing_runs where id=${run.id}`)[0]!.trigger).toBe('manual');
  await expect(claimRepairProcessing(q,'reference-import-v1')).rejects.toThrow('maintenance');
  await failProcessing(q,run.id);
  await q`update app.collection_control set maintenance=false,paused=false`;
  await q`update app.data_repairs set status='completed' where id='reference-import-v1'`;
  await expect(claimRepairProcessing(q,'reference-import-v1')).rejects.toThrow('scheduled for today');
 });
 it('recovers only the latest failed publication while its retained control is unchanged',async()=>{
  const failed=(await claimProcessing(q,monday))!;
  await expect(claimRecoveryProcessing(q,failed.id)).rejects.toThrow('latest failed');
  await failProcessing(q,failed.id);
  const [control]=await q`select revision from app.collection_control`;
  await q`update app.collection_control set revision=revision+1`;
  await expect(claimRecoveryProcessing(q,failed.id)).rejects.toThrow('Operator control changed');
  await q`update app.collection_control set revision=${control!.revision}`;
  const run=await claimRecoveryProcessing(q,failed.id);
  expect(run.scope).toBe('full');
  // The failure paused collection; the recovery restores the state from before the failed run.
  expect((await q`select trigger,before_control->>'recoveryOf' origin,before_control->>'paused' paused from app.processing_runs where id=${run.id}`)[0]).toMatchObject({trigger:'manual',origin:failed.id,paused:'false'});
  expect((await q`select status from app.processing_runs where id=${failed.id}`)[0]!.status).toBe('failed');
  expect((await q`select paused,maintenance from app.collection_control`)[0]).toMatchObject({paused:true,maintenance:true});
  // Never twice: the recovery is now the latest run, and it is running.
  await expect(claimRecoveryProcessing(q,failed.id)).rejects.toThrow('latest failed');
 });
 // Owner decision (23 October 2026): readers keep the site during drain and backup.
 it('keeps the public site open only while a run claimed on an open site drains and backs up',async()=>{
  expect(await publicSiteGate(q)).toBe(true);
  const run=(await claimProcessing(q,monday))!;
  expect((await q`select stage,before_control->'maintenance' before from app.processing_runs where id=${run.id}`)[0]).toEqual({stage:'drain',before:false});
  expect((await q`select maintenance,paused from app.collection_control`)[0]).toEqual({maintenance:true,paused:true});
  expect(await publicSiteGate(q)).toBe(true);
  await processingStage(q,run.id,'backup');expect(await publicSiteGate(q)).toBe(true);
  await processingStage(q,run.id,'backup-verified');expect(await publicSiteGate(q)).toBe(false);
  await processingStage(q,run.id,'normalize');expect(await publicSiteGate(q)).toBe(false);
  await failProcessing(q,run.id);expect(await publicSiteGate(q)).toBe(false);
  // A recovery starts on whatever the failed run left: closed from its claim.
  const recovery=await claimRecoveryProcessing(q,run.id);
  expect((await q`select stage,before_control->'maintenance' before from app.processing_runs where id=${recovery.id}`)[0]).toEqual({stage:'drain',before:true});
  expect(await publicSiteGate(q)).toBe(false);
  await processingStage(q,recovery.id,'backup');expect(await publicSiteGate(q)).toBe(false);
 });
 it('closes the drain for a control change, a failed backup, operator maintenance and the run after a failure',async()=>{
  const run=(await claimProcessing(q,monday))!;await processingStage(q,run.id,'backup');
  await q`update app.collection_control set revision=revision+1`;expect(await publicSiteGate(q)).toBe(false);
  await q`update app.collection_control set revision=revision-1`;expect(await publicSiteGate(q)).toBe(true);
  await failProcessing(q,run.id);expect(await publicSiteGate(q)).toBe(false);
  await q`truncate app.processing_runs cascade`;
  await q`update app.collection_control set maintenance=true,paused=true`;expect(await publicSiteGate(q)).toBe(false);
  await q`update app.collection_control set maintenance=false,paused=false`;
  const failed=(await claimProcessing(q,monday))!;await backedUp(failed.id);await failProcessing(q,failed.id);
  const next=(await claimProcessing(q,new Date('2026-09-29T02:00:00Z')))!;
  expect((await q`select stage,before_control->'maintenance' before from app.processing_runs where id=${next.id}`)[0]).toEqual({stage:'drain',before:true});
  expect(await publicSiteGate(q)).toBe(false);
 });
 it('opens a repair run during its backup and reopens after the verified publication',async()=>{
  const [clock]=await q`select (now() at time zone 'Europe/Bucharest')::date::text as repair_day`;
  await q`insert into app.data_repairs(id,scheduled_day) values('reference-import-v1',${clock!.repair_day}::date)`;
  const repair=await claimRepairProcessing(q,'reference-import-v1');
  await processingStage(q,repair.id,'backup');expect(await publicSiteGate(q)).toBe(true);
  await processingStage(q,repair.id,'backup-verified');expect(await publicSiteGate(q)).toBe(false);
  await verified(repair.id);expect(await publicSiteGate(q)).toBe(false);
  await finishProcessing(q,repair.id);expect(await publicSiteGate(q)).toBe(true);
 });
});
