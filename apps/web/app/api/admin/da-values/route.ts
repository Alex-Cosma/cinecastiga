import {NextResponse} from 'next/server';
import {auth} from '@/lib/auth';
import {validCollectionOrigin} from '@/lib/admin/collection-origin';
import {approveDaValueProposals,daValueReviewList,daValueWaiting,decideDaValue,DA_VALUE_NOTE_MAX} from '@/lib/da-value-admin';
import {isDaValueReason} from '@/lib/da-value-words';
export const dynamic='force-dynamic';
export const runtime='nodejs';
const headers={'Cache-Control':'private, no-store'};
const ID=/^-?\d{1,18}$/;
async function admin(req:Request){const s=await auth.api.getSession({headers:req.headers});return s&&(s.user as {role?:string}).role==='admin'?s.user:null;}
/** The direct acquisitions the last processing run reviewed and every one decided or proposed, with the evidence (migration 0132). */
export async function GET(req:Request){
 if(!await admin(req))return NextResponse.json({error:'Acces rezervat administratorilor.'},{status:403,headers});
 // ?numai=numar: only how many wait for a decision (the tab's count).
 try{return NextResponse.json(new URL(req.url).searchParams.get('numai')==='numar'?{waiting:await daValueWaiting()}:await daValueReviewList(),{headers});}
 catch{return NextResponse.json({error:'Lista achizițiilor nu poate fi citită acum.'},{status:503,headers});}
}
/**
 * { id, decision: "exclude" | "keep" | "clear", reason, note, evidenceId, sourceUrl }: one decision; or
 * { approve: [id, …] }: the proposals of those acquisitions become decisions, as written.
 */
export async function POST(req:Request){
 const user=await admin(req);if(!user)return NextResponse.json({error:'Acces rezervat administratorilor.'},{status:403,headers});
 if(!validCollectionOrigin(req,process.env.NODE_ENV==='production'?process.env.BETTER_AUTH_URL:undefined))return NextResponse.json({error:'Origine neacceptată.'},{status:403,headers});
 if(!req.headers.get('content-type')?.startsWith('application/json'))return NextResponse.json({error:'Format neacceptat.'},{status:415,headers});
 const text=await req.text();if(text.length>16384)return NextResponse.json({error:'Cerere prea mare.'},{status:413,headers});
 let body:Record<string,unknown>;try{body=JSON.parse(text);if(!body||typeof body!=='object'||Array.isArray(body))throw Error();}catch{return NextResponse.json({error:'Cerere invalidă.'},{status:400,headers});}
 const by=user.name||user.email;
 try{
  if(Array.isArray(body.approve)){
   const ids=body.approve.filter((v):v is string=>typeof v==='string'&&ID.test(v));
   if(!ids.length||ids.length!==body.approve.length)return NextResponse.json({error:'Cerere invalidă.'},{status:400,headers});
   return NextResponse.json({ok:true,decided:await approveDaValueProposals(ids,by)},{headers});
  }
  const {id,decision,reason,note,evidenceId,sourceUrl}=body;
  if(typeof id!=='string'||!ID.test(id)||(decision!=='exclude'&&decision!=='keep'&&decision!=='clear'))return NextResponse.json({error:'Cerere invalidă.'},{status:400,headers});
  const why=typeof note==='string'?note.trim():'';
  if(why.length>DA_VALUE_NOTE_MAX)return NextResponse.json({error:`Motivul are cel mult ${DA_VALUE_NOTE_MAX} de caractere.`},{status:400,headers});
  if(decision==='exclude'&&(!isDaValueReason(reason)||!why))return NextResponse.json({error:'Alege felul dovezii și scrie motivul.'},{status:400,headers});
  const done=await decideDaValue(id,{decision,reason:typeof reason==='string'?reason:null,note:why,
   evidenceId:typeof evidenceId==='string'?evidenceId:null,sourceUrl:typeof sourceUrl==='string'?sourceUrl:null},by);
  if(!done)return NextResponse.json({error:decision==='clear'?'Nu există o decizie de retras.':'Decizia nu a fost primită: verifică achiziția, dovada și adresa sursei (https).'},{status:409,headers});
  return NextResponse.json({ok:true},{headers});
 }catch{return NextResponse.json({error:'Decizia nu a fost salvată. Reîncearcă.'},{status:503,headers});}
}
