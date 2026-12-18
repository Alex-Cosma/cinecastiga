import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {task,planResponse,type PageResult} from './plan.js';
import {cpvChildren} from './da-partition.js';
import {DA_AWARD_PAGE_SIZE,DA_AWARD_VERSION,daAwardFilter,daAwardTask} from './da-award.js';
import {DA_AWARD_BACKFILL_PRIORITY} from './da-award-backfill.js';
import {PARSERS} from '../normalize/parsers.js';
const day='2026-12-15',scan='2026-12-16';
const root=daAwardTask('fixture',day,scan,10);
const rows=(n:number,from=0,cpv?:string)=>Array.from({length:n},(_,i)=>({noticeNo:`ADV${from+i}`,...(cpv?{cpvCode:`${cpv} - Titlu`}:{})}));
const done=(total:number,pages:number):PageResult[]=>Array.from({length:pages},()=>({total,ids:[]}));
describe('award notices of direct acquisitions: raw list per publication day',()=>{
 it('lists one day, online and offline, with the portal filter',()=>{
  expect(root).toMatchObject({stream:'da',kind:'da-award',priority:10,params:{from:day,to:day,awardScan:scan,page:0}});
  expect(daAwardFilter(root)).toEqual({pageIndex:0,pageSize:DA_AWARD_PAGE_SIZE,publicationDateStart:day,publicationDateEnd:day});
  expect(daAwardFilter(task('fixture','da','da-award',{...root.params,awardCpv:'33',page:2}))).toMatchObject({pageIndex:2,cpvCodeText:'33'});
  expect(daAwardFilter(root)).not.toHaveProperty('isOnline');
 });
 it('archives every answer whole, with the request, and plans no detail',()=>{
  const answer={total:2,items:rows(2),searchTooLong:false};
  const p=planResponse(root,answer,[],day);
  expect(p.status).toBe('complete');expect(p.children).toEqual([]);
  expect(p.docs).toEqual([{source:'elicitatie',externalId:`da-award-list:${day}:all:0`,endpointVersion:DA_AWARD_VERSION,
   payload:{request:expect.objectContaining({pageIndex:0,pageSize:100,publicationDateStart:day,publicationDateEnd:day,isOnline:null,cpvCodeText:null}),answer}}]);
  const empty=planResponse(root,{total:0,items:[]},[],day);
  expect(empty.status).toBe('complete');expect(empty.docs).toHaveLength(1);
 });
 it('pages through the answer, one task per page, and checks the pages against the total',()=>{
  const total=250;
  const first=planResponse(root,{total,items:rows(100)},[],day);
  expect(first.children).toHaveLength(1);
  const second=first.children[0]!;
  expect(second).toMatchObject({kind:'da-award',partition:root.partition,priority:10,params:{page:1,awardScan:scan}});
  expect(second.key).not.toBe(root.key);
  const p2=planResponse(second,{total,items:rows(100,100)},done(total,1),day);
  expect(p2.docs[0]!.externalId).toBe(`da-award-list:${day}:all:1`);
  const third=p2.children[0]!;
  const p3=planResponse(third,{total,items:rows(50,200)},done(total,2),day);
  expect(p3.children).toEqual([]);expect(p3.docs[0]!.externalId).toBe(`da-award-list:${day}:all:2`);
  expect(()=>planResponse(third,{total,items:rows(49,200)},done(total,2),day)).toThrow('Numărul');
  expect(()=>planResponse(third,{total:251,items:rows(50,200)},done(total,2),day)).toThrow('Totalul');
  expect(()=>planResponse(third,{total,items:rows(50,200)},done(total,1),day)).toThrow('Lipsește');
  expect(()=>planResponse(root,{total:300,items:rows(101)},[],day)).toThrow('Dimensiunea');
 });
 it('splits a day that is too long by CPV prefix, archiving the capped answer as evidence',()=>{
  for(const answer of [{total:2000,items:rows(100),searchTooLong:true},{total:2400,items:rows(100),searchTooLong:false}]){
   const p=planResponse(root,answer,[],day);
   expect(p.status).toBe('split');
   expect(p.docs.map(d=>d.externalId)).toEqual([`da-award-list:${day}:all:0`]);
   expect(p.children.map(c=>c.params.awardCpv)).toEqual(cpvChildren());
   expect(p.children.every(c=>c.kind==='da-award'&&c.params.page===0&&c.params.from===day&&c.params.awardScan===scan&&c.priority===10)).toBe(true);
   expect(new Set(p.children.map(c=>c.partition)).size).toBe(p.children.length);
  }
  // Every catalogue code belongs to exactly one first-level child.
  const codes=JSON.parse(readFileSync(new URL('../../../../packages/db/seed/cpv_2008.json',import.meta.url),'utf8')) as {code:string}[];
  const children=planResponse(root,{total:2000,items:[],searchTooLong:true},[],day).children;
  for(const {code} of codes)expect(children.filter(c=>code.startsWith(c.params.awardCpv!))).toHaveLength(1);
 });
 it('refines a prefix only with evidence that SEAP applies the filter, and stops at one code',()=>{
  const leaf=(awardCpv:string)=>task('fixture','da','da-award',{...root.params,awardCpv});
  const p=planResponse(leaf('33'),{total:2000,items:rows(100,0,'33690000-3'),searchTooLong:true},[],day);
  expect(p.children.map(c=>c.params.awardCpv)).toEqual(cpvChildren('33'));
  expect(p.docs[0]!.externalId).toBe(`da-award-list:${day}:33:0`);
  expect(()=>planResponse(leaf('33'),{total:2000,items:rows(100),searchTooLong:true},[],day)).toThrow('nu poate fi verificat');
  expect(()=>planResponse(leaf('33'),{total:2,items:rows(2,0,'45000000-7')},[],day)).toThrow('Filtrul CPV nu este respectat');
  expect(()=>planResponse(leaf('33690000'),{total:2000,items:rows(100,0,'33690000-3'),searchTooLong:true},[],day)).toThrow('O singură zi');
  expect(()=>planResponse(root,{total:2000,items:rows(1,0,'99999999-9'),searchTooLong:true},[],day)).toThrow('nomenclatorului');
  // A complete leaf keeps rows of other codes that only contain the prefix: overlap is expected and archived as is.
  expect(planResponse(leaf('33'),{total:1,items:rows(1,0,'15332290-3')},[],day).docs).toHaveLength(1);
 });
 it('rejects an invalid envelope, a page that turns too long and invalid scopes',()=>{
  for(const bad of [null,{},{total:-1,items:[]},{total:1,items:[1]},{total:1.5,items:[]},{total:1,items:{}}])expect(()=>planResponse(root,bad,[],day)).toThrow('Structură');
  const second=task('fixture','da','da-award',{...root.params,page:1});
  expect(()=>planResponse(second,{total:2000,items:[],searchTooLong:true},done(150,1),day)).toThrow('Totalul');
  expect(()=>task('fixture','da','da-award',{...root.params,to:'2026-12-16'})).toThrow('singură zi');
  expect(()=>task('fixture','da','da-award',{from:day,to:day,page:0})).toThrow('singură zi');
  expect(()=>task('fixture','da','da-award',{...root.params,from:'2026-02-30',to:'2026-02-30'})).toThrow('singură zi');
  expect(()=>task('fixture','awards','da-award',root.params)).toThrow('singură zi');
  expect(()=>task('fixture','da','da-award',{...root.params,awardCpv:'99'})).toThrow('nomenclator');
  expect(()=>task('fixture','da','da-award',{...root.params,authorityId:7})).toThrow('alte filtre');
  expect(()=>task('fixture','da','da',{from:day,to:day,page:0,awardScan:scan})).toThrow('aparțin doar');
 });
 it('is read by its own normalizer, under the exact archive version (stage 2, 18 December 2026)',()=>{
  expect(Object.keys(PARSERS).filter(k=>k.startsWith('da-award'))).toEqual([DA_AWARD_VERSION]);
 });
 it('lists the catalogue notices of a day apart: filter, archive key and identity of their own',()=>{
  const online=daAwardTask('fixture',day,scan,10,{online:true});
  expect(online.params.awardOnline).toBe(true);
  expect(daAwardFilter(online)).toMatchObject({isOnline:true,publicationDateStart:day});
  expect(daAwardFilter(root)).not.toHaveProperty('isOnline');
  expect(online.key).not.toBe(root.key);
  const plan=planResponse(online,{total:1,items:[{daAwardNoticeId:1}]},[],day);
  expect(plan.docs[0]!.externalId).toBe(`da-award-list:${day}:online:all:0`);
  expect((plan.docs[0]!.payload as {request:{isOnline:unknown}}).request.isOnline).toBe(true);
  // A split keeps the filter.
  expect(planResponse(online,{total:2000,items:[],searchTooLong:true},[],day).children.every(c=>c.params.awardOnline===true)).toBe(true);
  expect(()=>task('fixture','da','da-award',{...online.params,awardOnline:false as unknown as true})).toThrow('nevalidă');
  expect(()=>task('fixture','da','da',{from:day,to:day,page:0,awardOnline:true})).toThrow('aparțin doar');
 });
 it('keeps nightly scans, backfill scans and the DA list in separate identities',()=>{
  expect(daAwardTask('fixture',day,'2026-12-17',10).key).not.toBe(root.key);
  const backfill=daAwardTask('fixture',day,scan,DA_AWARD_BACKFILL_PRIORITY,{backfill:true});
  expect(backfill.key).not.toBe(root.key);expect(backfill.params.backfill).toBe(true);expect(backfill.priority).toBe(55);
  expect(planResponse(backfill,{total:2000,items:[],searchTooLong:true},[],day).children.every(c=>c.priority===55&&c.params.backfill===true)).toBe(true);
  expect(task('fixture','da','da',{from:day,to:day,page:0}).key).not.toBe(root.key);
 });
});
