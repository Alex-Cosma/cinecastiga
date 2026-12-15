import {createDb,type DbSql} from '@seap/db';
import {daUrl,awardUrl} from '../elicitatie';
import {aliasQueries} from '../ask/entity-alias';
import {entityIntent} from './entity-intent';
import {passage} from './passage';
import {titleTsquery,trailingCounty,wordForms} from './words';
import {rankPlaces,type UatRow} from './places';
import {placesAround,type PlaceAround} from './around';
import {COUNTIES} from '../counties';
import {buildPlaces} from '../intent/places';
import {localityInstitutions} from '../locality-institutions';
import {fold,PAGE_SIZE,periodWindow,type TopicScope,type TopicLocality,type Place,type TopicResult,type TopicDocumentsResult,type AcquisitionHit,type DocumentHit,type EntityHit} from './shared';
export class TopicInputError extends Error {}
export function topicFailure(e:unknown,slow:string){
 if(e instanceof TopicInputError)return Response.json({error:e.message},{status:400});
 const code=(e as {code?:string}).code;console.error('Topic search failed',code??'query');
 return Response.json({error:code==='57014'?slow:'Căutarea nu este disponibilă momentan. Încearcă din nou în câteva momente.'},{status:503});
}
const globalSql=globalThis as unknown as {topicSql?:DbSql};
const db=()=>globalSql.topicSql??=createDb().sql;
export const countyPlaces:Place[]=COUNTIES.map(name=>({id:`county:${fold(name)}`,name,detail:name==='București'?'Municipiul București':'Județ',kind:'county'}));
const local=(r:Record<string,any>):Place=>({id:`uat:${r.siruta}`,name:r.name,detail:`${({1:'Municipiu',2:'Oraș',3:'Comună',4:'Municipiu',9:'Municipiu'} as Record<string,string>)[r.tip]??'Localitate'} · ${r.county}`,kind:'locality'});
// The locality catalogue (about 3,200 rows) is matched in memory: typos and missing diacritics (lib/topic-search/places).
const uatCache=globalThis as unknown as {topicUats?:{at:number;rows:Promise<UatRow[]>}};
const UAT_CACHE_MS=60*60*1000;
function uatRows():Promise<UatRow[]>{
 const hit=uatCache.topicUats;if(hit&&Date.now()-hit.at<UAT_CACHE_MS)return hit.rows;
 const rows=db()<UatRow[]>`select siruta,name,county,tip,population from reference.uat`.then(r=>[...r]);
 uatCache.topicUats={at:Date.now(),rows};rows.catch(()=>{if(uatCache.topicUats?.rows===rows)delete uatCache.topicUats;});
 return rows;
}
/**
 * A locality as the gazetteer spells it (RPL 2021, with diacritics), as the town hall dialog shows it (UX audit Z1-16):
 * „ORAŞ CISNADIE · Oraș · sibiu” becomes „Cisnădie · Oraș · Sibiu”. Matching keeps using the registry's rows.
 */
const TIP_CODE:Record<string,string>={Municipiu:'1','Oraș':'2','Comună':'3'};
export function shownPlace(p:Place):Place{
 if(p.kind!=='locality')return p;
 const siruta=Number(p.id.slice(4)),[kind='',county='']=p.detail.split(' · ');
 const entry=buildPlaces([{siruta,name:p.name,tip:TIP_CODE[kind]??'3',county}]).find(e=>e.siruta===siruta);
 return entry?{...p,name:entry.name.replace(/^(?:Municipiul|Orașul|Comuna)\s+/,''),detail:`${kind} · ${entry.county}`}:p;
}
export async function topicPlaces(term:string):Promise<Place[]> {
 const word=fold(term.trim()).slice(0,100);
 if(word.length<2)return rankPlaces(word,countyPlaces,[]);
 return rankPlaces(word,countyPlaces,await uatRows()).map(shownPlace);
}
/** The places around a place, in the gazetteer's spelling (lib/topic-search/around.ts); null when the place is unknown. */
export async function topicPlacesAround(id:string):Promise<PlaceAround|null>{
 if(!id)return null;
 const around=placesAround(id,id==='county:bucuresti'?[]:await uatRows());
 return around&&{...around,inside:around.inside.map(shownPlace)};
}
export async function resolvePlace(id:string):Promise<Place|null>{
 if(!id)return null;if(id.startsWith('county:'))return countyPlaces.find(p=>p.id===id)??null;
 const rows=await db()`select siruta,name,county,tip from reference.uat where siruta=${Number(id.slice(4))}`;return rows[0]?shownPlace(local(rows[0])):null;
}
/**
 * A locality's institutions (owner, 13 November 2026), or only its town hall („Doar primăria”): the identities beside the
 * index's own uat_siruta (which holds the town hall's strictly associated identities). Null when the place is no locality.
 */
