import {DA_STRATEGY,validateDaScope,planNationalDa,planDaVerification,planDaDetailBackfill,planCpvCatalogue} from './da-partition.js';
import {planNoticeDetail} from './notice-details.js';
import {planTedTask,validateTedScope} from './ted.js';
import {planDaAward,validateDaAwardScope} from './da-award.js';
import {NOTICE_TYPE_IDS, noticeIdOf, participationKey,noticeArchiveKey, type NoticeDetailParams, type NoticeListItem} from '@seap/scraper-clients';
import {addDays,bucharestDayOf} from '../scrape/window.js';
import {redactPayload} from '../scrape/redact.js';
import type {ArchivableDocument} from '../scrape/archive.js';
import {isDeepStrictEqual} from 'node:util';
export type Stream='da'|'tenders'|'awards'|'catalogue'|'ted';
export interface Task {id?:number;batch_id:string;key:string;partition:string;stream:Stream;kind:'da'|'list'|'detail'|'contracts'|'catalogue'|'da-detail'|'cpv-catalogue'|'ted-list'|'ted-package'|'ted-xml'|'da-award';params:{from?:string;to?:string;page:number;publicationNumber?:string;publicationDate?:string;tedScan?:string;ojs?:string;authorityId?:number;noticeId?:number;inventoryOnly?:boolean;singlePageTotal?:number;daStrategy?:typeof DA_STRATEGY;cpvPrefix?:string;daScan?:string;daFallback?:boolean;metadataRawId?:number;backfill?:boolean;audit?:string;awardScan?:string;awardCpv?:string;awardOnline?:true;totalRestart?:number;relist?:string}&Partial<NoticeDetailParams>;status?:string;priority:number;error?:string}
/** Priority at or above this is background work: claimed only by enabled background lanes once ordinary work is empty. */
export const BACKGROUND_PRIORITY=50;
/** F27 record-level verification: contract pages fetched again and archived under their own
 * endpoint version, which no normalizer, identity, reporting or money reader selects. */
export const CONTRACTS_AUDIT_VERSION='award-contracts-audit:v1';
export const CONTRACTS_AUDIT_TAG=/^[a-z0-9-]{1,40}$/;
export function validateContractsAudit({stream,kind,params}:Pick<Task,'stream'|'kind'|'params'>){
 if(params.audit===undefined)return;
 if(stream!=='awards'||kind!=='contracts')throw Error('Contracts audit applies to award contract pages only');
 if(typeof params.audit!=='string'||!CONTRACTS_AUDIT_TAG.test(params.audit))throw Error('Contracts audit tag must match ^[a-z0-9-]{1,40}$');
}
export interface PageResult {total:number;ids:number[];identities?:string[];items?:Record<string,unknown>[];sourceTotal?:number}
export interface TaskPlan {status:'complete'|'split';result:PageResult|{detail:true};docs:ArchivableDocument[];children:Task[]}
export class NoticePageOverlapError extends Error { constructor(readonly total:number){super('SEAP a repetat înregistrări între pagini.');} }
/** How a task failed by PageTotalChangedError reads in the queue. */
export const PAGE_TOTAL_CHANGED='Totalul s-a modificat în timpul paginării';
/** A day's list total moved between its pages: SEAP was still adding records to that day. The runner lists the day
 * again from its first page (TOTAL_RESTART_LIMIT times) before the day becomes that task's gap. */
export class PageTotalChangedError extends Error { constructor(){super(`${PAGE_TOTAL_CHANGED}; necesită reverificare.`);} }
export const TOTAL_RESTART_LIMIT=3;
/** A notice day listed again from its first page (notice-relist.ts) is labelled by the night that ordered it, or by the
 * day and hour of an operator's command; each label is its own partition, so no page of an earlier listing is reused. */
