import type { DbSql } from './client.js';
import { CONTRACT_VALUE_CAP_RON } from './contract-identity.js';
import { DA_VALUE_REVIEW_ESTIMATE_FACTOR, DA_VALUE_REVIEW_FLOOR_RON } from './da-value-review.js';

/** Incidents that leave the public site or collection stopped until an operator
 * acts. Detection only records them; delivery is separate and at most once per key. */
export interface OperationalAlert { key: string; kind: string; subject: string; body: string }

const STALLED_MINUTES = 15;
// Older incidents are not announced retroactively when alerting is first deployed.
const LOOKBACK_HOURS = 24;
export const ALERT_MAX_ATTEMPTS = 5;
/** Owner, 19 December 2026: a mail of its own only when something is broken (a processing run stopped or silent, the
 * collection stopped, the collector or the document worker silent). These kinds stop nothing: publication and
 * collection went on without them, so they wait for one daily summary. A kind not listed here is mailed at once. */
export const DIGEST_ALERT_KINDS: readonly string[] = ['contract-value', 'da-value', 'identity-revoked', 'quarantine', 'stream-auto-paused'];
/** The summary leaves once a day, from this hour of Romania on: after the morning's processing. */
export const DIGEST_HOUR = 8;

export async function detectOperationalAlerts(q: DbSql, origin: string): Promise<OperationalAlert[]> {
  const admin = `${origin}/admin`;
  const alerts: OperationalAlert[] = [];
  const failed = await q`select id::text,scheduled_day::text run_day,stage,mode,
      to_char(completed_at at time zone 'Europe/Bucharest','DD.MM.YYYY HH24:MI') seen
    from app.processing_runs where status='failed' and completed_at>now()-make_interval(hours=>${LOOKBACK_HOURS})`;
  for (const r of failed) {
    // A run built in the shadow schemas (blue/green, 9 November 2026) never closed the site.
    const shadow = r.mode === 'shadow';
    alerts.push({
      key: `processing-failed:${r.id}`, kind: 'processing-failed',
      subject: `Procesarea din ${r.run_day} s-a oprit — site-ul rămâne ${shadow ? 'pe publicarea precedentă' : 'în mentenanță'}`,
      body: `Procesarea pentru ${r.run_day} s-a oprit la etapa „${r.stage}”, la ${r.seen} (ora României).\n\n${shadow
        ? 'Site-ul public a rămas deschis, pe publicarea precedentă: datele noi nu au fost publicate.'
        : 'Site-ul public rămâne în mentenanță până la o recuperare verificată.'} Nu există reîncercare automată.\n\nVerifică jurnalul rulării pe server și starea din ${admin}/procesare.`,
    });
  }
  const stalled = await q`select id::text,scheduled_day::text run_day,stage,
      to_char(heartbeat_at at time zone 'Europe/Bucharest','DD.MM.YYYY HH24:MI') seen
    from app.processing_runs where status='running' and heartbeat_at<now()-make_interval(mins=>${STALLED_MINUTES})`;
  for (const r of stalled) alerts.push({
    key: `processing-stalled:${r.id}`, kind: 'processing-stalled',
    subject: `Procesarea din ${r.run_day} nu mai trimite semnal`,
    body: `Procesarea pentru ${r.run_day} este la etapa „${r.stage}” și nu a mai trimis semnal din ${r.seen} (ora României).\n\nSite-ul rămâne în mentenanță. Verifică serverul înainte de orice recuperare: ${admin}/procesare.`,
  });
  const paused = await q`select id::text,after->>'stream' stream,after->>'reason' reason,
      to_char(created_at at time zone 'Europe/Bucharest','DD.MM.YYYY HH24:MI') seen
    from app.collection_audit where action='stream-auto-paused' and created_at>now()-make_interval(hours=>${LOOKBACK_HOURS})`;
  for (const r of paused) alerts.push({
    key: `stream-auto-paused:${r.id}`, kind: 'stream-auto-paused',
    subject: `Fluxul „${r.stream}” a fost pus automat pe pauză`,
    body: `La ${r.seen} (ora României), fluxul „${r.stream}” a fost pus automat pe pauză.${r.reason ? `\n\nMotiv: ${r.reason}` : ''}\n\nCelelalte fluxuri continuă. Verifică jurnalul și reia fluxul din ${admin}.`,
  });
  // Isolated problems (18 October 2026): publication continued without them.
  const revoked = await q`select id::text,after->>'candidateId' candidate,after->>'reason' reason,jsonb_array_length(after->'contracts') publications,
      to_char(created_at at time zone 'Europe/Bucharest','DD.MM.YYYY HH24:MI') seen
    from app.collection_audit where action='identity-revoked' and created_at>now()-make_interval(hours=>${LOOKBACK_HOURS})`;
  for (const r of revoked) alerts.push({
    key: `identity-revoked:${r.id}`, kind: 'identity-revoked',
    subject: 'Un grup de publicări a fost exclus din totaluri — de verificat',
    body: `La ${r.seen} (ora României), reverificarea a găsit un grup aprobat de publicări ale aceluiași contract care nu mai trece verificarea. Publicarea a continuat fără el: cele ${r.publications} publicări sunt excluse din totaluri până la verificare.\n\nGrup: ${r.candidate}\nMotiv: ${r.reason}\n\nDetalii în ${admin}/procesare.`,
  });
  const quarantined = await q`select raw_id::text,max(endpoint_version) endpoint,
      to_char(min(created_at) at time zone 'Europe/Bucharest','DD.MM.YYYY HH24:MI') seen
    from core.quarantine where retry_required and resolved_at is null group by raw_id
    having min(created_at)>now()-make_interval(hours=>${LOOKBACK_HOURS})`;
  for (const r of quarantined) alerts.push({
    key: `quarantine:${r.raw_id}`, kind: 'quarantine',
    subject: 'O înregistrare nouă nu a putut fi procesată — de verificat',
    body: `La ${r.seen} (ora României), înregistrarea brută ${r.raw_id} (${r.endpoint}) nu a putut fi procesată și a fost pusă în carantină. Publicarea a continuat: rămâne ultima versiune bună, iar înregistrarea se reîncearcă la fiecare rulare.\n\nDetalii în ${admin}/procesare.`,
  });
  // A contract above 1 mld. lei seen for the first time by the last published processing run (owner, 19 November
  // 2026; contract-value-review.ts): it is counted by default, so an administrator looks at each one. The rows of the
  // first review are dated at the epoch and are never announced; a contract under the cap is in the review only because
  // an administrator excluded it (26 November 2026), which needs no message.
  const largeValues = await q`select vr.contract_nat_id::text nat, vr.value_ron::text value, vr.admitted, vr.guard,
      left(regexp_replace(coalesce(nullif(c.title,''),a.title,''),'\\s+',' ','g'),160) title, coalesce(e.name_display,'') authority
    from marts.contract_value_review vr join core.contracts c on c.ca_notice_contract_id=vr.contract_nat_id
    join core.awards a on a.ca_notice_id=c.ca_notice_id left join core.entities e on e.id=a.authority_entity_id
    where vr.first_seen_at>now()-make_interval(hours=>${LOOKBACK_HOURS}) and vr.value_ron>${CONTRACT_VALUE_CAP_RON}`;
  for (const r of largeValues) {
    const value = `${(Number(r.value) / 1e9).toLocaleString('ro-RO', { maximumFractionDigits: 2 })} mld. lei`;
    const held = r.guard === 'lowest_offer' ? 'valoarea e de câteva ori peste oferta din anunț'
      : r.guard === 'notice_value_missing' ? 'anunțul nu are o valoare totală care s-o confirme'
      : r.guard === 'notice_sum' ? 'contractele anunțului adună mult peste valoarea lui' : 'a fost scos de un administrator';
    alerts.push({
      key: `contract-value:${r.nat}`, kind: 'contract-value',
      subject: r.admitted ? `Contract nou de ${value}, intrat în totaluri` : `Contract nou de ${value}, ținut în afara totalurilor`,
      body: `${r.title || `Contractul ${r.nat}`}\n${r.authority}\n${value}\n\n${r.admitted
        ? 'A intrat în totaluri din oficiu: anunțul lui nu îi contrazice valoarea. Dacă valoarea e greșită, scoate-l.'
        : `Nu a intrat în totaluri: ${held}. Dacă valoarea e reală, include-l.`}\n\nContractul: ${origin}/contracte/${r.nat}\nLista și deciziile: ${admin}/procesare\n\nO decizie se aplică la următoarea procesare.`,
    });
  }
  // A direct acquisition worth a look, seen for the first time by the last published run (owner, 21 December 2026;
  // da-value-review.ts): above 2 mil. lei, or far above its catalogue estimate. It is counted by default; an
  // administrator decides in „Valori”. Only those nobody has read yet: none with a proposal or a decision. The rows
  // of the first review are dated at the epoch and are never announced.
  const daValues = await q`select vr.sicap_da_id::text id, vr.value_ron::text value, vr.estimate_ron::text estimate, da.award_notice_id is not null offline,
      left(regexp_replace(coalesce(nullif(btrim(da.contract_object),''),
        (select r.payload->>'directAcquisitionName' from raw.raw_documents r where r.id=da.raw_id and da.award_notice_id is null),''),'\\s+',' ','g'),160) title,
      coalesce(e.name_display,'') authority
    from marts.da_value_review vr join core.direct_acquisitions da on da.sicap_da_id=vr.sicap_da_id
    left join core.entities e on e.id=da.authority_entity_id
    where vr.first_seen_at>now()-make_interval(hours=>${LOOKBACK_HOURS}) and vr.decision is null
      and not exists (select 1 from app.da_value_decisions d where d.sicap_da_id=vr.sicap_da_id)`;
  for (const r of daValues) {
    const amount = Number(r.value);
    const value = amount >= 1e6 ? `${(amount / 1e6).toLocaleString('ro-RO', { maximumFractionDigits: 2 })} mil. lei` : `${Math.round(amount).toLocaleString('ro-RO')} lei`;
    const why = amount > DA_VALUE_REVIEW_FLOOR_RON ? 'e peste 2 mil. lei'
      : `e de cel puțin ${DA_VALUE_REVIEW_ESTIMATE_FACTOR} de ori estimarea instituției (${Math.round(Number(r.estimate)).toLocaleString('ro-RO')} lei)`;
    alerts.push({
      key: `da-value:${r.id}`, kind: 'da-value',
      subject: `Achiziție directă${r.offline ? ' offline' : ''} nouă de ${value}, de verificat`,
      body: `${r.title || `Achiziția ${r.id}`}\n${r.authority}\n${value}\n\nA intrat în totaluri din oficiu. Apare în „Valori” pentru că ${why}. Dacă suma e greșită în sursă, scoate-o.\n\nAchiziția: ${origin}/achizitii/${r.id}\nLista și deciziile: ${admin}/valori\n\nO decizie se aplică la următoarea procesare.`,
    });
  }
  alerts.push(...await idleCollectionAlerts(q, admin));
  alerts.push(...await documentWorkerAlerts(q, admin));
  // A global stop has no natural ID: one open incident until the block clears.
  const [control] = await q`select blocked_reason from app.collection_control where id=1`;
  if (control?.blocked_reason) {
    const [open] = await q`select key from app.operational_alerts where kind='collection-blocked' and resolved_at is null limit 1`;
    alerts.push(open ? { key: String(open.key), kind: 'collection-blocked', subject: '', body: '' } : {
      key: `collection-blocked:${new Date().toISOString()}`, kind: 'collection-blocked',
      subject: 'Colectarea SEAP este oprită și așteaptă verificare',
      body: `Colectarea s-a oprit global.\n\nMotiv: ${control.blocked_reason}\n\nNu se reia singură. Verifică jurnalul, apoi folosește „Verifică și reia” din ${admin}.`,
    });
  } else {
    await q`update app.operational_alerts set resolved_at=clock_timestamp() where kind='collection-blocked' and resolved_at is null`;
  }
  return alerts;
}

