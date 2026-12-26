import { createDb, daActivityDate, DA_VALUE_REVIEW_FLOOR_RON, type DbSql } from "@seap/db";
import { isDaValueReason, type DaValueReason } from "./da-value-words";

/*
 * Admin → Valori (owner, 21 December 2026; migration 0132). A direct acquisition counts in the totals whatever its
 * size; one leaves them only by a decision taken here, on very good evidence that its value is wrong. The list is the
 * last processing run's review (marts.da_value_review: the acquisitions above 2,000,000 lei and every one with a
 * decision or a proposal, with the evidence about each) beside the decisions as they stand now
 * (app.da_value_decisions). A decision takes effect at the next processing run, and the list says so.
 */
export type ValueVerdict = "exclude" | "keep";
export interface ReviewedAcquisition {
  /** The public id (/achizitii/<id>); negative for an award notice. */
  id: string; offline: boolean; code: string; title: string; date: string | null; valueRon: string;
  authorityId: string | null; authority: string; supplierId: string | null; supplier: string; cpv: string;
  /** What the last run found. Null numbers: nothing to compare with. */
  reviewed: boolean; pairN: number; pairMax: string | null; authorityBestYear: string | null; supplierBestTurnover: string | null;
  estimate: string | null; twin: { id: string; factor: number; valueRon: string } | null; correction: { id: string; title: string } | null;
  /** For a published notice: the pair's nearest counted contract from a procedure with exactly this value. */
  contract: { id: string; days: number; title: string } | null;
  isNew: boolean;
  /** The proposal and the decision as they stand now; `pending` when the last run has not applied the decision yet. */
  proposal: ValueVerdict | null; decision: ValueVerdict | null; reason: DaValueReason | null; note: string;
  evidenceId: string | null; sourceUrl: string | null; decidedBy: string | null; pending: boolean;
}
export interface DaValueReviewList { waiting: number; excluded: number; kept: number; floor: number; rows: ReviewedAcquisition[] }

// The site's shared pool (createDb without arguments).
const db = (): DbSql => createDb().sql;
const text = (v: unknown) => (v == null ? null : String(v));

