import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,it,expect} from 'vitest';
import type {CollectionStatus} from '@/lib/admin/collection';
import RecoveryOverview from './RecoveryOverview';
import {recoveryLine} from './model';
const snapshot=()=>({
 control:{paused:false,blocked_reason:null,paused_streams:[],maintenance:true,collection_during_maintenance:true,daily_limit:null},
 workers:[{alive:true,kind:'ingestion'}],quietWindow:{active:false},timeoutRetry:null,today:{attempts:10},
 recovery:{batch:{end_day:'2026-10-07',follow_latest:true}},
 forecast:{pending:100,failed:0,deferred:0,state:'learning',percent:null,knownPercent:50,minutesLow:5,minutesHigh:10,etaBasis:'known',rate:28800,completed:100,known:200,remainingLow:null,remainingHigh:null,calculatedAt:'2026-10-08T06:00:00Z'},
});
const render=(data:ReturnType<typeof snapshot>,stale=false)=>renderToStaticMarkup(createElement(RecoveryOverview,{data:data as unknown as CollectionStatus,stale}));
describe('recovery estimate while archive collection continues during maintenance',()=>{
 it('shows the measured ETA despite public maintenance',()=>{
  const html=render(snapshot());expect(html).toContain('rămase');expect(html).toContain('Încheiere estimată:');expect(html).not.toContain('Estimare suspendată');
 });
 it.each(['ordinary-maintenance','pause','block','quiet','no-worker','stale','daily-limit','stream-pause','retry'])('still suspends for %s',reason=>{
  const data=snapshot();
  if(reason==='ordinary-maintenance')data.control.collection_during_maintenance=false;
  if(reason==='pause')data.control.paused=true;
  if(reason==='block')Object.assign(data.control,{blocked_reason:'source failure'});
  if(reason==='quiet')data.quietWindow.active=true;
  if(reason==='no-worker')data.workers=[];
  if(reason==='daily-limit')Object.assign(data.control,{daily_limit:10});
  if(reason==='stream-pause')Object.assign(data.control,{paused_streams:['awards']});
  if(reason==='retry')Object.assign(data,{timeoutRetry:{task_id:'fixture'}});
  const html=render(data,reason==='stale');expect(html).toContain('Estimare suspendată');expect(html).not.toContain('Încheiere estimată:');
 });
});

it('shows empty executable queue as a gap, without a fictitious ETA',()=>{
 const data=snapshot();Object.assign(data.forecast,{pending:0,failed:7,deferred:51601,percent:null,knownPercent:78,minutesLow:null,minutesHigh:null});
 const html=render(data);expect(html).toContain('Nu mai sunt cereri executabile');expect(html).toContain('Colectarea nu este completă');expect(html).not.toContain('Încheiere estimată:');
});

describe('a part of the status that is still being read',()=>{
 it('keeps the section and its title, and says neither "no batch" nor a figure',()=>{
  for(const missing of ['forecast','recovery'] as const){
   const data=snapshot();delete (data as Partial<typeof data>)[missing];
   const html=render(data);
   expect(html).toContain('Recuperarea, în ansamblu');expect(html).toContain('Se calculează recuperarea…');expect(html).toContain('aria-busy="true"');
   expect(html).not.toContain('Niciun lot de recuperare');expect(html).not.toContain('%');
  }
 });
 it('still says there is no batch when the server says so',()=>{
  const html=render(Object.assign(snapshot(),{forecast:null,recovery:null}) as unknown as ReturnType<typeof snapshot>);
  expect(html).toContain('Niciun lot de recuperare înregistrat');
 });
 it('reads the daily limit as not reached while today\'s count is being read',()=>{
  const data=snapshot();Object.assign(data.control,{daily_limit:10});delete (data as Partial<typeof data>).today;
  expect(render(data)).not.toContain('Estimare suspendată');
 });
 it('says so in the one-line summary',()=>{
  expect(recoveryLine({} as CollectionStatus)).toBe('se calculează');
  expect(recoveryLine({forecast:null} as unknown as CollectionStatus)).toBe('fără lot de recuperare');
 });
});
