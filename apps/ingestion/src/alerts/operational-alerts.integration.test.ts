import {afterAll,beforeEach,describe,expect,it} from 'vitest';
import {createDb} from '@seap/db';
import {deliverOperationalAlerts,type SendAlert} from './operational-alerts.js';
const url=process.env.TEST_DATABASE_URL;
if(url&&!/^seap_test_[a-z0-9_]+$/.test(new URL(url).pathname.slice(1)))throw Error('Dedicated test database required');
const connection=url?createDb(url):null;afterAll(async()=>{await connection?.sql.end();});
const origin='https://example.invalid';
// A moment of the given Romanian hour, today or `days` later: the summary's hour and day are Romania's.
const hourOf=(d:Date)=>Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Bucharest',hour:'2-digit',hourCycle:'h23'}).format(d));
const at=(hour:number,days=0)=>{const d=new Date(Date.now()+days*86_400_000);return {now:new Date(d.getTime()+(hour-hourOf(d))*3_600_000)};};
describe.skipIf(!connection)('operational alerts',()=>{
 beforeEach(async()=>{
  const q=connection!.sql;
  await q`truncate app.operational_alerts,app.processing_runs,app.collection_audit,core.quarantine,app.collection_requests`;
  await q`delete from auth.users where id like 'alert-fixture-%'`;
  await q`update app.collection_control set blocked_reason=null,paused=false,maintenance=false,paused_streams='[]' where id=1`;
  await q`insert into app.document_collection_control(id,enabled) values(1,false) on conflict(id) do update set enabled=false,heartbeat_at=null`;
 });
 it('mails each incident once to verified admins and reopens a cleared collection stop',async()=>{
  const q=connection!.sql,sent:Parameters<SendAlert>[0][]=[];
  const send:SendAlert=async m=>{sent.push(m);};
  await q`insert into auth.users(id,name,email,email_verified,role,banned) values
   ('alert-fixture-1','Admin','admin@example.invalid',true,'admin',false),
   ('alert-fixture-2','Neconfirmat','pending@example.invalid',false,'admin',false),
   ('alert-fixture-3','Watchdog','watch@example.invalid',true,'watchdog',false)`;
  await q`insert into app.processing_runs(scheduled_day,scope,status,stage,control_revision,before_control,completed_at,error)
   values('2026-10-14','daily','failed','identity-repair',1,'{}',now()-interval '1 hour','x'),
         ('2026-09-01','daily','failed','normalize',1,'{}',now()-interval '30 days','x')`;
  await q`insert into app.processing_runs(scheduled_day,trigger,scope,stage,control_revision,before_control,heartbeat_at)
   values('2026-10-13','manual','full','marts',1,'{}',now()-interval '20 minutes')`;
  await q`insert into app.collection_audit(actor_id,actor_name,action,before,after)
   values('system:stream-circuit','Sistem','stream-auto-paused','{}','{"stream":"documents","reason":"3 proxy-uri"}')`;
  await q`update app.collection_control set blocked_reason='Eroare de transport.' where id=1`;

  await q`insert into app.processing_runs(scheduled_day,scope,mode,status,stage,control_revision,before_control,completed_at,error)
   values('2026-10-12','daily','shadow','failed','validation',1,'{}',now()-interval '2 hours','x')`;
  // What is broken is mailed at once, at any hour; the paused stream stopped nothing and waits for the summary.
  expect(await deliverOperationalAlerts(q,send,origin,undefined,at(4))).toBe(4);
  expect(sent.map(m=>m.to)).toEqual(Array(4).fill(['admin@example.invalid']));
  const subjects=sent.map(m=>m.subject).join('\n');
  for(const expected of ['2026-10-14','2026-10-13','2026-10-12','Colectarea'])expect(subjects).toContain(expected);
  expect(subjects).not.toContain('„documents”');
  expect(sent.some(m=>m.subject.includes('2026-09-01'))).toBe(false);
  expect(sent.find(m=>m.subject.includes('2026-10-14'))!.text).toContain(`${origin}/admin/procesare`);
  // A run built beside the open site did not close it.
  expect(sent.find(m=>m.subject.includes('2026-10-14'))!.subject).toContain('în mentenanță');
  expect(sent.find(m=>m.subject.includes('2026-10-12'))!.subject).toContain('pe publicarea precedentă');
  // Nothing new: no repeated mail while the same incidents persist.
  expect(await deliverOperationalAlerts(q,send,origin,undefined,at(4))).toBe(0);
  expect(sent).toHaveLength(4);
  // The summary leaves from the morning on, once: to the configured address alone when one is set.
  expect(await deliverOperationalAlerts(q,send,origin,undefined,{...at(10),recipients:' owner@example.invalid , not-an-address'})).toBe(1);
  expect(sent.at(-1)).toMatchObject({to:['owner@example.invalid'],subject:'Rezumatul zilei: 1 notificare'});
  expect(sent.at(-1)!.text).toContain('Fluxuri puse automat pe pauză (1)\n— Fluxul „documents” a fost pus automat pe pauză\n  Motiv: 3 proxy-uri');
  expect(await deliverOperationalAlerts(q,send,origin,undefined,at(10))).toBe(0);
  expect(sent).toHaveLength(5);
  // A cleared stop closes its incident; the next stop is a new one.
  await q`update app.collection_control set blocked_reason=null where id=1`;
  await deliverOperationalAlerts(q,send,origin);
  await q`update app.collection_control set blocked_reason='Răspuns 429.' where id=1`;
  expect(await deliverOperationalAlerts(q,send,origin)).toBe(1);
  expect(sent.at(-1)!.text).toContain('Răspuns 429.');
  expect((await q`select count(*)::int n from app.operational_alerts where kind='collection-blocked' and resolved_at is not null`)[0]!.n).toBe(1);
 });
 it('announces problems isolated from a publication once each',async()=>{
  const q=connection!.sql,sent:Parameters<SendAlert>[0][]=[];
  await q`insert into auth.users(id,name,email,email_verified,role) values('alert-fixture-1','Admin','admin@example.invalid',true,'admin')`;
  await q`insert into app.collection_audit(actor_id,actor_name,action,before,after)
   values('system:processor','Sistem','identity-revoked','{}','{"candidateId":"0ce439b5","reason":"missing_amendment_evidence","contracts":["1","2"]}')`;
  // A record retried on two runs is one incident; an old unretried one is none.
  await q`insert into core.quarantine(raw_id,endpoint_version,zod_error,created_at) values
   (19772953,'award-contracts:v1','conflict',now()-interval '2 hours'),(19772953,'award-contracts:v1','conflict',now()),
   (100,'award-list:v1','old',now()-interval '3 days')`;
  await q`insert into core.quarantine(raw_id,endpoint_version,zod_error,retry_required) values(101,'award-list:v1','historical',false)`;
  const send:SendAlert=async m=>{sent.push(m);};
  // Publication went on without them: no mail of their own, one summary in the morning.
  expect(await deliverOperationalAlerts(q,send,origin,undefined,at(4))).toBe(0);
  expect(await deliverOperationalAlerts(q,send,origin,undefined,at(10))).toBe(1);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.subject).toBe('Rezumatul zilei: 2 notificări');
  expect(sent[0]!.text).toContain('Grupuri de publicări excluse din totaluri (1)\n— Un grup de publicări a fost exclus din totaluri — de verificat\n  Grup: 0ce439b5\n  Motiv: missing_amendment_evidence');
  expect(sent[0]!.text).toContain('19772953 (award-contracts:v1)');
  expect(sent[0]!.text).toContain(`${origin}/admin/procesare`);
  expect((await q`select count(*)::int n from app.operational_alerts where status='sent' and recipients=1`)[0]!.n).toBe(2);
  expect(await deliverOperationalAlerts(q,send,origin,undefined,at(10))).toBe(0);
  // What comes later the same day waits for the next morning's summary.
  await q`insert into app.collection_audit(actor_id,actor_name,action,before,after)
   values('system:processor','Sistem','identity-revoked','{}','{"candidateId":"77aa","reason":"ambiguous_version_order","contracts":["3","4","5"]}')`;
  expect(await deliverOperationalAlerts(q,send,origin,undefined,at(15))).toBe(0);
  expect(await deliverOperationalAlerts(q,send,origin,undefined,at(4,1))).toBe(0);
  expect(await deliverOperationalAlerts(q,send,origin,undefined,at(9,1))).toBe(1);
  expect(sent[1]).toMatchObject({subject:'Rezumatul zilei: 1 notificare'});
  expect(sent[1]!.text).toContain('Grup: 77aa');
  // A summary that could not leave is tried again, and stops after the same bounded attempts.
  await q`insert into app.collection_audit(actor_id,actor_name,action,before,after)
   values('system:processor','Sistem','identity-revoked','{}','{"candidateId":"88bb","reason":"x","contracts":["6","7"]}')`;
  const logs:string[]=[];
  for(let i=0;i<7;i++)expect(await deliverOperationalAlerts(q,async()=>{throw Error('smtp down');},origin,m=>logs.push(m),at(9,2))).toBe(0);
  expect((await q`select status,attempts from app.operational_alerts where key like 'identity-revoked:%' order by detected_at desc,key desc limit 1`)[0]).toMatchObject({status:'failed',attempts:5});
  expect(logs[0]).toContain('summary of 1 not delivered');
 });
 it('warns only when the collector makes no request for a day, reminds daily and closes once it resumes',async()=>{
  const q=connection!.sql,sent:Parameters<SendAlert>[0][]=[];
  const send:SendAlert=async m=>{sent.push(m);};
  await q`insert into auth.users(id,name,email,email_verified,role) values('alert-fixture-1','Admin','admin@example.invalid',true,'admin')`;
  const request=(stream:string,outcome:string,hoursAgo:number)=>q`insert into app.collection_requests(stream,worker,method,endpoint,outcome,started_at)
   values(${stream},'fixture','GET','fixture',${outcome},now()-make_interval(hours=>${hoursAgo}))`;
  // Hours without anything new are not a stopped collector: a failed TED poll 2 hours ago is a request.
  await request('awards','success',30);await request('ted','failed',2);
  expect(await deliverOperationalAlerts(q,send,origin)).toBe(0);
  // 27 hours without any request: the collector is not running.
  await q`truncate app.collection_requests`;
  await request('awards','success',27);await request('ted','failed',27);
  expect(await deliverOperationalAlerts(q,send,origin)).toBe(1);
  expect(sent[0]!.subject).toBe('Colectorul nu a mai făcut nicio cerere de 27 ore');
  expect(sent[0]!.text).toContain('colectorul nu rulează');
  expect(await deliverOperationalAlerts(q,send,origin)).toBe(0);
  // A day later, one reminder.
  await q`truncate app.collection_requests`;await request('ted','failed',49);
  expect(await deliverOperationalAlerts(q,send,origin)).toBe(1);
  expect(sent[1]!.subject).toBe('Reamintire: colectorul nu a mai făcut nicio cerere de 49 ore');
  // The owner's pause, a block (its own mail) and a publication's maintenance are not a stopped collector.
  await q`update app.collection_control set paused=true where id=1`;
  expect(await deliverOperationalAlerts(q,send,origin)).toBe(0);
  expect((await q`select count(*)::int n from app.operational_alerts where kind='collection-idle' and resolved_at is null`)[0]!.n).toBe(0);
  await q`update app.collection_control set paused=false,maintenance=true where id=1`;
  expect(await deliverOperationalAlerts(q,send,origin)).toBe(0);
  // A reopening restarts the clock.
  await q`update app.collection_control set maintenance=false where id=1`;
  await q`insert into app.processing_runs(scheduled_day,scope,status,stage,control_revision,before_control,completed_at)
   values('2026-10-19','daily','ready','complete',1,'{}',now()-interval '1 hour')`;
  expect(await deliverOperationalAlerts(q,send,origin)).toBe(0);
  expect(sent).toHaveLength(2);
 });
 it('warns once when the document worker stops giving a sign, and closes the incident when it comes back',async()=>{
  const q=connection!.sql,sent:Parameters<SendAlert>[0][]=[];
  const send:SendAlert=async m=>{sent.push(m);};
  await q`insert into auth.users(id,name,email,email_verified,role) values('alert-fixture-1','Admin','admin@example.invalid',true,'admin')`;
  const beat=(minutesAgo:number)=>q`update app.document_collection_control set heartbeat_at=now()-make_interval(mins=>${minutesAgo}) where id=1`;
  const open=async()=>(await q`select count(*)::int n from app.operational_alerts where kind='documents-stalled' and resolved_at is null`)[0]!.n;
  // Switched off, a silent worker is what was asked for.
  await beat(600);
  expect(await deliverOperationalAlerts(q,send,origin)).toBe(0);
  // Switched on: a restart's few minutes are not an incident, seven silent minutes are.
  await q`update app.document_collection_control set enabled=true where id=1`;
  await beat(3);
  expect(await deliverOperationalAlerts(q,send,origin)).toBe(0);
  await beat(7);
  expect(await deliverOperationalAlerts(q,send,origin)).toBe(1);
  expect(sent[0]!.subject).toBe('Procesul de documente nu mai dă niciun semn de 6 minute');
  expect(sent[0]!.text).toContain(`${origin}/admin/fisiere`);
  // The same silence is one message, however long it lasts.
  expect(await deliverOperationalAlerts(q,send,origin)).toBe(0);
  expect(await open()).toBe(1);
  // Maintenance stops the worker on purpose: nothing new, nothing closed.
  await q`update app.collection_control set maintenance=true where id=1`;
  expect(await deliverOperationalAlerts(q,send,origin)).toBe(0);
  expect(await open()).toBe(1);
  await q`update app.collection_control set maintenance=false where id=1`;
  // The worker is back: the incident closes, and the next silence is a new one.
  await beat(0);
  expect(await deliverOperationalAlerts(q,send,origin)).toBe(0);
  expect(await open()).toBe(0);
  await beat(20);
  expect(await deliverOperationalAlerts(q,send,origin)).toBe(1);
  expect(sent).toHaveLength(2);
 });
 it('retries a failed delivery a bounded number of times and never throws',async()=>{
  const q=connection!.sql,logs:string[]=[];
  await q`insert into auth.users(id,name,email,email_verified,role) values('alert-fixture-1','Admin','admin@example.invalid',true,'admin')`;
  await q`update app.collection_control set blocked_reason='Eroare de transport.' where id=1`;
  const failing:SendAlert=async()=>{throw Error('smtp down');};
  for(let i=0;i<7;i++)expect(await deliverOperationalAlerts(q,failing,origin,m=>logs.push(m))).toBe(0);
  const [row]=await q`select status,attempts,error from app.operational_alerts`;
  expect(row).toMatchObject({status:'failed',attempts:5,error:'smtp down'});
  // Unconfigured SMTP keeps the incident pending without consuming attempts.
  await q`truncate app.operational_alerts`;
  expect(await deliverOperationalAlerts(q,null,origin,m=>logs.push(m))).toBe(0);
  expect((await q`select attempts from app.operational_alerts`)[0]!.attempts).toBe(0);
  expect(logs.at(-1)).toContain('SMTP is not configured');
 });
});
