import {activateNationalDa} from '../collection/da-activation.js';
import {advanceRecovery} from '../collection/advance.js';
import {advanceAndRelist,relistNoticeDay} from '../collection/notice-relist.js';
import {enqueueAwardDetailBackfill,refillAwardBackfill,retryFailedAwardBackfill,retryFailedAwardContractPages,retryFailedOrdinaryAwardDetails,setBackgroundLanes} from '../collection/award-backfill.js';
import {enqueueDaDetailBackfill,pruneDaDetailTasks,refillDaDetailBackfill,retryFailedDaDetails} from '../collection/da-detail-backfill.js';
import {enqueueDaAwardBackfill} from '../collection/da-award-backfill.js';
import {enableTedCollection} from '../collection/ted-activation.js';
import {advertiseCollectorCapabilities,cancelContractsAudit,collectorCapability,enqueueContractsAudit,parseAuditNoticeIds,parseContractsAuditArgs} from '../collection/contracts-audit.js';
import {setTimeout as sleep} from 'node:timers/promises';
import {SEAP_MAX_IN_FLIGHT,type DbSql} from '@seap/db';
import {getSharedSql,closeSharedDb} from '../db.js';
import {getElicitatieClient} from '../scrape/elicitatie/client.js';
import {fetchTask,recoverInterrupted,recoveryStep,recoveryWorker,RECOVERY_LOCK,seedRecovery} from '../collection/runner.js';
// The collector: a lane per possible request, the lifetime lock and the refills; idle connections close after a minute.
const args=process.argv.slice(2),q=getSharedSql(args[0]==='run'?{max:SEAP_MAX_IN_FLIGHT+4,idleTimeout:60}:undefined);
let stopping=false;
process.on('SIGTERM',()=>{stopping=true;});process.on('SIGINT',()=>{stopping=true;});
try{
 if(args[0]==='seed'){console.log(JSON.stringify({batch:await seedRecovery(q,args[1]),networkRequests:0}));}
 else if(args[0]==='follow-latest'){console.log(JSON.stringify({scope:await advanceRecovery(q,{enable:true}),networkRequests:0}));}
 else if(args[0]==='ted-enable'){console.log(JSON.stringify({activation:await enableTedCollection(q),networkRequests:0}));}
 else if(args[0]==='national-da'){console.log(JSON.stringify({activation:await activateNationalDa(q),networkRequests:0}));}
 else if(args[0]==='backfill-award-details'&&args[1]==='--retry-failed'&&args.length===2){console.log(JSON.stringify({...await retryFailedAwardBackfill(q),networkRequests:0}));}
 else if(args[0]==='retry-failed-award-details'){
  // Ordinary (non-background) award details that failed on proxy errors; background ones use backfill-award-details --retry-failed.
  if(args.length!==1)throw Error('Usage: collection retry-failed-award-details');
  console.log(JSON.stringify({...await retryFailedOrdinaryAwardDetails(q),networkRequests:0}));
 }
 else if(args[0]==='retry-failed-award-contracts'){
  // Contract pages of award notices that failed on proxy errors (not the pages of a contracts audit).
  if(args.length!==1)throw Error('Usage: collection retry-failed-award-contracts');
  console.log(JSON.stringify({...await retryFailedAwardContractPages(q),networkRequests:0}));
 }
 else if(args[0]==='relist-notice-day'){
  // One closed day of award or participation notices listed again from its first page. No source traffic here.
  const streamArg=args.find(a=>a.startsWith('--stream=')),dayArg=args.find(a=>a.startsWith('--day='));
  if(!streamArg||!dayArg||args.length!==3)throw Error('Usage: collection relist-notice-day --stream=awards|tenders --day=YYYY-MM-DD');
  console.log(JSON.stringify({...await relistNoticeDay(q,{stream:streamArg.split('=')[1]!,day:dayArg.split('=')[1]!,actor:process.env['SEAP_OPERATOR']||'operator'}),networkRequests:0}));
 }
 else if(args[0]==='backfill-award-details'){
  const limitArg=args.find(a=>a.startsWith('--limit='));if(!limitArg)throw Error('--limit=N is required');
  if(args.slice(1).some(a=>!a.startsWith('--limit=')&&a!=='--pilot'))throw Error('Usage: collection backfill-award-details --limit=N [--pilot] | --retry-failed');
  const {queued,byTypeVersion,...rest}=await enqueueAwardDetailBackfill(q,{limit:Number(limitArg.split('=')[1]),pilot:args.includes('--pilot')});
  console.log(JSON.stringify({queued,byTypeVersion,...rest,networkRequests:0}));
 }
 else if(args[0]==='backfill-da-details'&&args[1]==='--retry-failed'&&args.length===2){console.log(JSON.stringify({...await retryFailedDaDetails(q),networkRequests:0}));}
 else if(args[0]==='backfill-da-details'){
  // Item lines of accepted direct awards (one detail per award), as background work. No source traffic here.
  const limitArg=args.find(a=>a.startsWith('--limit=')),fromArg=args.find(a=>a.startsWith('--from='));if(!limitArg)throw Error('--limit=N is required');
  if(args.slice(1).some(a=>!a.startsWith('--limit=')&&!a.startsWith('--from=')&&a!=='--pilot'&&a!=='--restart'))throw Error('Usage: collection backfill-da-details --limit=N [--pilot] [--from=YYYY-MM-DD] [--restart] | --retry-failed');
  console.log(JSON.stringify({...await enqueueDaDetailBackfill(q,{limit:Number(limitArg.split('=')[1]),pilot:args.includes('--pilot'),restart:args.includes('--restart'),...(fromArg?{floor:fromArg.split('=')[1]!}:{})}),networkRequests:0}));
 }
 else if(args[0]==='backfill-da-awards'){
  // Award notices of direct acquisitions, raw list per publication day, as background work. No source traffic here.
  const fromArg=args.find(a=>a.startsWith('--from=')),toArg=args.find(a=>a.startsWith('--to='));
  if(!fromArg||!toArg||args.length!==3)throw Error('Usage: collection backfill-da-awards --from=YYYY-MM-DD --to=YYYY-MM-DD');
  console.log(JSON.stringify({...await enqueueDaAwardBackfill(q,{from:fromArg.split('=')[1]!,to:toArg.split('=')[1]!,actor:process.env['SEAP_OPERATOR']||'operator'}),networkRequests:0}));
 }
 else if(args[0]==='background-lanes'){
  if(args.length!==2||!/^\d{1,2}$/.test(args[1]!)||Number(args[1])>SEAP_MAX_IN_FLIGHT)throw Error(`Usage: collection background-lanes <0..${SEAP_MAX_IN_FLIGHT}>`);
  console.log(JSON.stringify({...await setBackgroundLanes(q,Number(args[1])),networkRequests:0}));
 }
 else if(args[0]==='contracts-audit'){
  // No source traffic: queue (IDs on stdin), cancel or report whether the live collector can run an audit.
  const command=parseContractsAuditArgs(args.slice(1)),actor=process.env['SEAP_OPERATOR']||'operator';
  if(command.action==='capability')console.log(JSON.stringify({...await collectorCapability(q),networkRequests:0}));
  else if(command.action==='cancel')console.log(JSON.stringify({...await cancelContractsAudit(q,{tag:command.tag,actor}),networkRequests:0}));
  else{
   if(process.stdin.isTTY)throw Error('Pipe the caNoticeId list on stdin (one per line).');
   let text='';for await(const chunk of process.stdin)text+=chunk;
   console.log(JSON.stringify({...await enqueueContractsAudit(q,{tag:command.tag,ids:parseAuditNoticeIds(text),actor}),networkRequests:0}));
  }
 }
 else if(args[0]==='run'){
  const boundArg=args.find(a=>a.startsWith('--max-tasks='));const bound=boundArg?Number(boundArg.split('=')[1]):Infinity;
  if(!(bound>0)||bound!==Infinity&&!Number.isSafeInteger(bound))throw Error('Invalid task bound');
  const lock=await q.reserve();
  try{
   const [l]=await lock`select pg_try_advisory_lock(${RECOVERY_LOCK[0]},${RECOVERY_LOCK[1]}) acquired,pg_backend_pid() pid`;
   if(!l?.acquired)throw Error('Recovery worker already running');
   await recoverInterrupted(q);let attempts=0;
   await advertiseCollectorCapabilities(q,recoveryWorker);
   const client=getElicitatieClient();
   let nextAdvance=0,nextRefill=0,refilling=false;
   // Off the claim path: a refill scans the archived award list (seconds) and must not stall lane 0.
   const refill=()=>{refilling=true;nextRefill=Date.now()+600000;void refillAwardBackfill(q).then(r=>{if(r.refilled)console.log(JSON.stringify({event:'award-backfill-refill',queued:r.queued,remaining:r.remaining,networkRequests:0}));},error=>{console.error(JSON.stringify({event:'award-backfill-refill-failed',error:error instanceof Error?error.message.slice(0,300):String(error)}));}).finally(()=>{refilling=false;});};
   // The direct-award lines download: refill and tidy every five minutes, also off the claim path.
   let nextDaRefill=0,daRefilling=false;
   const daRefill=()=>{daRefilling=true;nextDaRefill=Date.now()+300000;void (async()=>{
     const r=await refillDaDetailBackfill(q);if(r.refilled)console.log(JSON.stringify({event:'da-detail-backfill-refill',queued:r.queued,remaining:r.remaining,cursor:r.cursor,networkRequests:0}));
     const p=await pruneDaDetailTasks(q);if(p.removed)console.log(JSON.stringify({event:'da-detail-backfill-prune',removed:p.removed}));
    })().catch(error=>{console.error(JSON.stringify({event:'da-detail-backfill-refill-failed',error:error instanceof Error?error.message.slice(0,300):String(error)}));}).finally(()=>{daRefilling=false;});};
   const lane=async(index:number)=>{
    while(!stopping&&attempts<bound){
     const [session]=await lock`select pg_backend_pid() pid`;if(session?.pid!==l.pid){stopping=true;throw Error('Recovery lock session lost');}
     if(index===0&&bound===Infinity&&Date.now()>=nextAdvance){await advanceAndRelist(q);nextAdvance=Date.now()+60000;}
     if(index===0&&bound===Infinity&&!refilling&&!stopping&&Date.now()>=nextRefill)refill();
     if(index===0&&bound===Infinity&&!daRefilling&&!stopping&&Date.now()>=nextDaRefill)daRefill();
     // Start work only in lanes enabled by the current operator setting.
     if(index>0){const [p]=await q`select enabled,max_in_flight from app.collection_proxy_control where id=1`;if(!p?.enabled||Number(p.max_in_flight)<=index){await sleep(1000);continue;}}
     if(await recoveryStep(q,t=>fetchTask(client,t),`${index}`))attempts++;
     else{if(bound!==Infinity)break;await sleep(1000);}
     if(bound!==Infinity){const [c]=await q`select blocked_reason from app.collection_control where id=1`;if(c?.blocked_reason)break;}
    }
   };
   // Keep the lifetime lock until ALL lanes drain, including if one lane fails.
   const results=await Promise.allSettled(Array.from({length:bound===Infinity?SEAP_MAX_IN_FLIGHT:1},(_,i)=>lane(i).catch(error=>{stopping=true;throw error;})));
   const failed=results.find(r=>r.status==='rejected');if(failed?.status==='rejected')throw failed.reason;
   console.log(JSON.stringify({event:'recovery-worker-exit',tasks:attempts,bounded:bound!==Infinity}));
  }finally{await lock`select pg_advisory_unlock(${RECOVERY_LOCK[0]},${RECOVERY_LOCK[1]})`.catch(()=>{});lock.release();}
 }else throw Error('Usage: collection seed [closed-end-day] | follow-latest | national-da | ted-enable | backfill-award-details --limit=N [--pilot] | backfill-award-details --retry-failed | retry-failed-award-details | retry-failed-award-contracts | relist-notice-day --stream=awards|tenders --day=YYYY-MM-DD | backfill-da-details --limit=N [--pilot] [--from=YYYY-MM-DD] [--restart] | backfill-da-details --retry-failed | backfill-da-awards --from=YYYY-MM-DD --to=YYYY-MM-DD | background-lanes <0..30> | contracts-audit --tag=<tag> < ids | contracts-audit --cancel --tag=<tag> | contracts-audit --capability | run [--max-tasks=N]');
}finally{await closeSharedDb();}
