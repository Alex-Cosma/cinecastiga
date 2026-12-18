import {daAwardNoticeListBody,type DaAwardNoticeListFilter} from '@seap/scraper-clients';
import {cpvChildren,isCataloguePrefix} from './da-partition.js';
import {PageTotalChangedError,task,type PageResult,type Task,type TaskPlan} from './plan.js';

/*
 * Award notices of direct acquisitions (SEAP's "anunțuri de atribuire" list, DaAwardNoticeCommon). A task lists one
 * publication day, online and offline together, pages through the answer and archives every answer whole, with the
 * exact request body, under `da-award-list:<day>:<cpv prefix|all>:<page>` (endpoint version DA_AWARD_VERSION). A
 * second task per day (`awardOnline`) lists only the notices SEAP marks as from the catalogue (isOnline), archived under
 * `da-award-list:<day>:online:<cpv prefix|all>:<page>`: the normalizer keeps those out of the totals, where the
 * catalogue's own record is counted (normalize/da-award-notices.ts). No task plans detail requests.
 *
 * When SEAP says the day is too long (searchTooLong, or a total at the window), the day is split by CPV prefix with
 * the DA list's catalogue partition: the source filter is a substring match, so each child is a superset of the codes
 * it leads and the children together cover the day. Answers of different prefixes overlap; the normalizer
 * deduplicates by the notice's own id.
 */export const DA_AWARD_VERSION='da-award-list:v1';
/** The largest page size the portal's own list page offers. */
export const DA_AWARD_PAGE_SIZE=100;
/** A total at or above this is treated like searchTooLong: the result window may be cut. */
export const DA_AWARD_WINDOW=2000;

const DAY=/^\d{4}-\d{2}-\d{2}$/;
export const isDay=(s:unknown):s is string=>typeof s==='string'&&DAY.test(s)&&new Date(`${s}T00:00:00Z`).toISOString().slice(0,10)===s;

export function validateDaAwardScope({stream,kind,params:p}:Pick<Task,'stream'|'kind'|'params'>){
 if(kind!=='da-award'){
  if(p.awardScan!==undefined||p.awardCpv!==undefined||p.awardOnline!==undefined)throw Error('Filtrele listei de anunțuri de atribuire AD aparțin doar acelei liste.');
  return;
 }
 if(stream!=='da'||!isDay(p.from)||p.from!==p.to||!isDay(p.awardScan)||!Number.isSafeInteger(p.page)||p.page<0)throw Error('Fereastra anunțurilor de atribuire AD trebuie să fie o singură zi.');
 if(p.daStrategy!==undefined||p.cpvPrefix!==undefined||p.daScan!==undefined||p.daFallback!==undefined||p.authorityId!==undefined||p.noticeId!==undefined||p.singlePageTotal!==undefined||p.inventoryOnly!==undefined||p.audit!==undefined||(p.backfill!==undefined&&p.backfill!==true))throw Error('Fereastra anunțurilor de atribuire AD nu primește alte filtre.');
 if(p.awardCpv!==undefined&&!isCataloguePrefix(p.awardCpv))throw Error('Filtrul CPV nu aparține nomenclatorului verificat.');
 if(p.awardOnline!==undefined&&p.awardOnline!==true)throw Error('Filtrul anunțurilor din catalog are o valoare nevalidă.');
}

/** One publication day; `scan` is the day the scan was planned, so each nightly or backfill scan has its own tasks.
 * `online` lists only the notices SEAP marks as coming from the catalogue (isOnline): the normalizer uses their ids to
 * keep those notices out of the totals, where the catalogue's own record is already counted. */
export function daAwardTask(batch:string,day:string,scan:string,priority:number,{backfill=false,online=false}:{backfill?:boolean;online?:boolean}={}):Task{
 return task(batch,'da','da-award',{from:day,to:day,awardScan:scan,page:0,...(online?{awardOnline:true as const}:{}),...(backfill?{backfill:true}:{})},priority);
}

