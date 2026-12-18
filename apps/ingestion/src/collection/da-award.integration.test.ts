import {afterAll,beforeEach,describe,expect,it} from 'vitest';
import {createDb} from '@seap/db';
import {createElicitatieClient,ScrapeError} from '@seap/scraper-clients';
import {advanceRecovery} from './advance.js';
import {fetchTask,insertTasks,recoveryStep} from './runner.js';
import {task} from './plan.js';
import {DA_STRATEGY,cpvChildren} from './da-partition.js';
import {DA_AWARD_VERSION,daAwardTask} from './da-award.js';
import {DA_AWARD_BACKFILL_PRIORITY,enqueueDaAwardBackfill} from './da-award-backfill.js';
import {completeUntil} from '../normalize/coverage.js';
const url=process.env.TEST_DATABASE_URL;
if(url&&!/^seap_test_/.test(new URL(url).pathname.slice(1)))throw Error('Isolated database required');
const {sql:q}=createDb(url);
afterAll(async()=>{await q.end();});

/** A client whose transport answers in process: no source traffic. */
function fakeClient(answer:(body:Record<string,unknown>)=>unknown){
 const seen:{path:string;method:string;referer:string|null;body:Record<string,unknown>}[]=[];
 const client=createElicitatieClient({baseUrl:'https://e-licitatie.test',userAgent:'fixture',minDelayMs:0,maxRetries:0,circuitThreshold:0,transport:async(input,init)=>{
  const body=JSON.parse(String(init?.body)) as Record<string,unknown>;
  seen.push({path:new URL(String(input)).pathname,method:String(init?.method),referer:new Headers(init?.headers).get('referer'),body});
  return new Response(JSON.stringify(answer(body)),{status:200,headers:{'content-type':'application/json'}});
 }});
 return {client,seen};
}
const drain=async(fetcher:Parameters<typeof recoveryStep>[1])=>{let n=0;while(await recoveryStep(q,fetcher)){if(++n>500)throw Error('runaway');}return n;};
const day='2026-12-15',scan='2026-12-16';
const rows=(n:number,from:number,cpv:string)=>Array.from({length:n},(_,i)=>({noticeNo:`ADV${from+i}`,cpvCode:`${cpv} - Fixture`}));