// Effect, not cause (19 October 2026): a single blocked mail went unnoticed for 30 hours. Only a stopped collector
// (owner, 22 November 2026: the hourly "nothing new" mails did not help): no request at all, to any source and with any
// outcome, for a day. TED polls hourly even when caught up, so a quiet day means the collector is not running. A pause
// is the owner's own and a block has its own mail.
export const COLLECTOR_SILENT_HOURS = 24;

async function idleCollectionAlerts(q: DbSql, admin: string): Promise<OperationalAlert[]> {
  // Silence counts from the last reopening, so a publication's maintenance never counts.
  const [c] = await q`select paused,maintenance,blocked_reason,clock_timestamp() now,
      (select max(completed_at) from app.processing_runs where status='ready') reopened,
      (select max(started_at) from app.collection_requests) seen
    from app.collection_control where id=1`;
  // Maintenance is covered by the processing alerts.
  if (!c || c.maintenance) return [];
  const times = [c.seen, c.reopened].filter(Boolean).map(t => new Date(t).getTime());
  const since = times.length ? Math.max(...times) : null;
  const hours = since === null ? 0 : (new Date(c.now).getTime() - since) / 3_600_000;
  if (since === null || hours < COLLECTOR_SILENT_HOURS || c.paused || c.blocked_reason) {
    await q`update app.operational_alerts set resolved_at=clock_timestamp() where kind='collection-idle' and resolved_at is null`;
    return [];
  }
  const reminder = Math.floor((hours - COLLECTOR_SILENT_HOURS) / COLLECTOR_SILENT_HOURS);
  const seen = new Date(since).toLocaleString('ro-RO', { timeZone: 'Europe/Bucharest', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return [{
    key: `collection-idle:collector:${new Date(since).toISOString()}:${reminder}`, kind: 'collection-idle',
    subject: `${reminder ? 'Reamintire: c' : 'C'}olectorul nu a mai făcut nicio cerere de ${Math.floor(hours)} ore`,
    body: `Ultima cerere: ${seen} (ora României).\n\nNu există nicio pauză sau blocaj în setări: probabil colectorul nu rulează (container oprit).\n\nMesajul se repetă la ${COLLECTOR_SILENT_HOURS} de ore cât timp colectorul tace. Verifică ${admin}.`,
  }];
}

// The document worker's loop writes its heartbeat every second while the collection of documents is switched on. On
// 1 December 2026 the loop stopped with its container still up, and requests for documents waited 17 hours unseen.
// The worker now ends itself after ten silent minutes (apps/web/lib/documents/watchdog.ts) and Docker starts it
// again; this message comes first, and stays open if the restart did not help. One incident per silence: its key is
// the last heartbeat. Maintenance stops the worker on purpose and has the processing alerts.
export const DOCUMENT_WORKER_SILENT_MINUTES = 6;

async function documentWorkerAlerts(q: DbSql, admin: string): Promise<OperationalAlert[]> {
  const [d] = await q`select d.enabled,c.maintenance,d.heartbeat_at,
      coalesce(d.heartbeat_at<now()-make_interval(mins=>${DOCUMENT_WORKER_SILENT_MINUTES}),false) silent,
      to_char(d.heartbeat_at at time zone 'Europe/Bucharest','DD.MM.YYYY HH24:MI') seen
    from app.document_collection_control d cross join app.collection_control c where d.id=1 and c.id=1`;
  if (!d || d.maintenance) return [];
  if (!d.enabled || !d.silent) {
    await q`update app.operational_alerts set resolved_at=clock_timestamp() where kind='documents-stalled' and resolved_at is null`;
    return [];
  }
  return [{
    key: `documents-stalled:${new Date(d.heartbeat_at).toISOString()}`, kind: 'documents-stalled',
    subject: `Procesul de documente nu mai dă niciun semn de ${DOCUMENT_WORKER_SILENT_MINUTES} minute`,
    body: `Ultimul semn: ${d.seen} (ora României).\n\nCererile de documente rămân în coadă până revine. Procesul se oprește singur după zece minute fără semn și Docker îl pornește din nou, cu coada păstrată.\n\nDacă starea din ${admin}/fisiere rămâne „Așteaptă serviciul de documente”, repornește containerul „documents” pe server.`,
  }];
}

/** Records new incidents and returns those still owed to the operators. */
export async function pendingOperationalAlerts(q: DbSql, origin: string) {
  const found = (await detectOperationalAlerts(q, origin)).filter(a => a.subject);
  if (found.length) await q`insert into app.operational_alerts(key,kind,subject,body)
    select key,kind,subject,body from jsonb_to_recordset(${JSON.stringify(found)}::jsonb) x(key text,kind text,subject text,body text)
    on conflict(key) do nothing`;
  return q`select key,kind,subject,body,attempts from app.operational_alerts
    where status='pending' and attempts<${ALERT_MAX_ATTEMPTS} order by detected_at,key`;
}

/** Whether a summary already left on the Romanian calendar day of `now`. */
export async function digestSentOn(q: DbSql, now: Date) {
  const [row] = await q`select 1 from app.operational_alerts where kind=any(${DIGEST_ALERT_KINDS as string[]}::text[]) and status='sent'
    and sent_at>=date_trunc('day',${now.toISOString()}::timestamptz at time zone 'Europe/Bucharest') at time zone 'Europe/Bucharest' limit 1`;
  return !!row;
}

/** The addresses set for the installation (ALERT_RECIPIENTS, comma separated; owner, 19 December 2026: one address,
 * not every administrator). Without the setting, every verified administrator, as before. */
export async function operationalAlertRecipients(q: DbSql, configured?: string) {
  const set = [...new Set((configured ?? '').split(',').map(a => a.trim()).filter(a => /^[^\s@]+@[^\s@]+$/.test(a)))];
  if (set.length) return set;
  return (await q`select email from auth.users where role='admin' and email_verified and banned is not true order by email`).map(r => String(r.email));
}

export async function recordOperationalAlert(q: DbSql, key: string, outcome: { recipients: number } | { error: string }) {
  if ('recipients' in outcome) {
    await q`update app.operational_alerts set status='sent',sent_at=clock_timestamp(),recipients=${outcome.recipients},attempts=attempts+1,error=null where key=${key}`;
  } else {
    await q`update app.operational_alerts set attempts=attempts+1,error=${outcome.error.slice(0, 500)},
      status=case when attempts+1>=${ALERT_MAX_ATTEMPTS} then 'failed' else 'pending' end where key=${key}`;
  }
}