type Others=string[]|null;
async function placeOthers(s:TopicScope):Promise<{others:Others;locality:TopicLocality|null}>{
 if(!s.place.startsWith('uat:'))return {others:null,locality:null};
 const l=await localityInstitutions(db(),Number(s.place.slice(4)));
 const locality={townHall:l.townHall.length,groups:[...(l.townHall.length?[{kind:'primarie' as const,name:'Primăria'}]:[]),...l.groups.map(g=>({kind:g.kind,name:g.name}))]};
 return {others:s.hall?l.townHall:[...l.townHall,...l.groups.flatMap(g=>g.ids)],locality};
}
function scopeSql(q:DbSql,s:TopicScope,others:Others=null){
 let where=q`true`;
 if(s.place.startsWith('county:'))where=q`${where} and a.county=${s.place.slice(7)}`;
 if(s.place.startsWith('uat:'))where=others?.length?q`${where} and (a.uat_siruta=${Number(s.place.slice(4))} or a.authority_id=any(${others}::bigint[]))`:q`${where} and a.uat_siruta=${Number(s.place.slice(4))}`;
 where=q`${where}${periodSql(q,s)}`;
 if(s.type!=='all')where=q`${where} and a.kind=${s.type}`;
 return where;
}
/**
 * The period of a selection: the years, and inside them the months when the address carries them (owner, 23 November
 * 2026). A record's day is text („2024-12-03”, „2024-12-03 14:20”), so its month is its first seven characters, compared
 * byte by byte; a record without a day is in no month.
 */
