import {afterAll,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import {createDb} from '@seap/db';
import {insertTasks,recoveryStep} from './runner.js';
import {task,type Task} from './plan.js';
import {advanceAndRelist,relistFailedNoticeDays,relistNoticeDay} from './notice-relist.js';

/*
 * A notice day listed again from its first page, on real PostgreSQL (owner, 22 December 2026): the nightly step, the
 * operator's command and the collector reading the new listing. Fictive notices in a dedicated seap_test_* database; no
 * source traffic.
 */
const url=process.env['TEST_DATABASE_URL'];
if(url&&!/^seap_test_/.test(new URL(url).pathname.slice(1)))throw Error('Isolated test DB required');
const {sql:q}=createDb(url);
const PROXY='Cerere prin proxy eșuată; celelalte proxy-uri continuă.';
const MOVED='Totalul s-a modificat în timpul paginării; necesită reverificare.';
const END='2026-12-21';
const list=(stream:'awards'|'tenders',day:string,extra:Partial<Task['params']>={})=>task('fixture',stream,'list',{from:day,to:day,page:0,...extra});
const failed=(t:Task,error:string):Task=>({...t,status:'failed',error});
const row=(id:number,day:string)=>({caNoticeId:id,noticeId:id+1000,noticeNo:`CAN${id}`,sysNoticeTypeId:3,sysNoticeVersionId:2,noticeStateDate:`${day}T12:00:00+02:00`});
const lists=()=>q`select key,partition,status,error,params,result from app.collection_tasks where kind='list' order by id`;

describe.skipIf(!url)('a notice day listed again (isolated DB, no source traffic)',()=>{
 beforeAll(async()=>{await q`insert into app.collection_control(id) values(1) on conflict do nothing`;});
 beforeEach(async()=>{
  await q`truncate app.collection_tasks,app.collection_batches cascade`;await q`truncate app.collection_requests`;
  await q`delete from raw.raw_documents where external_id like 'award:9977%'`;await q`delete from app.collection_audit where action='notice-relist'`;
  await q`delete from app.processing_runs where scheduled_day='2026-12-22'`;
  await q`update app.collection_control set paused=false,maintenance=false,collection_during_maintenance=false,blocked_reason=null,blocked_until=null,paused_streams='[]',daily_limit=null,background_lanes=0`;
  await q`insert into app.collection_batches(id,end_day,next_stream,status) values('fixture',${END},0,'collecting')`;
 });
 afterAll(async()=>{await q`delete from app.processing_runs where scheduled_day='2026-12-22'`;await q.end();});

 it('lists the day again from page 0, keeps what the notices already have and adds only what was never listed',async()=>{
  const day='2026-12-16',items=Array.from({length:150},(_,i)=>row(99770000+i,day));
  // The first listing: 100 of 150 read, then the second page failed (16 December 2026).
  await insertTasks(q,[list('awards',day)]);
  expect(await recoveryStep(q,async()=>({total:150,items:items.slice(0,100)}))).toBe(true);
  await q`update app.collection_tasks set status='failed',error=${MOVED},finished_at=now() where kind='list' and params->>'page'='1'`;
  await q`update app.collection_tasks set status='complete',result='{"detail":true}' where kind in ('detail','contracts')`;
  const before=await q`select id,status,result from app.collection_tasks where kind in ('detail','contracts') order by id`;
  expect(before).toHaveLength(200);

  expect(await relistFailedNoticeDays(q,END)).toEqual({relisted:[{stream:'awards',day,key:`awards:list::${day}:${day}:relist:${END}:0`}],left:[]});
  const queued=await lists();
  expect(queued.map(r=>[r.params.page,r.status,r.params.relist??null])).toEqual([[0,'complete',null],[1,'split',null],[0,'pending',END]]);
  // The replaced task keeps its error and names its replacement.
  expect(queued[1]).toMatchObject({error:MOVED,result:{supersededBy:queued[2]!.key,previousStatus:'failed'}});
  const [audit]=await q`select actor_id,before,after from app.collection_audit where action='notice-relist'`;
  expect(audit).toMatchObject({actor_id:'system:collector',before:{batchId:'fixture',tasks:[{key:queued[1]!.key,error:MOVED}]},after:{replacement:queued[2]!.key,stream:'awards',day,label:END,reason:'nightly'}});

  // The collector reads the new listing: both pages, in its own partition.
  const seen:number[]=[];
  const fetcher=async(t:Task)=>{expect(t.kind).toBe('list');expect(t.params.relist).toBe(END);seen.push(t.params.page);return {total:150,items:items.slice(t.params.page*100,t.params.page*100+100)};};
  expect(await recoveryStep(q,fetcher)).toBe(true);expect(await recoveryStep(q,fetcher)).toBe(true);
  expect(seen).toEqual([0,1]);
  const done=(await lists()).filter(r=>r.params.relist);
  expect(done.map(r=>[r.status,r.result.total,r.result.ids.length])).toEqual([['complete',150,100],['complete',150,50]]);
  // The 100 notices already listed were archived before (no second copy) and keep their tasks untouched.
  expect(done[0]!.result).toMatchObject({archived:0,duplicates:100});
  expect(done[1]!.result).toMatchObject({archived:50,duplicates:0});
  expect(await q`select id,status,result from app.collection_tasks where id=any(${before.map(r=>r.id)}::bigint[]) order by id`).toEqual(before);
  // The 50 never listed get their detail and contract tasks.
  const added=await q`select kind,count(*)::int n,min((params->>'noticeId')::int) low,max((params->>'noticeId')::int) high from app.collection_tasks
   where kind in ('detail','contracts') and status='pending' group by kind order by kind`;
  expect(added).toEqual([{kind:'contracts',n:50,low:99770100,high:99770149},{kind:'detail',n:50,low:99770100,high:99770149}]);
  expect((await q`select count(distinct external_id)::int n from raw.raw_documents where external_id like 'award:9977%' and endpoint_version='award-list:v1'`)[0]!.n).toBe(150);
  expect((await q`select blocked_reason from app.collection_control`)[0]!.blocked_reason).toBeNull();
  // Nothing failed is left: the next night finds nothing to do.
  expect(await relistFailedNoticeDays(q,END)).toEqual({relisted:[],left:[]});
 });

 it('takes, each night, only the failed lists of the last seven days that failed in a known passing way',async()=>{
  await insertTasks(q,[
   failed(list('awards','2026-12-14'),PROXY),                               // seven days back: taken
   failed(list('awards','2026-12-13'),PROXY),                               // eight days back: the operator's
   failed(list('tenders','2026-12-20'),'Structură de listă SEAP nevalidă.'), // a rejected answer: left
   failed(list('tenders','2026-12-19'),MOVED),                              // taken
   failed(list('tenders','2026-12-19',{totalRestart:3}),MOVED),             // the same day, a second failed task
   failed(list('awards','2026-12-18',{inventoryOnly:true}),PROXY),          // an inventory is no collection
   failed(task('fixture','awards','detail',{noticeId:99770001,page:0,noticeType:3,noticeVersion:2}),PROXY),
   failed(task('fixture','awards','list',{from:'2026-12-17',to:'2026-12-17',page:0},60),PROXY), // background work
   {...list('awards','2026-12-15'),status:'complete'},
  ]);
  const r=await relistFailedNoticeDays(q,END);
  expect(r.relisted.map(x=>`${x.stream}:${x.day}`)).toEqual(['awards:2026-12-14','tenders:2026-12-19']);
  expect(r.left).toEqual([{stream:'tenders',day:'2026-12-20',error:'Structură de listă SEAP nevalidă.'}]);
  const state=Object.fromEntries((await q`select key,status from app.collection_tasks`).map(x=>[x.key,x.status]));
  expect(state).toMatchObject({
   'awards:list::2026-12-14:2026-12-14:0':'split','awards:list::2026-12-14:2026-12-14:relist:2026-12-21:0':'pending',
   'awards:list::2026-12-13:2026-12-13:0':'failed','tenders:list::2026-12-20:2026-12-20:0':'failed',
   'tenders:list::2026-12-19:2026-12-19:0':'split','tenders:list::2026-12-19:2026-12-19:restart:3:0':'split','tenders:list::2026-12-19:2026-12-19:relist:2026-12-21:0':'pending',
   'awards:list::2026-12-18:2026-12-18:inventory:0':'failed','awards:list::2026-12-17:2026-12-17:0':'failed','awards:list::2026-12-15:2026-12-15:0':'complete',
  });
  expect(Object.keys(state)).toHaveLength(11);
  expect((await q`select count(*)::int n from app.collection_audit where action='notice-relist'`)[0]!.n).toBe(2);
  // The same night again: nothing new.
  expect((await relistFailedNoticeDays(q,END)).relisted).toEqual([]);
  expect((await q`select count(*)::int n from app.collection_tasks`)[0]!.n).toBe(11);
 });

 it('orders a listing that failed again once per night, until the day leaves the window',async()=>{
  const day='2026-12-16',key=(label:string)=>`awards:list::${day}:${day}:relist:${label}:0`;
  await insertTasks(q,[failed(list('awards',day),PROXY)]);
  expect((await relistFailedNoticeDays(q,END)).relisted).toHaveLength(1);
  // The new listing fails the same night: it waits for the next one.
  await q`update app.collection_tasks set status='failed',error=${PROXY} where key=${key(END)}`;
  expect(await relistFailedNoticeDays(q,END)).toEqual({relisted:[],left:[]});
  expect((await q`select status from app.collection_tasks where key=${key(END)}`)[0]!.status).toBe('failed');
  await q`update app.collection_batches set end_day='2026-12-22'`;
  expect((await relistFailedNoticeDays(q,'2026-12-22')).relisted).toEqual([{stream:'awards',day,key:key('2026-12-22')}]);
  expect((await q`select status,result from app.collection_tasks where key=${key(END)}`)[0]).toMatchObject({status:'split',result:{supersededBy:key('2026-12-22')}});
  // Eight nights after the day, it is no longer taken.
  await q`update app.collection_tasks set status='failed',error=${PROXY} where key=${key('2026-12-22')}`;
  await q`update app.collection_batches set end_day='2026-12-24'`;
  expect(await relistFailedNoticeDays(q,'2026-12-24')).toEqual({relisted:[],left:[]});
 });

 it('does nothing when the batch is not collecting or is not at the night it was called for',async()=>{
  await insertTasks(q,[failed(list('awards','2026-12-16'),PROXY)]);
  expect(await relistFailedNoticeDays(q,'2026-12-20')).toEqual({relisted:[],left:[]});
  await q`update app.collection_batches set status='incomplete'`;
  expect(await relistFailedNoticeDays(q,END)).toEqual({relisted:[],left:[]});
  expect((await lists()).map(r=>r.status)).toEqual(['failed']);
  await expect(relistFailedNoticeDays(q,'21 dec')).rejects.toThrow();
 });

 it('runs after the nightly advance and never stops it',async()=>{
  await q`update app.collection_batches set follow_latest=true`;
  await insertTasks(q,[failed(list('awards','2026-12-16'),PROXY)]);
  // 23 December, 02:00 in Bucharest: the closed day is the 22nd.
  const now=new Date('2026-12-23T00:00:00Z');
  const log=vi.spyOn(console,'log').mockImplementation(()=>{});
  try{
   expect(await advanceAndRelist(q,{now})).toMatchObject({from:'2026-12-22',endDay:'2026-12-22'});
   expect(log.mock.calls.map(c=>JSON.parse(String(c[0]))).filter(e=>e.event==='notice-relist')).toEqual([{event:'notice-relist',relisted:[{stream:'awards',day:'2026-12-16',key:'awards:list::2026-12-16:2026-12-16:relist:2026-12-22:0'}],left:[],networkRequests:0}]);
  }finally{log.mockRestore();}
  expect((await lists()).filter(r=>r.params.from==='2026-12-16').map(r=>[r.status,r.params.relist??null])).toEqual([['split',null],['pending','2026-12-22']]);
  // The same minute again: the day did not move, nothing is ordered.
  const count=(await q`select count(*)::int n from app.collection_tasks`)[0]!.n;
  expect(await advanceAndRelist(q,{now})).toMatchObject({added:0});
  expect((await q`select count(*)::int n from app.collection_tasks`)[0]!.n).toBe(count);
 });

 it('keeps the new day when the second step fails',async()=>{
  await q`update app.collection_batches set follow_latest=true`;
  await insertTasks(q,[failed(list('awards','2026-12-16'),PROXY)]);
  await q`alter table app.collection_tasks add constraint test_relist_refused check(not (params ? 'relist'))`;
  const error=vi.spyOn(console,'error').mockImplementation(()=>{});
  try{
   expect(await advanceAndRelist(q,{now:new Date('2026-12-23T00:00:00Z')})).toMatchObject({from:'2026-12-22',endDay:'2026-12-22'});
   expect(error.mock.calls.map(c=>JSON.parse(String(c[0])).event)).toEqual(['notice-relist-failed']);
  }finally{error.mockRestore();await q`alter table app.collection_tasks drop constraint test_relist_refused`;}
  expect((await q`select end_day from app.collection_batches`)[0]!.end_day).toBe('2026-12-22');
  expect((await q`select count(*)::int n from app.collection_tasks where kind='list' and params->>'from'='2026-12-22'`)[0]!.n).toBe(2);
  // The failed list is as it was, for the next night.
  expect((await lists()).filter(r=>r.params.from==='2026-12-16').map(r=>r.status)).toEqual(['failed']);
  expect((await q`select count(*)::int n from app.collection_audit where action='notice-relist'`)[0]!.n).toBe(0);
 });

 describe('the operator command',()=>{
  const now=new Date('2026-12-22T12:30:00Z'); // 14:30 in Bucharest
  const order=(day:string,stream='awards',at=now)=>relistNoticeDay(q,{stream,day,actor:'test',now:at});
  it('orders a day whatever stopped it, older than the nightly window too',async()=>{
   const day='2026-12-10';
   await insertTasks(q,[failed(list('awards',day),'Structură de listă SEAP nevalidă.')]);
   const key=`awards:list::${day}:${day}:relist:2026-12-22T14:0`;
   expect(await order(day)).toEqual({batchId:'fixture',stream:'awards',day,queued:key,replaced:[`awards:list::${day}:${day}:0`],listedBefore:0});
   expect((await lists()).map(r=>[r.status,r.params.relist??null])).toEqual([['split',null],['pending','2026-12-22T14']]);
   const [audit]=await q`select actor_id,actor_name,after from app.collection_audit where action='notice-relist'`;
   expect(audit).toMatchObject({actor_id:'system:notice-relist',after:{replacement:key,label:'2026-12-22T14',reason:'operator'}});
   expect(String(audit!.actor_name)).toContain('(test)');
   // Queued: a second order waits for it.
   await expect(order(day)).rejects.toThrow(/already queued or running/);
   // Failed again: not twice in an hour, but the next hour.
   await q`update app.collection_tasks set status='failed',error=${PROXY} where key=${key}`;
   await expect(order(day)).rejects.toThrow(/already ordered again this hour/);
   expect((await q`select status from app.collection_tasks where key=${key}`)[0]!.status).toBe('failed');
   expect((await order(day,'awards',new Date('2026-12-22T13:05:00Z'))).queued).toBe(`awards:list::${day}:${day}:relist:2026-12-22T15:0`);
   expect((await q`select status from app.collection_tasks where key=${key}`)[0]!.status).toBe('split');
  });
  it('orders a day read only in part and reports how much of it was listed',async()=>{
   const day='2026-12-16';
   await insertTasks(q,[list('awards',day)]);
   await recoveryStep(q,async()=>({total:150,items:Array.from({length:100},(_,i)=>row(99770000+i,day))}));
   await q`update app.collection_tasks set status='failed',error=${MOVED} where kind='list' and params->>'page'='1'`;
   expect(await order(day)).toMatchObject({replaced:[`awards:list::${day}:${day}:1`],listedBefore:100});
   expect((await lists()).map(r=>r.status)).toEqual(['complete','split','pending']);
  });
  it('refuses a complete day, a day never listed, an open day, a wrong stream or day, and a running processing',async()=>{
   const day='2026-12-16';
   await insertTasks(q,[list('awards',day)]);
   await recoveryStep(q,async()=>({total:2,items:[row(99770000,day),row(99770001,day)]}));
   await expect(order(day)).rejects.toThrow(/is complete \(2 notices\)/);
   // An empty day is complete too.
   await insertTasks(q,[{...list('tenders',day),status:'complete'}]);
   await q`update app.collection_tasks set result='{"total":0,"ids":[],"identities":[]}' where stream='tenders'`;
   await expect(order(day,'tenders')).rejects.toThrow(/is complete \(0 notices\)/);
   await expect(order('2026-12-15')).rejects.toThrow(/No awards list of 2026-12-15/);
   await expect(order('2026-12-22')).rejects.toThrow(/not a closed day/);
   await expect(order(day,'da')).rejects.toThrow(/--stream/);
   await expect(order('16.12.2026')).rejects.toThrow(/--day/);
   await expect(order('2026-02-30')).rejects.toThrow(/--day/);
   await insertTasks(q,[failed(list('awards','2026-12-10'),PROXY)]);
   await q`insert into app.processing_runs(scheduled_day,trigger,scope,control_revision,before_control) values('2026-12-22','manual','daily',1,'{}')`;
   await expect(order('2026-12-10')).rejects.toThrow(/processing run is running/);
   expect((await q`select count(*)::int n from app.collection_tasks where params ? 'relist'`)[0]!.n).toBe(0);
   expect((await q`select count(*)::int n from app.collection_audit where action='notice-relist'`)[0]!.n).toBe(0);
  });
  it('reopens a closed batch, so the collector claims the new listing',async()=>{
   const day='2026-12-10';
   await insertTasks(q,[failed(list('awards',day),PROXY)]);
   const never=async()=>{throw Error('no claim expected');};
   // Nothing pending: the collector closes the batch with its gap.
   expect(await recoveryStep(q,never)).toBe(false);
   expect((await q`select status from app.collection_batches`)[0]!.status).toBe('incomplete');
   await order(day);
   expect((await q`select status from app.collection_batches`)[0]!.status).toBe('collecting');
   const seen:Task['params'][]=[];
   expect(await recoveryStep(q,async t=>{seen.push(t.params);return {total:0,items:[]};})).toBe(true);
   expect(seen).toEqual([{from:day,to:day,page:0,relist:'2026-12-22T14'}]);
   expect((await lists()).map(r=>r.status)).toEqual(['split','complete']);
   // Nothing failed is left: the batch closes clean.
   expect(await recoveryStep(q,never)).toBe(false);
   expect((await q`select status from app.collection_batches`)[0]!.status).toBe('collected');
  });
 });
});