export function daAwardFilter(t:Pick<Task,'params'>):DaAwardNoticeListFilter{
 const p=t.params;
 return {pageIndex:p.page,pageSize:DA_AWARD_PAGE_SIZE,publicationDateStart:p.from!,publicationDateEnd:p.to!,...(p.awardCpv?{cpvCodeText:p.awardCpv}:{}),...(p.awardOnline?{isOnline:true}:{})};
}

export const daAwardArchiveKey=(t:Pick<Task,'params'>)=>`da-award-list:${t.params.from}:${t.params.awardOnline?'online:':''}${t.params.awardCpv??'all'}:${t.params.page}`;

/** The leading code of a row's `cpvCode` text, when the row has one in the DA list's form ("33690000-3 - …"). */
const leadingCode=(row:Record<string,unknown>)=>typeof row.cpvCode==='string'&&/^\d{8}/.test(row.cpvCode)?row.cpvCode.slice(0,8):undefined;

export function planDaAward(t:Task,value:unknown,previous:PageResult[]):TaskPlan{
 validateDaAwardScope(t);
 const p=t.params,e=value as {total?:unknown;items?:unknown;searchTooLong?:unknown}|null;
 if(!e||typeof e!=='object'||!Array.isArray(e.items)||!Number.isSafeInteger(e.total)||Number(e.total)<0||e.items.some(i=>!i||typeof i!=='object'||Array.isArray(i)))throw Error('Structură de listă SEAP nevalidă.');
 const total=Number(e.total),items=e.items as Record<string,unknown>[];
 if(items.length>DA_AWARD_PAGE_SIZE)throw Error('Dimensiunea paginii depășește limita cerută.');
 // Rows that carry a code in the DA list's form must match the substring filter that was sent.
 const coded=items.filter(i=>leadingCode(i)!==undefined);
 if(p.awardCpv&&coded.some(i=>!String(i.cpvCode).includes(p.awardCpv!)))throw Error('Filtrul CPV nu este respectat.');
 const doc={source:'elicitatie',externalId:daAwardArchiveKey(t),endpointVersion:DA_AWARD_VERSION,payload:{request:daAwardNoticeListBody(daAwardFilter(t)),answer:value}};
 if(e.searchTooLong===true||total>=DA_AWARD_WINDOW){
  if(p.page!==0)throw new PageTotalChangedError();
  if(p.awardCpv?.length===8)throw Error('O singură zi și un singur cod CPV depășesc plafonul SEAP; necesită o partiționare verificată.');
  // Going below the first level needs evidence that SEAP applies the CPV filter here; codes outside the catalogue
  // would fall between the catalogue's children.
  if(p.awardCpv&&!coded.length)throw Error('Filtrul CPV nu poate fi verificat în răspuns; nu se împarte mai departe.');
  if(coded.some(i=>!isCataloguePrefix(leadingCode(i)!)))throw Error('Lista conține coduri CPV în afara nomenclatorului; necesită verificare.');
  const {totalRestart:_,...scope}=p;
  const children=cpvChildren(p.awardCpv).map(awardCpv=>task(t.batch_id,'da','da-award',{...scope,awardCpv,page:0},t.priority));
  return {status:'split',result:{total,ids:[]},docs:[doc],children};
 }
 if(previous.length!==p.page)throw Error('Lipsește o pagină anterioară din jurnal.');
 if(previous.some(r=>r.total!==total))throw new PageTotalChangedError();
 if(items.length!==Math.min(DA_AWARD_PAGE_SIZE,Math.max(0,total-p.page*DA_AWARD_PAGE_SIZE)))throw Error('Numărul de înregistrări nu corespunde totalului SEAP.');
 const more=(p.page+1)*DA_AWARD_PAGE_SIZE<total;
 return {status:'complete',result:{total,ids:[]},docs:[doc],children:more?[task(t.batch_id,'da','da-award',{...p,page:p.page+1},t.priority)]:[]};
}