function periodSql(q:DbSql,s:TopicScope){
 const w=s.from?periodWindow(s.from,s.to):null;
 if(!w)return q``;
 const years=q` and a.year between ${w.yearFrom} and ${w.yearTo}`;
 return w.monthFrom===undefined?years:q`${years} and left(a.date,7) collate "C" between ${s.from} and ${s.to}`;
}
/** Whole words by their base, alternatives with „sau” (words.ts titleTerms); the phrase mode keeps the order as typed. */
function titleQuery(q:DbSql,s:TopicScope){
 const terms=titleTsquery(s.q);
 return s.match==='phrase'?q`phraseto_tsquery('simple',unaccent(${s.q}))`:terms?q`to_tsquery('simple',${terms})`:q`plainto_tsquery('simple',unaccent(${s.q}))`;
}
async function bounded<T>(fn:(q:DbSql)=>Promise<T>):Promise<T>{
 return await db().begin(async tx=>{const q=tx as unknown as DbSql;await q`set local statement_timeout='15000'`;
  // The values are planned as written: after a connection's fifth run of a statement Postgres may keep one plan for any
  // values, which took 15 s on a common subject and a year or a month („medicamente 2024”; 23 November 2026).
  await q`set local plan_cache_mode=force_custom_plan`;return fn(q);}) as T;
}
async function acquisitions(s:TopicScope,others:Others=null):Promise<TopicResult['acquisitions']>{return bounded(async q=>{
 const ts=titleQuery(q,s);
 const where=q`${scopeSql(q,s,others)} and a.search @@ ${ts}`;
 const [count]=await q`select count(*)::int total from marts.topic_acquisitions a where ${where}`;
 const limit=s.tab==='all'?3:PAGE_SIZE,offset=s.tab==='all'?0:(s.page-1)*PAGE_SIZE;
 const order=s.order==='value'?q`a.value desc nulls last,a.date desc nulls last,a.id`:q`a.date desc nulls last,a.id`;
 const rows=await q`with selected as (select a.* from marts.topic_acquisitions a where ${where} order by ${order} limit ${limit} offset ${offset})
 select a.*,e.name_display authority_name,
  array(select x.name_display from core.entities x where x.id=any(a.supplier_ids) order by x.name_display,x.id) suppliers,
  array(select x.id::text from core.entities x where x.id=any(a.supplier_ids) order by x.name_display,x.id) supplier_ids_named,
  case when a.kind='da' then d.da_code else c.contract_no end code,c.ca_notice_contract_id::text nid,c.ca_notice_id::text notice_id,
  a.kind='contracts' and exists(select 1 from marts.contract_transactions_held h where h.contract_id=a.ref_id) value_held
 from selected a left join core.entities e on e.id=a.authority_id
 left join core.contracts c on a.kind='contracts' and c.id=a.ref_id
 left join core.direct_acquisitions d on a.kind='da' and d.sicap_da_id=a.ref_id
 order by ${order}`;
 const hits:AcquisitionHit[]=rows.map(r=>{const sourceUrl=r.kind==='da'?daUrl(String(r.ref_id)):awardUrl(String(r.notice_id));
 return {id:r.id,kind:r.kind,title:r.title||'Titlu neprecizat în sursă',date:r.date,value:r.value,authorityId:r.authority_id?.toString()??null,authorityName:r.authority_name,suppliers:r.suppliers,supplierIds:r.supplier_ids_named,county:r.county,code:r.code,href:r.kind==='da'?`/achizitii/${r.ref_id}`:`/contracte/${r.nid}`,sourceUrl,...(r.value_held===true?{valueHeld:true}:{})};});
 return {total:Number(count!.total),hits};
 });}
