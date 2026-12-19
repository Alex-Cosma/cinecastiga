import {describe,it,expect} from 'vitest';
import {discoverPublicationGroups} from './discover-contract-identities.js';
import {assessLatestPublication,assessRepublishedContract,type IdentityContract,type ArchivedAward} from './contract-identity.js';
const base:IdentityContract={id:'1',publicId:'101',noticeId:'10',noticeNo:'CAN123',authority:'7',authorityCui:'4278337',number:'207',date:'2026-08-04',value:'21351060',currency:'RON',title:'Contract carburant',lots:'1. Default lot',cpv:'09134200-9',procedure:'Licitatie',acquisition:'Furnizare',winners:['20'],winnerCuis:['15219174']};
const copy={...base,id:'2',publicId:'102',noticeId:'11'};
function sources(c:IdentityContract):ArchivedAward[] {return [
 {source:'fixture',rawId:c.noticeId,hash:'notice-'+c.noticeId,endpoint:'award-list:v1',payload:{caNoticeId:Number(c.noticeId),noticeNo:c.noticeNo,procedureId:55,cpvCodeAndName:c.cpv+' - Carburant',sysProcedureType:{text:c.procedure},sysAcquisitionContractType:{text:c.acquisition},sysNoticeState:{text:'Publicat'},contractingAuthorityNameAndFN:'4278337 - Autoritate',noticeStateDate:c.noticeId==='10'?'2026-08-05T10:00:00+03:00':'2026-10-08T10:00:00+03:00'}},
 {source:'fixture',rawId:c.publicId,hash:'contract-'+c.publicId,endpoint:'award-contracts:v1',payload:{caNoticeId:Number(c.noticeId),items:[{caNoticeId:Number(c.noticeId),noticeNo:c.noticeNo,caNoticeContractId:Number(c.publicId),contractNo:c.number,contractDate:c.date+'T00:00:00+03:00',contractValue:c.value,defaultCurrencyContractValue:c.value,currency:{text:'RON'},contractTitle:c.title,lotsCaption:c.lots,winner:{fiscalNumber:'RO15219174'},contractType:3,conditions:{hasCompetitionResumeSection:false}}]}},
];}
describe('new economic identity discovery',()=>{
 it('detects a previously unregistered duplicate and preserves distinct later orders',()=>{
  const later={...copy,id:'3',publicId:'103',number:'270',date:'2026-10-08',value:'20469580'};
  const rows=[base,copy,later],groups=discoverPublicationGroups(rows,rows.flatMap(sources));
  expect(groups).toHaveLength(1);expect(groups[0]!.status).toBe('source_verified');
  expect(groups[0]!.members.map(m=>m.publicId)).toEqual(['101','102']);
 });
 it.each(['lots','authority','noticeNo','number','date'] as const)('does not group a different %s',field=>{
  const changed={...copy,[field]:'different'};
  expect(discoverPublicationGroups([base,changed],[...sources(base),...sources(changed)])).toHaveLength(0);
 });
 // Owner, 19 December 2026: the latest publication counts; no proof from the archive is asked of the group.
 it('counts the latest publication of a repeat none of which is proven by the archive',()=>{
  const [g]=discoverPublicationGroups([base,copy],[]);
  expect(g!.status).toBe('source_verified');expect(g!.methodology).toBe('contract-identity-4');
  expect(g!.latestPublicId).toBe('102');expect(g!.proofs.map(p=>p.source)).toEqual(['core-record','core-record']);
 });
 // Owner, 18 December 2026: an identical repeat whose own contract page is no longer archived is attested by its
 // record once another publication of the group is proven (contract-identity.ts, CORE_RECORD).
 it('verifies an identical repeat when one publication is proven and the other has lost its archived page',()=>{
  const [g]=discoverPublicationGroups([base,copy],sources(copy));
  expect(g!.status).toBe('source_verified');
  expect(g!.proofs.map(p=>p.source).sort()).toEqual(['core-record','fixture']);
  // The stricter proof holds: its methodology and fingerprint stay as before the latest-publication rule.
  expect(g!.methodology).toBe('contract-identity-2');
 });
 it('counts an unflagged changed amount once at the latest value, recording the change (owner decision 2026-10-12)',()=>{
  const changed={...copy,value:'22000000'};
  const [g]=discoverPublicationGroups([base,changed],[...sources(base),...sources(changed)]);
  expect(g!.status).toBe('source_verified');expect(g!.latestPublicId).toBe('102');
  expect((g as {versionChanges?:unknown}).versionChanges).toEqual([{from:'101',to:'102',kind:'value_changed_without_amendment'}]);
  expect(g!.methodology).toBe('contract-identity-3');
 });
 it('counts the latest publication when amount and title change without amendment wording (owner, 19 December 2026)',()=>{
  const changed={...copy,value:'22000000',title:'Contract carburant nr. 2'};
  const [g]=discoverPublicationGroups([base,changed],[...sources(base),...sources(changed)]);
  expect(g!.status).toBe('source_verified');expect(g!.methodology).toBe('contract-identity-4');expect(g!.latestPublicId).toBe('102');
 });
 it('counts the latest of several versions when the oldest was collected before the archive was kept',()=>{
  // Three publications with growing values; the first has no archived notice, so its place in time cannot be proven.
  const second={...copy,value:'22000000'},third={...copy,id:'3',publicId:'103',noticeId:'12',value:'23000000'};
  const [g]=discoverPublicationGroups([base,second,third],[...sources(second),...sources(third)]);
  expect(g!.status).toBe('source_verified');expect(g!.methodology).toBe('contract-identity-4');
  expect(g!.latestPublicId).toBe('103');expect(g!.members.map(m=>m.publicId)).toEqual(['101','102','103']);
 });
 it('counts the latest publication when a winner has no fiscal code or changes between publications',()=>{
  const noCode={...base,winnerCuis:[null]},noCodeCopy={...copy,winnerCuis:[null]};
  expect(discoverPublicationGroups([noCode,noCodeCopy],[...sources(noCode),...sources(noCodeCopy)])[0]!.methodology).toBe('contract-identity-4');
  const corrected={...copy,winners:['21'],winnerCuis:['14600285']};
  const [g]=discoverPublicationGroups([base,corrected],[...sources(base),...sources(corrected)]);
  expect(g!.status).toBe('source_verified');expect(g!.latestPublicId).toBe('102');
 });
 it('keeps a group under review when archived dates contradict the order of the publication ids',()=>{
  const changed={...copy,value:'22000000',title:'Contract carburant nr. 2'},a=sources(changed);
  a[0]!.payload.noticeStateDate='2026-08-01T10:00:00+03:00';
  const [g]=discoverPublicationGroups([base,changed],[...sources(base),...a]);
  expect(g!.status).toBe('conflict');
  expect(assessLatestPublication([base,changed],[...sources(base),...a]).reasons).toEqual(['ambiguous_version_order']);
 });
 it('keeps a group under review when the latest publication lost its winners',()=>{
  const emptied={...copy,winners:[],winnerCuis:[]};
  const [g]=discoverPublicationGroups([base,emptied],[...sources(base),...sources(emptied)]);
  expect(g!.status).not.toBe('source_verified');
  expect(assessLatestPublication([base,emptied],[]).reasons).toEqual(['latest_publication_incomplete']);
  // A publication without winners between two that have them does not decide anything: the latest counts.
  const again={...copy,id:'3',publicId:'103',noticeId:'12'};
  expect(assessLatestPublication([base,emptied,again],[]).status).toBe('source_verified');
 });
 it('orders publications by their numeric id and never groups records with a different anchor',()=>{
  const far={...copy,id:'9',publicId:'109',noticeId:'9'},later={...copy,id:'3',publicId:'103',noticeId:'100'};
  expect(assessLatestPublication([far,base,later],[]).latestPublicId).toBe('103');
  expect(assessLatestPublication([base,{...copy,number:'208'}],[]).reasons).toContain('different_contract_fields');
  expect(assessLatestPublication([base],[]).reasons).toContain('ambiguous_multiplicity');
 });
 it('keeps the strict assessment, with its reasons, when neither rule verifies the group',()=>{
  const twin={...base,id:'3',publicId:'103'},rows=[base,copy,twin];
  const strict=assessRepublishedContract(rows,rows.flatMap(sources),false);
  expect(strict.methodology).toBe('contract-identity-2');expect(strict.reasons).toContain('ambiguous_multiplicity');
 });
 it('selects the latest verified revised amount exactly once',()=>{
  const changed={...copy,value:'22000000'},a=sources(changed);
  a[1]!.payload.items[0].hasModifiedVersions=true;a[1]!.payload.items[0].modifiedCount=1;
  const [g]=discoverPublicationGroups([base,changed],[...sources(base),...a]);
  expect(g!.status).toBe('source_verified');expect(g!.latestPublicId).toBe('102');
 });
 it('leaves approved identities to revalidation without hiding unapproved coexisting orders',()=>{
  const sibling={...base,id:'3',publicId:'103',value:'999'},siblingCopy={...copy,id:'4',publicId:'104',value:'999'};
  const rows=[base,copy,sibling,siblingCopy];
  const groups=discoverPublicationGroups(rows,rows.flatMap(sources),new Set(['1','2']));
  expect(groups).toHaveLength(1);
  expect(groups[0]!.members.map(m=>m.publicId)).toEqual(['103','104']);
  expect(groups[0]!.status).toBe('source_verified');
 });
 it('rejects ambiguous multiplicity inside one publication',()=>{
  const twin={...base,id:'3',publicId:'103'},rows=[base,copy,twin];
  const [g]=discoverPublicationGroups(rows,rows.flatMap(sources));
  expect(g!.status).toBe('conflict');expect(g!.reasons).toContain('ambiguous_multiplicity');
 });
});