export const RELIST_LABEL=/^\d{4}-\d{2}-\d{2}(T\d{2})?$/;
export function validateRelistScope({stream,kind,params:p}:Pick<Task,'stream'|'kind'|'params'>){
 if(p.relist===undefined)return;
 if(kind!=='list'||!['tenders','awards'].includes(stream)||p.inventoryOnly||!p.from||p.from!==p.to||!/^\d{4}-\d{2}-\d{2}$/.test(p.from)||typeof p.relist!=='string'||!RELIST_LABEL.test(p.relist))
  throw Error('Recitirea de la capăt se aplică doar listei de anunțuri a unei singure zile.');
}
export function noticePageSize(t:Pick<Task,'kind'|'params'>){
 const n=t.params.singlePageTotal;
 if(n===undefined)return 100;
 if(t.kind!=='list'||!Number.isSafeInteger(n)||n<1||n>2000||t.params.page!==0||!t.params.from||t.params.from!==t.params.to)throw Error('Fereastra de recuperare trebuie să încapă într-o singură pagină.');
 return 2000;
}
const integer=(x:unknown):x is number=>Number.isSafeInteger(x)&&Number(x)>0;
const emptyPart=(v:unknown)=>v==null||v===''||(Array.isArray(v)&&v.length===0);
/** Compare full winner records by their source IDs, never just names or CUIs. */
function sameWinners(a:unknown,b:unknown):a is Record<string,unknown>[] {
 if(!Array.isArray(a)||!Array.isArray(b)||!a.length||a.length!==b.length)return false;
 const indexed=(rows:unknown[])=>{
  const byId=new Map<number,Record<string,unknown>>();
  for(const row of rows){
   if(!row||typeof row!=='object'||!('id' in row)||!integer(row.id)||byId.has(row.id))return null;
   byId.set(row.id,row as Record<string,unknown>);
  }
  return byId;
 };
 const left=indexed(a),right=indexed(b);
 return !!left&&!!right&&[...left].every(([id,row])=>isDeepStrictEqual(row,right.get(id)));
}
/** Names can contain commas. Require an exact permutation of complete names,
 * not sorted comma fragments; ambiguous/pathological captions fail closed. */
function captionMatchesWinners(caption:unknown,winners:Record<string,unknown>[]){
 if(typeof caption!=='string'||winners.length>100)return false;
 const names=winners.map(w=>w.name);
 if(names.some(n=>typeof n!=='string'||!n.length))return false;
 let attempts=0;
 const matches=(text:string,remaining:string[]):boolean=>{
  if(++attempts>1000)return false;
  if(!remaining.length)return text==='';
  return remaining.some((name,i)=>remaining.length===1?text===name:
   text.startsWith(name+',')&&matches(text.slice(name.length+1),remaining.filter((_,j)=>j!==i)));
 };
 return matches(caption,names as string[]);
}
/** The endpoint sometimes splits winner and lot captions over an overlap.
 * Only fill empty presentation/winner fields; conflicting facts still stop. */