describe.skipIf(!url)('award notices of direct acquisitions, raw list (isolated DB, no source traffic)',()=>{
 beforeEach(async()=>{
  await q`truncate app.collection_tasks,app.collection_batches cascade`;await q`truncate app.collection_audit`;
  await q`delete from raw.raw_documents where external_id like 'da-award-list:%'`;
  await q`update app.collection_control set paused=false,maintenance=false,blocked_reason=null,blocked_until=null,paused_streams='[]',daily_limit=null,background_lanes=0`;
  await q`insert into app.collection_batches(id,end_day,next_stream,follow_latest,da_strategy) values('fixture','2026-12-10',0,true,${DA_STRATEGY})`;
 });

 it('lists a day again from its first page when its total moves, and never stops the collection for it (17 December 2026)',async()=>{
  let calls=0;
  const {client}=fakeClient(b=>{calls++;const total=calls===1?150:151;return {total,items:b.pageIndex===0?rows(100,0,'33690000-3'):rows(total-100,100,'33141000-0'),searchTooLong:false};});
  await insertTasks(q,[daAwardTask('fixture',day,scan,10)]);
  await drain(t=>fetchTask(client,t));
  expect((await q`select blocked_reason from app.collection_control`)[0]!.blocked_reason).toBeNull();
  const tasks=await q`select status,params from app.collection_tasks order by id`;
  expect(tasks.map(t=>[t.status,t.params.page,t.params.totalRestart??0])).toEqual([['split',0,0],['split',1,0],['complete',0,1],['complete',1,1]]);
  const [audit]=await q`select after from app.collection_audit where action='list-total-restart'`;
  expect(audit!.after).toMatchObject({attempt:1});
 });

 it('leaves a day whose total never settles as that day\'s gap after the restarts, without a block',async()=>{
  let calls=0;
  const {client}=fakeClient(b=>{calls++;const total=150+calls;return {total,items:b.pageIndex===0?rows(100,0,'33690000-3'):rows(total-100,100,'33141000-0'),searchTooLong:false};});
  await insertTasks(q,[daAwardTask('fixture',day,scan,10)]);
  await drain(t=>fetchTask(client,t));
  expect((await q`select blocked_reason from app.collection_control`)[0]!.blocked_reason).toBeNull();
  const tasks=await q`select status,params,error from app.collection_tasks order by id`;
  expect(tasks.map(t=>t.status)).toEqual(['split','split','split','split','split','split','complete','failed']);
  expect(tasks.at(-1)!.params.totalRestart).toBe(3);
  expect(tasks.at(-1)!.error).toMatch(/^Totalul s-a modificat/);
 });

 it('runs a day through the runner: request, split on searchTooLong, pages, archive, no detail tasks',async()=>{
  // The whole day is too long; prefix 33 has two pages; every other prefix is empty.
  const {client,seen}=fakeClient(b=>b.cpvCodeText===null?{total:2000,items:rows(100,0,'33690000-3'),searchTooLong:true}
   :b.cpvCodeText==='33'?{total:150,items:b.pageIndex===0?rows(100,0,'33690000-3'):rows(50,100,'33141000-0'),searchTooLong:false}
   :{total:0,items:[],searchTooLong:false});
  await insertTasks(q,[daAwardTask('fixture',day,scan,10)]);
  const steps=await drain(t=>fetchTask(client,t));
  const children=cpvChildren().length;
  expect(steps).toBe(1+children+1);
  expect((await q`select blocked_reason from app.collection_control`)[0]!.blocked_reason).toBeNull();
  const tasks=await q`select kind,status,params from app.collection_tasks order by id`;
  expect(tasks.every(t=>t.kind==='da-award')).toBe(true);
  expect(tasks.map(t=>t.status).sort()).toEqual([...Array(children+1).fill('complete'),'split'].sort());
  expect((await q`select status from app.collection_batches`)[0]!.status).toBe('collected');
  expect(seen).toHaveLength(steps);
  for(const r of seen){
   expect(r).toMatchObject({path:'/api-pub/DaAwardNoticeCommon/GetDaAwardNoticeList/',method:'POST',referer:'https://e-licitatie.ro/pub/da-award-notices/list/1'});
   expect(r.body).toMatchObject({publicationDateStart:day,publicationDateEnd:day,isOnline:null,pageSize:100});
  }
  const docs=await q`select external_id,endpoint_version,payload from raw.raw_documents where external_id like 'da-award-list:%' order by id`;
  expect(docs).toHaveLength(steps);
  expect(docs.every(d=>d.endpoint_version===DA_AWARD_VERSION)).toBe(true);
  const page=docs.find(d=>d.external_id===`da-award-list:${day}:33:1`)!;
  expect(page.payload.request).toMatchObject({pageIndex:1,cpvCodeText:'33'});expect(page.payload.answer.items).toHaveLength(50);
  expect(docs.find(d=>d.external_id===`da-award-list:${day}:all:0`)!.payload.answer.searchTooLong).toBe(true);
  // A later scan of the same day with the same answers keeps one archive row per answer.
  await insertTasks(q,[daAwardTask('fixture',day,'2026-12-17',10)]);
  await drain(t=>fetchTask(client,t));
  expect((await q`select count(*)::int n from raw.raw_documents where external_id like 'da-award-list:%'`)[0]!.n).toBe(steps);
 });

 it('keeps a rejected answer or a refused day as that day\'s gap; other work continues',async()=>{
  await insertTasks(q,[daAwardTask('fixture',day,scan,10),daAwardTask('fixture','2026-12-14',scan,10),task('fixture','da','da',{from:day,to:day,daStrategy:DA_STRATEGY,daScan:scan,page:0},10)]);
  expect(await recoveryStep(q,async()=>({total:3,items:[{noticeNo:'ADV1'}]}))).toBe(true);
  expect(await recoveryStep(q,async()=>{throw new ScrapeError('Non-retryable HTTP 404','https://e-licitatie.ro/api-pub/DaAwardNoticeCommon/GetDaAwardNoticeList/',404,1);})).toBe(true);
  const failed=await q`select error from app.collection_tasks where kind='da-award' order by id`;
  expect(failed.map(r=>r.error)).toEqual(['Numărul de înregistrări nu corespunde totalului SEAP.','SEAP: lista anunțurilor de atribuire AD nu este disponibilă (HTTP 404); celelalte liste continuă.']);
  expect((await q`select blocked_reason from app.collection_control`)[0]!.blocked_reason).toBeNull();
  expect((await q`select count(*)::int n from raw.raw_documents where external_id like 'da-award-list:%'`)[0]!.n).toBe(0);
  expect(await recoveryStep(q,async t=>{expect(t.kind).toBe('da');return {total:0,items:[]};})).toBe(true);
 });

 it('adds the DA scan\'s rolling window of publication days to the nightly scope',async()=>{
  const now=new Date('2026-12-17T12:00:00Z');
  const r=await advanceRecovery(q,{now});
  expect(r).toMatchObject({endDay:'2026-12-16'});
  const da=await q`select params->>'from' d from app.collection_tasks where kind='da' order by 1`;
  const awards=await q`select params,priority from app.collection_tasks where kind='da-award' and params->'awardOnline' is null order by params->>'from'`;
  const online=await q`select params,priority from app.collection_tasks where kind='da-award' and params->>'awardOnline'='true' order by params->>'from'`;
  expect(da.map(x=>x.d)).toEqual(['2026-12-10','2026-12-11','2026-12-12','2026-12-13','2026-12-14','2026-12-15','2026-12-16']);
  // Each day twice: every notice, and the ones SEAP marks as from the catalogue.
  expect(awards.map(x=>x.params.from)).toEqual(da.map(x=>x.d));
  expect(online.map(x=>x.params.from)).toEqual(da.map(x=>x.d));
  expect([...awards,...online].every(x=>x.params.to===x.params.from&&x.params.awardScan==='2026-12-16'&&x.params.page===0&&x.priority===10)).toBe(true);
  const [audit]=await q`select after from app.collection_audit where action='recovery-scope' order by id desc limit 1`;
  expect(audit!.after.directAwardNotices).toBe(14);
  expect((await advanceRecovery(q,{now}))!.added).toBe(0);
  expect((await q`select count(*)::int n from app.collection_tasks where kind='da-award'`)[0]!.n).toBe(14);
 });

 it('does not count award-notice work in the DA coverage of a day',async()=>{
  await insertTasks(q,[{...task('fixture','da','da',{from:'2026-12-09',to:'2026-12-09',daStrategy:DA_STRATEGY,daScan:'2026-12-10',page:0},10),status:'complete'},
   {...task('fixture','da','da',{from:'2026-12-10',to:'2026-12-10',daStrategy:DA_STRATEGY,daScan:'2026-12-10',page:0},10),status:'complete'},
   {...daAwardTask('fixture','2026-12-10','2026-12-10',10),status:'failed'},daAwardTask('fixture','2026-12-09','2026-12-10',10)]);
  expect((await completeUntil(q)).da).toBe('2026-12-10');
 });

 it('queues a backfill range only on request, as background work, newest day first',async()=>{
  const now=new Date('2026-12-17T12:00:00Z');
  await expect(enqueueDaAwardBackfill(q,{from:'2026-12-10',to:'2026-12-17',now})).rejects.toThrow('closed days');
  await expect(enqueueDaAwardBackfill(q,{from:'2026-12-05',to:'2026-12-01',now})).rejects.toThrow('from ≤ to');
  const r=await enqueueDaAwardBackfill(q,{from:'2026-12-01',to:'2026-12-05',actor:'fixture',now});
  expect(r).toMatchObject({batchId:'fixture',lists:'both',days:5,queued:10,alreadyQueued:0,scan:'2026-12-17',priority:DA_AWARD_BACKFILL_PRIORITY});
  expect((await enqueueDaAwardBackfill(q,{from:'2026-12-01',to:'2026-12-05',now})).queued).toBe(0);
  expect((await enqueueDaAwardBackfill(q,{from:'2026-12-01',to:'2026-12-05',now,lists:'online'})).queued).toBe(0);
  const rows=await q`select params,priority from app.collection_tasks order by id`;
  expect(rows.map(x=>`${x.params.from}${x.params.awardOnline?':online':''}`)).toEqual(['2026-12-05','2026-12-05:online','2026-12-04','2026-12-04:online',
   '2026-12-03','2026-12-03:online','2026-12-02','2026-12-02:online','2026-12-01','2026-12-01:online']);
  expect(rows.every(x=>x.priority===DA_AWARD_BACKFILL_PRIORITY&&x.params.backfill===true&&x.params.awardScan==='2026-12-17')).toBe(true);
  expect((await q`select count(*)::int n from app.collection_audit where action='da-award-backfill'`)[0]!.n).toBe(3);
  // Background lanes off: nothing is claimed.
  expect(await recoveryStep(q,async()=>{throw Error('Must not reach source');})).toBe(false);
  expect((await q`select count(*)::int n from app.collection_tasks where status='pending'`)[0]!.n).toBe(10);
  await q`update app.collection_control set background_lanes=1`;
  const seen:string[]=[];
  for(let i=0;i<2;i++)expect(await recoveryStep(q,async t=>{expect(t.params.from).toBe('2026-12-05');seen.push(t.params.awardOnline?'online':'all');return {total:0,items:[]};},'0')).toBe(true);
  expect(seen.sort()).toEqual(['all','online']);
  const docs=await q`select external_id,payload->'request'->'isOnline' online from raw.raw_documents where external_id like 'da-award-list:2026-12-05:%' order by 1`;
  expect(docs.map(d=>[d.external_id,d.online])).toEqual([['da-award-list:2026-12-05:all:0',null],['da-award-list:2026-12-05:online:all:0',true]]);
 });

 it('queues only the catalogue-notice lists of past days on request',async()=>{
  const now=new Date('2026-12-17T12:00:00Z');
  const r=await enqueueDaAwardBackfill(q,{from:'2026-12-01',to:'2026-12-02',now,lists:'online'});
  expect(r).toMatchObject({lists:'online',days:2,queued:2,alreadyQueued:0});
  const rows=await q`select params from app.collection_tasks order by id`;
  expect(rows.map(x=>[x.params.from,x.params.awardOnline,x.params.backfill])).toEqual([['2026-12-02',true,true],['2026-12-01',true,true]]);
 });
});