// Only public archive tables. Map document procedures by source identity AND buyer,
// just as the contract reader does; never by a similar title or filename.
// One statement per request: the notice→procedure link is computed once per
// notice (not per file, not once per count/rows/coverage), and the text match
// uses the GIN index on app.document_page_search (migration 0079).
async function documentSearch(s:TopicScope,others:Others=null):Promise<Omit<TopicDocumentsResult,'scope'>>{
 // A procedure-document link is always to a contract; direct acquisitions have none.
 if(s.type==='da')return {documents:{total:0,hits:[]},coverage:{known:0,ready:0,pages:0}};
 return bounded(async q=>{
 const ts=titleQuery(q,s);
 const match=s.q?q`p.search @@ ${ts}`:q`false`;
 const limit=s.tab==='documents'?PAGE_SIZE:2,offset=s.tab==='documents'?(s.page-1)*PAGE_SIZE:0;
 const [r]=await q`with linked as materialized (
  select n.key,n.notice_no,n.title notice_title,n.url,l.ref_id from app.document_notices n
  join core.notices cn on cn.c_notice_id=case when n.notice_id ~ '^[1-9][0-9]{0,17}$' then n.notice_id::bigint end and cn.sys_notice_type_id=n.notice_type
  join raw.raw_documents nr on nr.id=cn.raw_id
  join lateral (select a.ref_id from marts.topic_acquisitions a where a.kind='contracts'
   and a.authority_id=cn.authority_entity_id and a.procedure_id=nr.payload->>'procedureId'
   and ${scopeSql(q,s,others)} order by a.ref_id limit 1) l on true
  where exists(select 1 from app.procurement_documents d where d.notice_key=n.key)
 ),sources as materialized (
  select d.id,d.filename,d.processed_at is not null and d.pdf_hash is not null and (d.privacy_hold is null or d.privacy_hold='released') ready,l.notice_no,l.notice_title,l.url,l.ref_id
  from app.procurement_documents d join linked l on l.key=d.notice_key
 ),matches as materialized (
  select s.id,p.page from sources s join app.document_page_search p on p.document_id=s.id where s.ready and ${match}
 ),selected as (
  select id,array_agg(page order by page) pages from matches group by id order by id limit ${limit} offset ${offset}
 )
 select (select count(*)::int from sources) known,(select count(*)::int from sources where ready) ready,
  (select count(*)::int from app.document_pages p join sources s on s.id=p.document_id where s.ready) pages,
  (select count(distinct id)::int from matches) total,
  coalesce((select json_agg(h order by h.id) from (
   select x.id,src.filename,x.pages[1] page,x.pages,p.text,p.method,src.notice_no,src.notice_title,src.url,c.ca_notice_contract_id::text contract_id
   from selected x join sources src on src.id=x.id join app.document_pages p on p.document_id=x.id and p.page=x.pages[1]
   join core.contracts c on c.id=src.ref_id) h),'[]'::json) hits`;
 const hits:DocumentHit[]=(r!.hits as Record<string,any>[]).map(h=>({id:h.id,filename:h.filename,page:h.page,pages:h.pages,text:passage(h.text,s.q),method:h.method,noticeNo:h.notice_no,noticeTitle:h.notice_title,sourceUrl:h.url,contractId:h.contract_id}));
 return {documents:{total:Number(r!.total),hits},coverage:{known:Number(r!.known),ready:Number(r!.ready),pages:Number(r!.pages)}};
 });
}
/** Legal forms and connectors a registry name leaves out: „SC Strabag SRL” is stored as „strabag”. */
const LEGAL_FORM=new Set(['sc','srl','sa','s','r','l','srlv','pfa','ii','if','snc','scs','ra','ltd','gmbh']);
const NAME_NOISE=new Set([...LEGAL_FORM,'de','din','al','a','ale','si','la','pentru','lui','cu','in','cui','cif']);
/** The words a name must contain: legal forms and connectors dropped (unless nothing else is left). */
export function nameTerms(phrase:string):string[]{
 const words=phrase.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
 const kept=words.filter(w=>!NAME_NOISE.has(w));
 return kept.length?kept:words;
}
/** A word of one or two letters joined to the next one („dr max” → „drmax”, „e on energie” → „eon energie”). */
export function glue(words:string[]):string[]{
 const out:string[]=[];
 for(let i=0;i<words.length;i++){const w=words[i]!;if(w.length<=2&&i+1<words.length){out.push(w+words[i+1]);i++;}else out.push(w);}
 return out;
}
/**
 * One name word: at the start of a word of the name, never inside one („anaf” is not BANAFOREST), short words and small
 * numbers only whole („1” is not the „1” inside a CUI or „Sector 4”'s code), a CUI only from six digits.
 */