function mergeContractPageRow(a:Record<string,unknown>,b:Record<string,unknown>){
 const merged={...a};
 const equivalentWinners=sameWinners(a.winners,b.winners);
 const fragments=new Set(['winner','winners','winnerCaption','lotsCaption','lotsNoCaption']);
 for(const key of new Set([...Object.keys(a),...Object.keys(b)])){
  if(isDeepStrictEqual(a[key],b[key]))continue;
  if(key==='winners'&&equivalentWinners)continue;
  if(key==='winnerCaption'&&equivalentWinners&&captionMatchesWinners(a[key],a.winners as Record<string,unknown>[])&&captionMatchesWinners(b[key],a.winners as Record<string,unknown>[]))continue;
  if(fragments.has(key)&&emptyPart(a[key])){merged[key]=b[key];continue;}
  if(fragments.has(key)&&emptyPart(b[key]))continue;
  throw Error('SEAP a modificat un contract între pagini; necesită reverificare.');
 }
 return merged;
}
export function task(batch:string,stream:Stream,kind:Task['kind'],params:Task['params'],priority=10):Task{
 if(params.inventoryOnly&&(kind!=='list'||!['tenders','awards'].includes(stream)))throw Error('Inventory mode supports notice lists only');
 noticePageSize({kind,params});
 validateDaScope({stream,kind,params});
 validateDaAwardScope({stream,kind,params});
 validateTedScope({stream,kind,params});
 validateContractsAudit({stream,kind,params});
 validateRelistScope({stream,kind,params});
 if(params.totalRestart!==undefined&&(!['list','catalogue','da','da-award'].includes(kind)||!Number.isSafeInteger(params.totalRestart)||params.totalRestart<1||params.totalRestart>TOTAL_RESTART_LIMIT))throw Error('Reluarea unei liste după schimbarea totalului are un număr nevalid.');
 const identity=stream==='tenders'&&kind==='detail'?participationKey(params.noticeId!,params.noticeType):params.authorityId??params.noticeId??params.publicationNumber??params.ojs??'';
 const partition=[stream,kind,identity,params.from??'',params.to??''].join(':')+(kind==='detail'&&params.part&&params.part!=='root'?`:${params.part}:${params.lotId??''}`:'')+(params.inventoryOnly?':inventory':'')+(params.singlePageTotal===undefined?'':`:single:${params.singlePageTotal}`)+(params.daStrategy?`:cpv-day:${params.daScan}:${params.cpvPrefix??'all'}:${params.daFallback?'fallback':'national'}`:'')+(params.tedScan?`:scan:${params.tedScan}`:'')+(params.audit?`:audit:${params.audit}`:'')+(kind==='da-award'?`:award:${params.awardScan}:${params.awardOnline?'online:':''}${params.awardCpv??'all'}${params.backfill?':backfill':''}`:'')+(params.relist?`:relist:${params.relist}`:'')+(params.totalRestart?`:restart:${params.totalRestart}`:'');
 return {batch_id:batch,key:`${partition}:${params.page}`,partition,stream,kind,params,priority};
}
const document=(stream:Stream,id:number,version:string,payload:unknown):ArchivableDocument=>({source:'elicitatie',externalId:`${stream==='tenders'?'tender':stream==='awards'?'award':'da'}:${id}`,endpointVersion:version,payload});
/** One task consumes exactly one HTTP attempt. No cursor moves on validation failure. */
export function planResponse(t:Task,value:unknown,previous:PageResult[],batchEnd:string):TaskPlan{
 if(t.params.inventoryOnly&&(t.kind!=='list'||!['tenders','awards'].includes(t.stream)))throw Error('Inventory mode supports notice lists only');
 noticePageSize(t);
 validateContractsAudit(t);
 validateRelistScope(t);
 if(t.stream==='ted')return planTedTask(t,value,previous);
 if(t.kind==='da-award')return planDaAward(t,value,previous);
 if(t.kind==='cpv-catalogue')return planCpvCatalogue(t,value,previous);
 if(t.kind==='da-detail')return t.params.backfill===true&&t.params.daStrategy===undefined?planDaDetailBackfill(t,value):planDaVerification(t,value);
 if(t.kind==='da'&&t.params.daStrategy===DA_STRATEGY)return planNationalDa(t,value);
 const prefix=t.stream==='tenders'?'tender':'award';
 if(t.kind==='detail'){
  return planNoticeDetail(t,value,previous);
 }
 const e=value as {total:number;items:Record<string,unknown>[];searchTooLong?:boolean};
 if(!e||!Array.isArray(e.items)||!Number.isSafeInteger(e.total)||e.total<0)throw Error('Structură de listă SEAP nevalidă.');
 if(t.kind==='da'&&(e.searchTooLong||e.total>2000)){
  const {from,to}=t.params;if(!from||!to||from===to)throw Error('O singură zi depășește plafonul SEAP; necesită o partiționare verificată.');
  const days=Math.round((Date.parse(to)-Date.parse(from))/86400000)+1,mid=addDays(from,Math.floor(days/2)-1);
  return {status:'split',result:{total:e.total,ids:[]},docs:[],children:[task(t.batch_id,'da','da',{...t.params,to:mid,page:0},1),task(t.batch_id,'da','da',{...t.params,from:addDays(mid,1),page:0},1)]};
 }
 if(t.params.singlePageTotal!==undefined&&e.total!==t.params.singlePageTotal)throw Error('Totalul s-a modificat la reverificarea zilei.');
 if(e.searchTooLong)throw Error('Fereastra SEAP este trunchiată; colectarea se oprește.');
 const pageSize=t.kind==='da'||t.kind==='catalogue'?2000:t.kind==='contracts'?200:noticePageSize(t);
 // CANoticeContracts can return surplus rows and overlap adjacent pages.
 // Keep the requested offsets, validate repeated payloads and reconcile the
 // final DISTINCT contract population to total before archiving anything.
 const contracts=t.kind==='contracts';
 if(e.items.length>(contracts?e.total:pageSize))throw Error('Dimensiunea paginii depășește limita cerută.');
 if(previous.some(p=>p.total!==e.total))throw new PageTotalChangedError();
 const before=previous.flatMap(p=>p.ids);
 if(contracts?previous.length!==t.params.page:before.length!==t.params.page*pageSize)throw Error('Lipsește o pagină anterioară din jurnal.');
 const ids=e.items.map(i=>t.kind==='da'?i.directAcquisitionId:t.kind==='catalogue'?i.id:t.kind==='contracts'?i.caNoticeContractId??i.contractId:noticeIdOf(i as NoticeListItem));
 if(ids.some(id=>!integer(id)))throw Error('Lista conține identificatori lipsă sau nevalizi.');
 const validIds=ids as number[];
 const scoped=t.kind==='list'&&t.stream==='tenders';
 const identities=scoped?e.items.map((i,index)=>participationKey(validIds[index]!,i.sysNoticeTypeId)):undefined;
 if(scoped&&previous.some(p=>!p.identities||p.identities.length!==p.ids.length))throw Error('Identitatea paginilor istorice trebuie reconciliată înainte de continuare.');
 const uniqueCurrent=identities??validIds,uniqueBefore=scoped?previous.flatMap(p=>p.identities!):before;
 if(new Set<string|number>(uniqueCurrent).size!==uniqueCurrent.length)throw Error('SEAP a repetat înregistrări în aceeași pagină.');
 if(!contracts&&new Set([...uniqueBefore,...uniqueCurrent]).size!==uniqueBefore.length+uniqueCurrent.length){
  if(t.kind==='list')throw new NoticePageOverlapError(e.total);
  throw Error('SEAP a repetat înregistrări între pagini.');
 }
 const expected=Math.min(pageSize,Math.max(0,e.total-t.params.page*pageSize));
 if(contracts?e.items.length<expected:e.items.length!==expected)throw Error('Numărul de înregistrări nu corespunde totalului SEAP.');
 const docs:ArchivableDocument[]=[],children:Task[]=[];
 for(const i of e.items){
  if(t.kind==='da'){
   if(typeof i.finalizationDate!=='string')throw Error('Data finalizării lipsește.');
   const day=bucharestDayOf(i.finalizationDate);
   if(day<t.params.from!||day>t.params.to!)throw Error('Filtrul de finalizare nu este respectat.');
   docs.push(document('da',Number(i.directAcquisitionId),'da-list:v1',i));
  }else if(t.kind==='list'){
   const types=t.stream==='tenders'?NOTICE_TYPE_IDS.participation:NOTICE_TYPE_IDS.award;
   if(!(types as readonly number[]).includes(Number(i.sysNoticeTypeId)))throw Error('Tip de anunț în afara fluxului solicitat.');
   // The list is requested with SEAP's publication filter, but items carry only noticeStateDate: the date of this
   // notice version's state (it moves on state changes; a republished award notice is a new id with its own date).
   // A state date before the requested day proves the filter was ignored; it does not date the first publication.
   if(typeof i.noticeStateDate!=='string'||bucharestDayOf(i.noticeStateDate)<t.params.from!)throw Error('Filtrul de publicare nu este respectat.');
   if(typeof i.publicationDate==='string'&&bucharestDayOf(i.publicationDate)!==t.params.from)throw Error('Anunț din afara zilei solicitate.');
   const id=noticeIdOf(i as NoticeListItem);docs.push({source:'elicitatie',externalId:noticeArchiveKey(t.stream as 'tenders'|'awards',id,i.sysNoticeTypeId),endpointVersion:`${prefix}-list:v1`,payload:i});
   // Explicit list inventory retains source evidence and exact pagination, but
   // does not mistake list coverage for complete forms/contracts/PDF coverage.
   if(t.params.inventoryOnly)continue;
   const detail=task(t.batch_id,t.stream,'detail',{noticeId:id,page:0,noticeType:Number(i.sysNoticeTypeId),noticeVersion:Number(i.sysNoticeVersionId),...(integer(i.noticeId)?{internalNoticeId:i.noticeId}:{}),...(typeof i.noticeNo==='string'?{noticeNo:i.noticeNo}:{})},2);
   children.push(detail);
   if(t.stream==='awards')children.push(task(t.batch_id,t.stream,'contracts',{noticeId:id,page:0},1));
  }else if(t.kind==='catalogue')children.push(task(t.batch_id,'da','da',{...t.params,authorityId:Number(i.id),from:t.params.from??'2026-07-01',to:t.params.to??batchEnd,page:0}));
 }
 let more=before.length+validIds.length<e.total;
 let contractItems:Record<string,unknown>[]=[];
 if(contracts){
  const unique=new Map<number,Record<string,unknown>>();
  for(const item of [...previous.flatMap(p=>p.items??[]),...redactPayload(e.items,'award-contracts:v1') as Record<string,unknown>[]]){
   const id=Number(item.caNoticeContractId??item.contractId),prior=unique.get(id);
   unique.set(id,prior?mergeContractPageRow(prior,item):item);
  }
  if(unique.size>e.total)throw Error('Numărul de contracte unice depășește totalul SEAP.');
  more=(t.params.page+1)*pageSize<e.total&&unique.size<e.total;
  if(!more&&unique.size!==e.total)throw Error('Numărul de contracte unice nu corespunde totalului SEAP.');
  contractItems=[...unique.values()];
 }
 // An audit's next page stays in the background with its tag (own partition, own archive version).
 const audit=contracts?t.params.audit:undefined;
 if(more)children.push(task(t.batch_id,t.stream,t.kind,{...t.params,page:t.params.page+1},audit?Number(t.priority):0));
 const result:PageResult={total:e.total,ids:validIds,...(identities?{identities}:{})};
 if(t.kind==='contracts'){
  result.items=redactPayload(e.items,'award-contracts:v1') as Record<string,unknown>[];
  // The tag is part of the hashed payload: raw dedup keys on (source, external id, hash) only,
  // so an identical ordinary archive never swallows the audit row, nor the audit a later ordinary one.
  if(!more)docs.push(audit?document('awards',t.params.noticeId!,CONTRACTS_AUDIT_VERSION,{caNoticeId:t.params.noticeId,total:e.total,items:contractItems,audit:{tag:audit}})
   :document('awards',t.params.noticeId!,'award-contracts:v1',{caNoticeId:t.params.noticeId,total:e.total,items:contractItems}));
 }
 return {status:'complete',result,docs,children};
}
