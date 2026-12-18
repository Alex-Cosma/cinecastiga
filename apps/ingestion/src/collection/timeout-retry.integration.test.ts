import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterAll,afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {createDb,runCollectionRequest,CollectionSuspendedError,CollectionTransportError,registerSeapProxies} from '@seap/db';
import {insertTasks,recoveryStep,recoverInterrupted} from './runner.js';
import {task,type Task} from './plan.js';
const url=process.env.TEST_DATABASE_URL;
if(url&&!/^seap_test_/.test(new URL(url).pathname.slice(1)))throw Error('Isolated DB required');
const {sql:q}=createDb(url);
afterAll(async()=>{await q.end();});
describe.skipIf(!url)('durable timeout retries (real PG, no network)',()=>{
 beforeEach(async()=>{
  await q`update app.collection_proxy_control set enabled=false`;
  await q`truncate app.collection_tasks,app.collection_batches cascade`;await q`truncate app.collection_requests`;
  await q`insert into app.collection_control(id) values(1) on conflict do nothing`;
  await q`update app.collection_control set paused=false,maintenance=false,blocked_reason=null,blocked_until=null,paused_streams='[]',daily_limit=null,next_allowed_at=null,min_seconds=1,max_seconds=1`;
  await q`insert into app.collection_batches(id,end_day,next_stream) values('fixture','2026-09-25',0)`;
  await insertTasks(q,[task('fixture','da','da',{authorityId:7848,from:'2026-07-01',to:'2026-09-25',page:0})]);
 });
 async function transport(t:Task,kind:'timeout'|'timeout-unclassified'|'proxy-unclassified'|'ok'|'error'|'403'|'timeout403'|'proxy-error'|'503'|'400'|'400-system'|'302-internal'|'302-other'='timeout',patch:Record<string,unknown>={}){
  const c=await q.reserve();
  const original=setTimeout;
  const timer=vi.spyOn(globalThis,'setTimeout').mockImplementation(((fn:any,ms:any,...args:any[])=>original(fn,ms===45000?20:ms,...args)) as typeof setTimeout);
  try{return await runCollectionRequest(c,{stream:t.stream,worker:'retry-test',method:'POST',url:'https://www.e-licitatie.ro/api-pub/DirectAcquisitionCommon/GetDirectAcquisitionList/',parameters:{pageIndex:0,pageSize:2000},context:{taskId:t.id},...patch},async (signal):Promise<any>=>{
   if(kind==='timeout'||kind==='timeout403')return await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(kind==='timeout403'?new CollectionTransportError(Error('fixture timeout'),{response:{status:403}}):Error('fixture timeout')),{once:true}));
   // As the real client marks them (classifyProxyTransport): an abort and an unknown error both look unclassified.
   if(kind==='timeout-unclassified')return await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new CollectionTransportError(Error('fixture aborted'),{retryableProxyTransport:true,unclassifiedTransport:true})),{once:true}));
   if(kind==='proxy-unclassified')throw new CollectionTransportError(Error('fixture unknown'),{retryableProxyTransport:true,unclassifiedTransport:true});
   if(kind==='proxy-error')throw new CollectionTransportError(Error('fixture socket closed'),{retryableProxyTransport:true});
   if(kind==='error')throw Error('non-timeout transport failure');
   if(kind==='400'||kind==='400-system')return {status:400,value:null,diagnostics:{response:{body:kind==='400'?'Cerere invalidă':['Eroare de sistem 261019-49','The underlying provider failed on EnlistTransaction.']}}};
   if(kind==='302-internal'||kind==='302-other')return {status:302,value:null,diagnostics:{response:{status:302,headers:{server:'SICAP',location:kind==='302-internal'?'/assets/errors/internal-error.htm?aspxerrorpath=/api-pub/PublicDirectAcquisition/getView/123334025':'/pub/login'}}}};
   return {status:kind==='403'?403:kind==='503'?503:200,value:{total:0,items:[]}};
  });}finally{timer.mockRestore();c.release();}
 }
 async function due(){await q`update app.collection_retries set retry_at=clock_timestamp()-interval '1 second' where status='pending'`;await q`update app.collection_control set next_allowed_at=null`;}
 it('waits 5 then10 minutes, preserves all three attempts and stops on the third timeout',async()=>{
  expect(await recoveryStep(q,t=>transport(t))).toBe(false);
  let [r]=await q`select *,extract(epoch from(retry_at-clock_timestamp())) seconds from app.collection_retries`;
  expect(r).toMatchObject({timeouts:1,status:'pending'});expect(Number(r!.seconds)).toBeGreaterThan(295);
  expect((await q`select status from app.collection_tasks`)[0]!.status).toBe('pending');
  const unexpected=vi.fn();expect(await recoveryStep(q,unexpected)).toBe(false);expect(unexpected).not.toHaveBeenCalled();
  // A fresh DB client / worker recovery during the wait retains its budget.
  const fresh=createDb(url).sql;try{expect(await recoverInterrupted(fresh)).toBe(0);expect(await recoveryStep(fresh,unexpected)).toBe(false);}finally{await fresh.end();}
  await due();expect(await recoveryStep(q,t=>transport(t))).toBe(false);
  [r]=await q`select *,extract(epoch from(retry_at-clock_timestamp())) seconds from app.collection_retries`;
  expect(r).toMatchObject({timeouts:2,status:'pending'});expect(Number(r!.seconds)).toBeGreaterThan(595);
  await due();expect(await recoveryStep(q,t=>transport(t))).toBe(true);
  expect((await q`select timeouts,status from app.collection_retries`)[0]).toMatchObject({timeouts:3,status:'stopped'});
  expect((await q`select status from app.collection_tasks`)[0]!.status).toBe('failed');
  expect((await q`select blocked_reason from app.collection_control`)[0]!.blocked_reason).toContain('epuizate');
  expect(await recoveryStep(q,unexpected)).toBe(false);
  const attempts=await q`select outcome,diagnostics from app.collection_requests order by id`;
  expect(attempts).toHaveLength(3);expect(attempts.map(x=>x.diagnostics.retry.timeouts)).toEqual([1,2,3]);expect(attempts.every(x=>x.outcome==='failed')).toBe(true);
 });
 it('retries a SEAP system error answered as 400 twice without ever blocking collection',async()=>{
  // The HTTP client turns the exhausted 400 into an isolated detail gap; here the fixture just returns.
  const step=()=>recoveryStep(q,t=>transport(t,'400-system').then(()=>({total:0,items:[]})));
  expect(await step()).toBe(false);
  expect((await q`select timeouts,status from app.collection_retries`)[0]).toMatchObject({timeouts:1,status:'pending'});
  expect((await q`select status from app.collection_tasks`)[0]!.status).toBe('pending');
  await due();expect(await step()).toBe(false);
  await due();expect(await step()).toBe(true);
  expect((await q`select timeouts,status from app.collection_retries`)[0]).toMatchObject({timeouts:3,status:'stopped'});
  expect((await q`select blocked_reason from app.collection_control`)[0]!.blocked_reason).toBeNull();
  expect((await q`select error from app.collection_requests order by id`).map(r=>r.error)).toEqual([
   'Eroare de sistem SEAP (HTTP 400). Reîncercare automată 1/2 după 5 minute.','Eroare de sistem SEAP (HTTP 400). Reîncercare automată 2/2 după 10 minute.','Eroare de sistem SEAP (HTTP 400). Limita reîncercărilor automate a fost atinsă.']);
 });
 it('retries a redirect to SEAP\'s error page twice without ever blocking collection (15 November 2026)',async()=>{
  const step=()=>recoveryStep(q,t=>transport(t,'302-internal').then(()=>({total:0,items:[]})));
  expect(await step()).toBe(false);
  expect((await q`select timeouts,status from app.collection_retries`)[0]).toMatchObject({timeouts:1,status:'pending'});
  expect((await q`select status from app.collection_tasks`)[0]!.status).toBe('pending');
  await due();expect(await step()).toBe(false);
  await due();expect(await step()).toBe(true);
  expect((await q`select timeouts,status from app.collection_retries`)[0]).toMatchObject({timeouts:3,status:'stopped'});
  expect((await q`select blocked_reason from app.collection_control`)[0]!.blocked_reason).toBeNull();
  expect((await q`select error from app.collection_requests order by id`).map(r=>r.error)).toEqual([
   'Eroare internă SEAP (HTTP 302). Reîncercare automată 1/2 după 5 minute.','Eroare internă SEAP (HTTP 302). Reîncercare automată 2/2 după 10 minute.','Eroare internă SEAP (HTTP 302). Limita reîncercărilor automate a fost atinsă.']);
 });
 it('does not retry a redirect anywhere else',async()=>{
  expect(await recoveryStep(q,t=>transport(t,'302-other').then(()=>({total:0,items:[]})))).toBe(true);
  expect(await q`select 1 from app.collection_retries`).toHaveLength(0);
  expect((await q`select error from app.collection_requests`)[0]!.error).toBe('HTTP 302');
 });
 it('does not retry an ordinary 400',async()=>{
  expect(await recoveryStep(q,t=>transport(t,'400').then(()=>({total:0,items:[]})))).toBe(true);
  expect(await q`select 1 from app.collection_retries`).toHaveLength(0);
  expect((await q`select error from app.collection_requests`)[0]!.error).toBe('HTTP 400');
 });
 it('prioritizes the exact task, resolves after validated success and then returns to other work',async()=>{
  await recoveryStep(q,t=>transport(t));
  await insertTasks(q,[task('fixture','tenders','list',{from:'2026-09-25',to:'2026-09-25',page:0})]);
  await due();const seen:number[]=[];
  await recoveryStep(q,t=>{seen.push(Number(t.id));return transport(t,'ok');});
  const [r]=await q`select * from app.collection_retries`;expect(seen).toEqual([Number(r!.task_id)]);expect(r!.status).toBe('resolved');
  expect((await q`select blocked_reason from app.collection_control`)[0]!.blocked_reason).toBeNull();
  await recoveryStep(q,async t=>{expect(t.stream).toBe('tenders');return {total:0,items:[]};});
 });
 it('holds documents and other queries, even after the deadline, for the exact retry',async()=>{
  await recoveryStep(q,t=>transport(t));await due();
  const c=await q.reserve(),work=vi.fn();
  try{await expect(runCollectionRequest(c,{stream:'documents',worker:'doc-test',method:'GET',url:'https://www.e-licitatie.ro/api-pub/fixture'},work)).rejects.toBeInstanceOf(CollectionSuspendedError);}finally{c.release();}
  expect(work).not.toHaveBeenCalled();expect((await q`select count(*)::int n from app.collection_requests`)[0]!.n).toBe(1);
 });
 it('respects manual, maintenance, stream, error and daily-budget stops without spending a retry',async()=>{
  await recoveryStep(q,t=>transport(t));await due();const work=vi.fn();
  for(const kind of ['paused','maintenance','stream','error','budget']){
   await q`update app.collection_control set paused=${kind==='paused'},maintenance=${kind==='maintenance'},paused_streams=${JSON.stringify(kind==='stream'?['da']:[])}::jsonb,blocked_reason=${kind==='error'?'independent error':null},daily_limit=${kind==='budget'?1:null}`;
   expect(await recoveryStep(q,work)).toBe(false);
  }
  expect(work).not.toHaveBeenCalled();expect((await q`select timeouts from app.collection_retries`)[0]!.timeouts).toBe(1);
 });
 it.each(['403','error','timeout403'] as const)('stops instead of automatically retrying %s during a timeout retry',async kind=>{
  await recoveryStep(q,t=>transport(t));await due();await recoveryStep(q,t=>transport(t,kind));
  expect((await q`select status from app.collection_retries`)[0]!.status).toBe('stopped');
  expect((await q`select blocked_reason from app.collection_control`)[0]!.blocked_reason).toBeTruthy();
 });
 it('does not admit a changed query under the same task identity',async()=>{
  await recoveryStep(q,t=>transport(t));await due();await recoveryStep(q,t=>transport(t,'ok',{parameters:{pageIndex:9}}));
  expect((await q`select status from app.collection_retries`)[0]!.status).toBe('stopped');
  expect((await q`select count(*)::int n from app.collection_requests`)[0]!.n).toBe(1);
 });
 describe('independent proxy failures',()=>{
  let folder:string;
  beforeEach(async()=>{
   folder=await mkdtemp(join(tmpdir(),'seap-retry-isolation-'));
   const pool=[1,2,3].map(n=>({id:`proxy-${n}`,server:`http://192.0.2.${n}:8000`,username:'fixture',password:'fixture'}));
   const file=join(folder,'pool.json');await writeFile(file,JSON.stringify(pool));vi.stubEnv('SEAP_PROXY_FILE',file);vi.stubEnv('SEAP_PROXY_REQUIRED','true');
   await q`truncate app.collection_proxies`;await q`update app.collection_control set paused=true`;
   await registerSeapProxies(q,pool);await q`update app.collection_proxies set enabled=true`;
   await q`update app.collection_proxy_control set enabled=true,requests_per_minute=15,min_seconds=40,max_seconds=60`;
   await q`update app.collection_control set paused=false`;
  });
  afterEach(async()=>{vi.unstubAllEnvs();await q`update app.collection_proxy_control set enabled=false`;if(folder)await rm(folder,{recursive:true,force:true});});
  async function more(authorityId:number){await insertTasks(q,[task('fixture','da','da',{authorityId,from:'2026-07-01',to:'2026-09-25',page:0})]);await q`update app.collection_control set next_allowed_at=null`;}
  it.each(['proxy-error','503'] as const)('isolates a proxy %s failure and schedules only its task',async kind=>{
   await recoveryStep(q,t=>transport(t,kind));
   expect((await q`select timeouts,status from app.collection_retries`)[0]).toMatchObject({timeouts:1,status:'pending'});
   await more(9500);expect(await recoveryStep(q,t=>transport(t,'ok'))).toBe(true);
   expect((await q`select blocked_reason from app.collection_control`)[0]!.blocked_reason).toBeNull();
  });
  it('lets unrelated work continue during a retry, including across a worker restart',async()=>{
   await recoveryStep(q,t=>transport(t));
   const [failed]=await q`select task_id from app.collection_retries`;await more(9001);
   const fresh=createDb(url).sql;
   try{expect(await recoverInterrupted(fresh)).toBe(0);expect(await recoveryStep(fresh,t=>transport(t,'ok'))).toBe(true);}finally{await fresh.end();}
   expect((await q`select status from app.collection_retries where task_id=${failed!.task_id}`)[0]!.status).toBe('pending');
   expect((await q`select blocked_reason from app.collection_control`)[0]!.blocked_reason).toBeNull();
   expect((await q`select proxy_id from app.collection_requests order by id`).map(r=>r.proxy_id)).toEqual(['proxy-1','proxy-2']);
   await due();await q`update app.collection_proxies set next_allowed_at=null where id='proxy-2'`;
   await recoveryStep(q,t=>transport(t,'ok'));
   expect((await q`select status from app.collection_retries`)[0]!.status).toBe('resolved');
  });
  it('keeps multiple retry deadlines while a third healthy endpoint and documents proceed',async()=>{
   await recoveryStep(q,t=>transport(t));await more(9002);await recoveryStep(q,t=>transport(t));
   expect(await q`select task_id from app.collection_retries where status='pending'`).toHaveLength(2);
   await q`update app.collection_control set next_allowed_at=null`;
   const c=await q.reserve();try{expect(await runCollectionRequest(c,{stream:'documents',worker:'fixture-document',method:'GET',url:'https://www.e-licitatie.ro/api-pub/fixture'},async(_s,p)=>({status:200,value:p!.id}))).toBe('proxy-3');}finally{c.release();}
   expect((await q`select blocked_reason from app.collection_control`)[0]!.blocked_reason).toBeNull();
  });
  it('opens a per-proxy circuit after failures on three distinct tasks',async()=>{
   for(let i=0;i<3;i++){
    await q`update app.collection_proxies set enabled=id='proxy-1',next_allowed_at=null`;
    if(i)await more(9100+i);
    await recoveryStep(q,t=>transport(t));
    const [p]=await q`select enabled,consecutive_failures,extract(epoch from next_allowed_at-clock_timestamp()) seconds from app.collection_proxies where id='proxy-1'`;
    expect(p!.consecutive_failures).toBe(i+1);expect(p!.enabled).toBe(i<2);expect(Number(p!.seconds)).toBeGreaterThan(i===0?295:595);
   }
   expect((await q`select blocked_reason from app.collection_control`)[0]!.blocked_reason).toBeNull();
   expect((await q`select after from app.collection_audit where action='proxy-auto-disabled' order by id desc limit 1`)[0]!.after.proxyId).toBe('proxy-1');
   await q`update app.collection_proxies set enabled=true where id='proxy-2'`;await more(9200);expect(await recoveryStep(q,t=>transport(t,'ok'))).toBe(true);
  });
  it('marks only the exhausted task failed and leaves healthy work running',async()=>{
   for(let i=0;i<3;i++){if(i){await due();await q`update app.collection_proxies set next_allowed_at=null`;}await recoveryStep(q,t=>transport(t));}
   expect((await q`select status,timeouts from app.collection_retries`)[0]).toMatchObject({status:'stopped',timeouts:3});
   expect((await q`select status from app.collection_tasks`)[0]!.status).toBe('failed');
   expect((await q`select blocked_reason from app.collection_control`)[0]!.blocked_reason).toBeNull();
   await more(9300);await q`update app.collection_proxies set next_allowed_at=null where enabled`;expect(await recoveryStep(q,t=>transport(t,'ok'))).toBe(true);
  });
  // 18 December 2026: the collection stopped on three of our own 45-second timeouts in ten minutes.
  // One connection at a time, so each request goes through the one named.
  const only=(i:number)=>q`update app.collection_proxies set enabled=id=${`proxy-${i}`},next_allowed_at=null,consecutive_failures=0`;
  async function proven(){for(let i=1;i<=3;i++){await only(i);await more(9600+i);expect(await recoveryStep(q,t=>transport(t,'ok'))).toBe(true);}}
  it('timeouts on several proven connections stay timeouts: retried, never a global stop',async()=>{
   await proven();
   for(let i=1;i<=3;i++){await only(i);await more(9700+i);await recoveryStep(q,t=>transport(t,'timeout-unclassified'));}
   expect((await q`select blocked_reason from app.collection_control`)[0]!.blocked_reason).toBeNull();
   const failed=await q`select proxy_id,error,diagnostics->'unclassifiedTransport' mark from app.collection_requests where outcome='failed' order by id`;
   expect(failed.every(r=>String(r.error).startsWith('Timeout după 45 de secunde.')&&r.mark===null)).toBe(true);
   expect(new Set(failed.map(r=>r.proxy_id)).size).toBe(3);
   expect(await q`select status from app.collection_retries where status='pending'`).toHaveLength(3);
  });
  it('unclassified transport errors on three proven connections still stop the collection',async()=>{
   await proven();
   for(let i=1;i<=3;i++){await only(i);await more(9800+i);await recoveryStep(q,t=>transport(t,'proxy-unclassified'));}
   expect((await q`select blocked_reason from app.collection_control`)[0]!.blocked_reason).toMatch(/^Erori de transport neclasificate pe 3 proxy-uri/);
  });
  // Owner, 11 November 2026: a 403 through a proxy disables that proxy only; the task keeps its retry.
  it('a source refusal after a proxy timeout disables only that proxy; the task returns to the queue',async()=>{
   await recoveryStep(q,t=>transport(t));await more(9400);await recoveryStep(q,t=>transport(t,'403'));
   expect((await q`select blocked_reason from app.collection_control`)[0]!.blocked_reason).toBeNull();
   expect((await q`select count(*)::int n from app.collection_proxies where not enabled and last_error like '%403%'`)[0]!.n).toBe(1);
   expect((await q`select status from app.collection_tasks`)[0]!.status).toBe('pending');
   expect((await q`select status from app.collection_retries`)[0]!.status).toBe('pending');
  });
 });

});
