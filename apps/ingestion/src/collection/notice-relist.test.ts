import {describe,expect,it} from 'vitest';
import {planResponse,task} from './plan.js';
import {isTransientListFailure,relistTask} from './notice-relist.js';

const day='2026-12-16';
const row=(id:number)=>({caNoticeId:id,noticeId:id+1000,noticeNo:`CAN${id}`,sysNoticeTypeId:3,sysNoticeVersionId:2,noticeStateDate:`${day}T12:00:00+02:00`});
describe('a notice day listed again from its first page (22 December 2026)',()=>{
 it('has its own partition per label and starts at page 0',()=>{
  const first=task('b','awards','list',{from:day,to:day,page:0});
  const again=relistTask('b','awards',day,'2026-12-22');
  expect(again.partition).toBe(`${first.partition}:relist:2026-12-22`);
  expect(again.key).toBe(`${first.partition}:relist:2026-12-22:0`);
  expect(again.params).toEqual({from:day,to:day,page:0,relist:'2026-12-22'});
  expect(again.priority).toBe(10);
  // An operator's label carries the hour; a later night is another partition again.
  expect(relistTask('b','tenders',day,'2026-12-22T14').partition).toBe(`tenders:list::${day}:${day}:relist:2026-12-22T14`);
  expect(relistTask('b','awards',day,'2026-12-23').partition).not.toBe(again.partition);
 });
 it('is refused outside the list of one day of award or participation notices',()=>{
  expect(()=>task('b','awards','detail',{noticeId:1,page:0,relist:'2026-12-22'})).toThrow();
  expect(()=>task('b','da','da',{authorityId:1,from:day,to:day,page:0,relist:'2026-12-22'})).toThrow();
  expect(()=>task('b','awards','list',{from:day,to:'2026-12-17',page:0,relist:'2026-12-22'})).toThrow();
  expect(()=>task('b','awards','list',{from:day,to:day,page:0,inventoryOnly:true,relist:'2026-12-22'})).toThrow();
  expect(()=>task('b','awards','list',{from:day,to:day,page:0,relist:'tonight'})).toThrow();
  expect(()=>task('b','awards','list',{from:day,to:day,page:0,relist:''})).toThrow();
 });
 it('pages inside its own partition and gives the notices the same detail and contract tasks as the first listing',()=>{
  const items=Array.from({length:100},(_,i)=>row(99770000+i));
  const original=planResponse(task('b','awards','list',{from:day,to:day,page:0}),{total:150,items},[],day);
  const again=relistTask('b','awards',day,'2026-12-22');
  const plan=planResponse(again,{total:150,items},[],day);
  const next=plan.children.filter(c=>c.kind==='list');
  expect(next).toHaveLength(1);
  expect(next[0]).toMatchObject({partition:again.partition,params:{from:day,to:day,page:1,relist:'2026-12-22'}});
  const keys=(children:typeof plan.children)=>children.filter(c=>c.kind!=='list').map(c=>c.key).sort();
  expect(keys(plan.children)).toEqual(keys(original.children));
  expect(keys(plan.children)).toHaveLength(200);
  // The second page counts only the pages of its own listing.
  const last=planResponse(next[0]!,{total:150,items:Array.from({length:50},(_,i)=>row(99770100+i))},[plan.result as {total:number;ids:number[]}],day);
  expect(last.children.filter(c=>c.kind==='list')).toHaveLength(0);
  expect((last.result as {ids:number[]}).ids).toHaveLength(50);
 });
 it('keeps its label when the total moves again and the day restarts',()=>{
  const again=relistTask('b','awards',day,'2026-12-22');
  const restart=task('b','awards','list',{...again.params,page:0,totalRestart:1});
  expect(restart.partition).toBe(`${again.partition}:restart:1`);
 });
 it('reads as transient only a request that did not get through and a total that moved',()=>{
  expect(isTransientListFailure('Cerere prin proxy eșuată; celelalte proxy-uri continuă.')).toBe(true);
  expect(isTransientListFailure('Cerere prin proxy eșuată după trei încercări. Restul colectării continuă.')).toBe(true);
  expect(isTransientListFailure('Totalul s-a modificat în timpul paginării; necesită reverificare.')).toBe(true);
  expect(isTransientListFailure('Totalul s-a modificat la reverificarea zilei.')).toBe(false);
  expect(isTransientListFailure('Structură de listă SEAP nevalidă.')).toBe(false);
  expect(isTransientListFailure('Worker întrerupt. Verifică răspunsul și arhiva înainte de reprogramare.')).toBe(false);
  expect(isTransientListFailure(null)).toBe(false);
 });
});
