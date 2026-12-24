import nodemailer from 'nodemailer';
import {DIGEST_ALERT_KINDS,DIGEST_HOUR,digestSentOn,operationalAlertRecipients,pendingOperationalAlerts,recordOperationalAlert,type DbSql} from '@seap/db';

export type SendAlert=(message:{to:string[];subject:string;text:string})=>Promise<void>;

/** SMTP from the same variables as the web app; null when not configured. */
export function smtpSender(env=process.env):SendAlert|null {
 if(!env.SMTP_HOST)return null;
 const transport=nodemailer.createTransport({host:env.SMTP_HOST,port:Number(env.SMTP_PORT??587),secure:env.SMTP_SECURE==='true',
  auth:env.SMTP_USER?{user:env.SMTP_USER,pass:env.SMTP_PASS??''}:undefined,
  // Runs inside the minute scheduler: a slow server must not delay the next claim.
  connectionTimeout:10_000,greetingTimeout:10_000,socketTimeout:20_000});
 const from=env.SMTP_FROM||env.SMTP_USER;
 return async m=>{await transport.sendMail({from,to:from,bcc:m.to,subject:`[cinecâștigă? admin] ${m.subject}`,text:m.text});};
}

type Pending={key:string;kind:string;subject:string;body:string};
const DIGEST_TITLES:Record<string,string>={'contract-value':'Contracte noi peste 1 mld. lei','da-value':'Achiziții directe noi de verificat în „Valori”','identity-revoked':'Grupuri de publicări excluse din totaluri',
 'quarantine':'Înregistrări noi care nu au putut fi procesate','stream-auto-paused':'Fluxuri puse automat pe pauză'};
const romanianHour=(now:Date)=>Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Bucharest',hour:'2-digit',hourCycle:'h23'}).format(now));
/** One line of subject and the few lines that tell the incidents of a kind apart. */
function digestItem(a:Pending) {
 const lines=a.body.split('\n').map(l=>l.trim());
 const link=lines.find(l=>/^(Contractul|Achiziția): /.test(l))?.replace(/^[^:]+: /,'');
 const details=a.kind==='contract-value'||a.kind==='da-value'?[lines[0],lines[1],link]
  :a.kind==='quarantine'?[lines[0]?.slice(0,240)]:lines.filter(l=>/^(Grup|Motiv): /.test(l));
 return [`— ${a.subject}`,...details.filter(Boolean).map(l=>`  ${l}`)].join('\n');
}
/** The daily summary: the incidents that stopped nothing, grouped by kind, in one message. */
export function digestMessage(alerts:Pending[],origin:string) {
 const kinds=[...new Set(alerts.map(a=>a.kind))];
 const text=[...kinds.map(kind=>{
  const of=alerts.filter(a=>a.kind===kind);
  return [`${DIGEST_TITLES[kind]??kind} (${of.length})`,...of.map(digestItem)].join('\n');
 }),`Nimic de aici nu a oprit site-ul sau colectarea. Detalii: ${origin}/admin/procesare`].join('\n\n');
 return {subject:`Rezumatul zilei: ${alerts.length} ${alerts.length===1?'notificare':'notificări'}`,text};
}

/** Records new incidents. What is broken is mailed at once, one message each; what stopped nothing waits for one
 * summary a day (owner, 19 December 2026). Returns the messages sent.
 * Never throws into the scheduler; output goes to stderr (stdout carries run IDs). */
export async function deliverOperationalAlerts(q:DbSql,send:SendAlert|null,origin:string,log:(m:string)=>void=console.error,
 {now=new Date(),recipients=process.env['ALERT_RECIPIENTS']}:{now?:Date;recipients?:string|undefined}={}) {
 try {
  const pending=await pendingOperationalAlerts(q,origin) as unknown as Pending[];
  if(!pending.length)return 0;
  if(!send){log(`Operational alerts: ${pending.length} pending, SMTP is not configured`);return 0;}
  const to=await operationalAlertRecipients(q,recipients);
  if(!to.length){log(`Operational alerts: ${pending.length} pending, no verified admin recipient`);return 0;}
  const summary=pending.filter(a=>DIGEST_ALERT_KINDS.includes(String(a.kind)));
  let sent=0;
  for(const alert of pending.filter(a=>!summary.includes(a))){
   try{
    await send({to,subject:String(alert.subject),text:String(alert.body)});
    await recordOperationalAlert(q,String(alert.key),{recipients:to.length});sent++;
   }catch(error){
    await recordOperationalAlert(q,String(alert.key),{error:error instanceof Error?error.message:String(error)});
    log(`Operational alert ${alert.key} not delivered`);
   }
  }
  if(summary.length&&romanianHour(now)>=DIGEST_HOUR&&!await digestSentOn(q,now)){
   try{
    await send({to,...digestMessage(summary,origin)});
    for(const alert of summary)await recordOperationalAlert(q,String(alert.key),{recipients:to.length});
    sent++;
   }catch(error){
    for(const alert of summary)await recordOperationalAlert(q,String(alert.key),{error:error instanceof Error?error.message:String(error)});
    log(`Operational summary of ${summary.length} not delivered`);
   }
  }
  return sent;
 } catch(error) {
  log(`Operational alerts unavailable: ${error instanceof Error?error.message:String(error)}`);
  return 0;
 }
}