function termSql(q:DbSql,t:string,exact=false){
 const whole=q`(e.name_normalized=${t} or e.name_normalized like ${t+' %'} or e.name_normalized like ${'% '+t} or e.name_normalized like ${'% '+t+' %'})`;
 if(/^\d+$/.test(t))return t.length>=6?q`(e.cui_canonical like ${t+'%'} or ${whole})`:whole;
 if(t.length<=3)return whole;
 // a subject's word, whole and in its forms: „crăciun” is no „Crăciunești”, „flori” no „Florian” (re-judging, 10 November 2026)
 if(exact)return q`(e.name_normalized ~ ${`(^| )(${wordForms(t).join('|')})( |$)`})`;
 return q`(e.name_normalized like ${t+'%'} or e.name_normalized like ${'% '+t+'%'})`;
}
async function entities(s:TopicScope,others:Others=null):Promise<TopicResult['entities']>{return bounded(async q=>{
 // Existing trigram index on canonical normalized names; all query terms required.
 const terms=fold(s.q).split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0,30);
 if(!terms.length)return {total:0,hits:[],suggestions:[]};
 const intent=entityIntent(s.q);
 let name=q`false`;
 const typedNames:string[]=[];
 // „ sau ” separates alternatives, as in the titles (words.ts titleTerms)
 for(const phrase of fold(s.q).split(/\s+sau\s+/).flatMap(part=>aliasQueries(part))){
  const words=nameTerms(phrase);
  if(!words.length)continue;
  typedNames.push(words.join(' '));
  let variant=q`true`;
  if(s.match==='phrase')variant=q`(e.name_normalized like ${'%'+words.join(' ')+'%'} or e.cui_canonical like ${'%'+words.join(' ')+'%'})`;
  else for(const term of words)variant=q`${variant} and ${termSql(q,term,s.names==='exact')}`;
  name=q`${name} or (${variant})`;
  const placed=s.match==='words'?trailingCounty(words):null;
  if(placed){let inCounty=q`true`;for(const term of placed.rest)inCounty=q`${inCounty} and ${termSql(q,term,s.names==='exact')}`;
   name=q`${name} or (${inCounty} and translate(lower(coalesce(e.county,'')),'-',' ')=${placed.county})`;}
  // short words glued in the registry („Dr. Max” is stored as „drmax”, „E.ON” as „eon”)
  const glued=glue(words);
  if(s.match!=='phrase'&&glued.join(' ')!==words.join(' ')){let alt=q`true`;for(const term of glued)alt=q`${alt} and ${termSql(q,term,s.names==='exact')}`;name=q`${name} or (${alt})`;}
 }name=q`(${name})`;
 if(intent.cui)name=q`(${name} or e.cui_canonical=${intent.cui})`;
 const typed=typedNames[0]??intent.name;
 // the name as typed, connectors kept and legal forms dropped, as registry names are stored („… de Urgenta Bucuresti”)
 const asTyped=[...new Set([intent.name,intent.name.split(' ').filter(w=>!LEGAL_FORM.has(w)).join(' '),typed])].filter(Boolean);
 // Rank identity relevance before spending. A large unrelated institution must
 // not outrank an exact name/CUI just because it has more procurement.
 let authorityName=q`false`;
 for(const candidate of intent.authorityNames)authorityName=q`${authorityName} or e.name_normalized=${candidate} or e.name_normalized like ${candidate+' %'}`;
 const rank=q`case when e.cui_canonical=${intent.cui} then 100
   when e.name_normalized=any(${asTyped}::text[]) then 90
   when ep.role='authority' and (${authorityName}) then 80 else 0 end`;
 const search=async(nameSql:typeof name,order:typeof name)=>{
 let activity=q`true`;
 if(s.place||s.from||s.type!=='all'){
  // Who has records in the selection: the name candidates first, then their records in one indexed pass each way.
  // A correlated exists() per candidate made Postgres scan every record of the year for each firm („catering 2025”:
  // 31 s, timeout; owner probe, 10 November 2026); this takes a quarter of a second.
  const active=await q`with cand as materialized (select e.id,ep.role from core.entities e join marts.entity_profile ep on ep.entity_id=e.id where ${nameSql} and (${s.role}='' or ep.role=${s.role}))
   select c.id::text id,c.role from cand c where c.role='authority' and exists(select 1 from marts.topic_acquisitions a where ${scopeSql(q,s,others)} and a.authority_id=c.id)
   union
   select c.id::text id,c.role from cand c join (select distinct unnest(a.supplier_ids) id from marts.topic_acquisitions a
    where ${scopeSql(q,s,others)} and a.supplier_ids && (select coalesce(array_agg(id),'{}') from cand where role='supplier')) x on x.id=c.id where c.role='supplier'`;
  const ids=(role:string)=>active.filter(r=>r.role===role).map(r=>String(r.id));
  activity=q`((ep.role='authority' and e.id=any(${ids('authority')}::bigint[])) or (ep.role='supplier' and e.id=any(${ids('supplier')}::bigint[])))`;
 }
 const where=q`${nameSql} and ${activity} and (${s.role}='' or ep.role=${s.role})`;
 const [count]=await q`select count(distinct e.id)::int total from core.entities e join marts.entity_profile ep on ep.entity_id=e.id where ${where}`;
 const limit=s.tab==='all'?3:PAGE_SIZE,offset=s.tab==='all'?0:(s.page-1)*PAGE_SIZE;
 // Among equal matches the larger entity first: a firm by its own total (what it won alone plus the whole value of what
 // it won with other winners), an institution by its total (on its row the two joint columns mean nothing).
 const rows=await q`select e.id::text id,e.name_display name,e.cui_canonical cui,e.county,array_agg(distinct ep.role) roles,max(${rank}) match_rank from core.entities e join marts.entity_profile ep on ep.entity_id=e.id
 where ${where} group by e.id order by ${order},max(case when ep.role='supplier' then ep.total_ron_full-ep.joint_ron_part+ep.joint_ron_full else ep.total_ron_full end) desc nulls last,e.id limit ${limit} offset ${offset}`;
 return {total:Number(count!.total),rows};
 };
 let found=await search(name,q`max(${rank}) desc`),approximate=false;
 // Nothing by name: the closest names, said as such („Strabac” → Strabag; owner probe, 10 November 2026).
 // only for a short name: a whole sentence has no closest name, only noise
 if(!found.total&&s.match==='words'&&s.names!=='exact'&&!intent.cui&&typed.length>=4&&typed.split(' ').length<=3){
  found=await search(q`(e.name_normalized % ${typed})`,q`max(similarity(e.name_normalized,${typed})) desc`);
  approximate=found.total>0;
 }
 const hits=found.rows.map(({match_rank,...entity})=>entity) as unknown as EntityHit[];
 return {total:found.total,hits,suggestions:s.tab==='all'&&!approximate?hits.filter((_,i)=>Number(found.rows[i]!.match_rank)>0):[],...(approximate?{approximate:true as const}:{})};
 });}