/** Every acquisition the last run reviewed and every one decided or proposed since, the largest first. */
export async function daValueReviewList(q: DbSql = db()): Promise<DaValueReviewList> {
  const rows = await q`
    select k.id::text id, da.award_notice_id is not null offline, coalesce(da.da_code, '') code,
      left(regexp_replace(coalesce(nullif(da.contract_object, ''), r.payload->>'directAcquisitionName', ''), '\\s+', ' ', 'g'), 220) title,
      to_char(${daActivityDate(q)} at time zone 'Europe/Bucharest', 'YYYY-MM-DD') as counted_on, trim_scale(da.closing_value)::text value_ron,
      da.authority_entity_id::text authority_id, coalesce(a.name_display, '') authority,
      da.supplier_entity_id::text supplier_id, coalesce(s.name_display, '') supplier, coalesce(cpv.name_ro, da.cpv_code, '') cpv,
      vr.sicap_da_id is not null reviewed, coalesce(vr.pair_n, 0) pair_n, trim_scale(vr.pair_max)::text pair_max,
      trim_scale(vr.authority_best_year)::text authority_best_year, trim_scale(vr.supplier_best_turnover)::text supplier_best_turnover,
      trim_scale(vr.estimate_ron)::text estimate, vr.twin_da_id::text twin_id, vr.twin_factor, trim_scale(tw.closing_value)::text twin_value,
      vr.correction_da_id::text correction_id, left(regexp_replace(coalesce(co.contract_object, ''), '\\s+', ' ', 'g'), 220) correction_title,
      vr.contract_twin_nat_id::text contract_id, vr.contract_twin_days contract_days, left(regexp_replace(coalesce(kc.title, ''), '\\s+', ' ', 'g'), 220) contract_title,
      coalesce(vr.first_seen_at > 'epoch'::timestamptz, false) is_new,
      d.proposal, d.decision, d.reason, coalesce(d.note, '') note, d.evidence_da_id::text evidence_id, d.source_url, d.decided_by,
      vr.sicap_da_id is not null and d.decision is distinct from vr.decision pending
    from (select sicap_da_id id from marts.da_value_review union select sicap_da_id from app.da_value_decisions) k
    join core.direct_acquisitions da on da.sicap_da_id = k.id
    left join core.entities a on a.id = da.authority_entity_id
    left join core.entities s on s.id = da.supplier_entity_id
    left join core.cpv_codes cpv on cpv.code = da.cpv_code
    left join raw.raw_documents r on r.id = da.raw_id and da.award_notice_id is null
    left join marts.da_value_review vr on vr.sicap_da_id = k.id
    left join core.direct_acquisitions tw on tw.sicap_da_id = vr.twin_da_id
    left join core.direct_acquisitions co on co.sicap_da_id = vr.correction_da_id
    left join core.contracts kc on kc.ca_notice_contract_id = vr.contract_twin_nat_id
    left join app.da_value_decisions d on d.sicap_da_id = k.id
    order by da.closing_value desc nulls last, k.id`;
  const list = rows.map((r): ReviewedAcquisition => ({
    id: String(r.id), offline: r.offline === true, code: String(r.code ?? ""), title: String(r.title ?? ""), date: text(r.counted_on), valueRon: String(r.value_ron ?? "0"),
    authorityId: text(r.authority_id), authority: String(r.authority ?? ""), supplierId: text(r.supplier_id), supplier: String(r.supplier ?? ""), cpv: String(r.cpv ?? ""),
    reviewed: r.reviewed === true, pairN: Number(r.pair_n ?? 0), pairMax: text(r.pair_max), authorityBestYear: text(r.authority_best_year),
    supplierBestTurnover: text(r.supplier_best_turnover), estimate: text(r.estimate),
    twin: r.twin_id == null ? null : { id: String(r.twin_id), factor: Number(r.twin_factor ?? 0), valueRon: String(r.twin_value ?? "0") },
    correction: r.correction_id == null ? null : { id: String(r.correction_id), title: String(r.correction_title ?? "") },
    contract: r.contract_id == null ? null : { id: String(r.contract_id), days: Number(r.contract_days ?? 0), title: String(r.contract_title ?? "") },
    isNew: r.is_new === true,
    proposal: (r.proposal as ValueVerdict | null) ?? null, decision: (r.decision as ValueVerdict | null) ?? null,
    reason: isDaValueReason(r.reason) ? r.reason : null, note: String(r.note ?? ""), evidenceId: text(r.evidence_id), sourceUrl: text(r.source_url),
    decidedBy: text(r.decided_by), pending: r.pending === true,
  }));
  return {
    waiting: list.filter((r) => r.decision === null).length, excluded: list.filter((r) => r.decision === "exclude").length,
    kept: list.filter((r) => r.decision === "keep").length, floor: DA_VALUE_REVIEW_FLOOR_RON, rows: list,
  };
}

/** How many reviewed or proposed acquisitions wait for a decision (the tab's count). */
export async function daValueWaiting(q: DbSql = db()): Promise<number> {
  const [row] = await q`
    select count(*)::int n from (select sicap_da_id id from marts.da_value_review union select sicap_da_id from app.da_value_decisions) k
    where not exists (select 1 from app.da_value_decisions d where d.sicap_da_id = k.id and d.decision is not null)`;
  return Number(row?.n ?? 0);
}

