import {describe,expect,it} from 'vitest';
import {PageTotalChangedError,TOTAL_RESTART_LIMIT,planResponse,task} from './plan.js';
import {daAwardTask,planDaAward} from './da-award.js';

const day='2026-12-16';
describe('a day list whose total moves between pages (17 December 2026)',()=>{
 it('throws a typed error, for the catalogue, the notice lists and the award notices',()=>{
  const catalogue=task('b','catalogue','catalogue',{from:day,to:day,page:1});
  const items=Array.from({length:10},(_,i)=>({id:900+i}));
  expect(()=>planResponse(catalogue,{total:2011,items},[{total:2010,ids:Array.from({length:2000},(_,i)=>i+1)}],day)).toThrow(PageTotalChangedError);
  const award={...daAwardTask('b',day,'2026-12-17',10),params:{...daAwardTask('b',day,'2026-12-17',10).params,page:1}};
  expect(()=>planDaAward(award,{total:151,items:[],searchTooLong:false},[{total:150,ids:[]}])).toThrow(PageTotalChangedError);
  expect(()=>planDaAward(award,{total:2000,items:[],searchTooLong:true},[{total:150,ids:[]}])).toThrow(PageTotalChangedError);
 });
 it('gives each restart its own partition and refuses a restart count out of range',()=>{
  const first=task('b','awards','list',{from:day,to:day,page:0});
  const again=task('b','awards','list',{from:day,to:day,page:0,totalRestart:1});
  expect(again.partition).toBe(`${first.partition}:restart:1`);
  expect(again.key).not.toBe(first.key);
  expect(()=>task('b','awards','list',{from:day,to:day,page:0,totalRestart:TOTAL_RESTART_LIMIT+1})).toThrow();
  expect(()=>task('b','awards','detail',{noticeId:1,page:0,totalRestart:1})).toThrow();
 });
 it('drops the restart count from the CPV parts of a restarted award-notice day',()=>{
  const t=task('b','da','da-award',{...daAwardTask('b',day,'2026-12-17',10).params,totalRestart:1});
  const plan=planDaAward(t,{total:2000,items:[],searchTooLong:true},[]);
  expect(plan.status).toBe('split');
  expect(plan.children.length).toBeGreaterThan(0);
  expect(plan.children.every(c=>c.params.totalRestart===undefined)).toBe(true);
 });
});