/** The titles at a locality's institutions other than its town hall. */
async function otherTitles(s:TopicScope):Promise<number>{
 const {others}=await placeOthers({...s,hall:false});
 if(!others?.length)return 0;
 return bounded(async q=>{
  const where=q`a.authority_id=any(${others}::bigint[]) and a.search @@ ${titleQuery(q,s)}${periodSql(q,s)}${s.type!=='all'?q` and a.kind=${s.type}`:q``}`;
  const [row]=await q`select count(*)::int n from marts.topic_acquisitions a where ${where}`;
  return Number(row!.n);
 });
}
async function checkedPlace(s:TopicScope){
 const place=await resolvePlace(s.place);if(s.place&&!place)throw new TopicInputError('Localitatea sau județul ales nu există în catalog. Alege din sugestii.');return place;
}
/** Titles, institutions and firms. Fast: never waits for document text. */
export async function searchTopics(s:TopicScope):Promise<TopicResult>{
 const place=await checkedPlace(s);
 const [state]=await db()`select built_at,records,titled_records from marts.topic_search_state where id=1`;
 if(!state)throw Error('Indexul de achiziții este în curs de pregătire. Încearcă din nou după finalizarea indexării.');
 const empty={total:0,hits:[]};
 const {others,locality}=await placeOthers(s);
 const [a,e]=await Promise.all([s.q?acquisitions(s,others):empty,s.q?entities(s,others):empty]);
 // „Doar primăria” with no title: how many the locality's other institutions have (mockup C, owner 13 November 2026)
 const elsewhere=s.q&&s.hall&&locality&&!a.total?await otherTitles(s):undefined;
 return {scope:s,place,acquisitions:a,entities:e,builtAt:new Date(state.built_at).toISOString(),titleCoverage:{total:Number(state.records),searchable:Number(state.titled_records)},locality,...(elsewhere?{elsewhere}:{})};
}
/** Prepared document pages linked to the selection; requested separately by the page. */
export async function searchTopicDocuments(s:TopicScope):Promise<TopicDocumentsResult>{
 await checkedPlace(s);
 return {scope:s,...await documentSearch(s,(await placeOthers(s)).others)};
}