export const DA_VALUE_NOTE_MAX = 300;
export const DA_VALUE_SOURCE_MAX = 500;
export interface DaValueAnswer { decision: ValueVerdict | "clear"; reason?: string | null; note?: string; evidenceId?: string | null; sourceUrl?: string | null }
const ID = /^-?\d{1,18}$/;
/** An outside source is a plain https address; anything else is refused. */
export const validSource = (value: string) => {
  try { const u = new URL(value); return u.protocol === "https:" && value.length <= DA_VALUE_SOURCE_MAX && !u.username && !u.password; } catch { return false; }
};

/**
 * An administrator's decision on an acquisition: 'exclude' keeps it out of the totals (a reason kind and a written
 * note are required); 'keep' records that it was looked at and stays; 'clear' withdraws the decision (a proposal, if
 * there was one, stays). False when the acquisition does not exist or the answer is not valid. The totals change at
 * the next processing run.
 */
export async function decideDaValue(id: string, answer: DaValueAnswer, by: string, q: DbSql = db()): Promise<boolean> {
  if (!ID.test(id)) return false;
  if (answer.decision === "clear") {
    const rows = await q`
      with cleared as (update app.da_value_decisions d set decision = null, decided_by = null, decided_at = null
        where d.sicap_da_id = ${id} and d.decision is not null and d.proposal is not null returning 1),
      gone as (delete from app.da_value_decisions d where d.sicap_da_id = ${id} and d.proposal is null returning 1)
      select 1 from cleared union all select 1 from gone`;
    return rows.length === 1;
  }
  const note = (answer.note ?? "").trim().slice(0, DA_VALUE_NOTE_MAX);
  const source = (answer.sourceUrl ?? "").trim() || null;
  if (source && !validSource(source)) return false;
  const evidence = (answer.evidenceId ?? "").trim() || null;
  if (evidence && !ID.test(evidence)) return false;
  if (answer.decision === "exclude") {
    if (!isDaValueReason(answer.reason) || !note) return false;
    const rows = await q`
      insert into app.da_value_decisions (sicap_da_id, decision, reason, note, evidence_da_id, source_url, decided_by, decided_at)
      select da.sicap_da_id, 'exclude', ${answer.reason}, ${note}, ${evidence}::bigint, ${source}, ${by}, clock_timestamp()
      from core.direct_acquisitions da where da.sicap_da_id = ${id}
        and (${evidence}::bigint is null or exists (select 1 from core.direct_acquisitions e where e.sicap_da_id = ${evidence}::bigint))
      on conflict (sicap_da_id) do update set decision = 'exclude', reason = excluded.reason, note = excluded.note,
        evidence_da_id = excluded.evidence_da_id, source_url = excluded.source_url, decided_by = excluded.decided_by, decided_at = excluded.decided_at
      returning 1`;
    return rows.length === 1;
  }
  // 'keep': the proposal's reason and evidence stay as they were written; a note here replaces the note only when given.
  const rows = await q`
    insert into app.da_value_decisions (sicap_da_id, decision, note, source_url, decided_by, decided_at)
    select da.sicap_da_id, 'keep', ${note}, ${source}, ${by}, clock_timestamp() from core.direct_acquisitions da where da.sicap_da_id = ${id}
    on conflict (sicap_da_id) do update set decision = 'keep', note = case when ${note} = '' then app.da_value_decisions.note else ${note} end,
      source_url = coalesce(${source}, app.da_value_decisions.source_url), decided_by = excluded.decided_by, decided_at = excluded.decided_at
    returning 1`;
  return rows.length === 1;
}

/** Turns the proposals of the given acquisitions into decisions, as they are written. Returns how many were decided. */
export async function approveDaValueProposals(ids: string[], by: string, q: DbSql = db()): Promise<number> {
  const clean = ids.filter((id) => ID.test(id)).slice(0, 500);
  if (!clean.length) return 0;
  const rows = await q`
    update app.da_value_decisions d set decision = d.proposal, decided_by = ${by}, decided_at = clock_timestamp()
    where d.sicap_da_id = any(${clean}::bigint[]) and d.decision is null and d.proposal is not null returning 1`;
  return rows.length;
}
