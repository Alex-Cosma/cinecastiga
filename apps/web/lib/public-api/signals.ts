import type { DbSql } from "@seap/db";
import { countyName } from "../counties";
import { cleanName } from "../format";
import { flagLabel } from "../flags";
import { individualHolder } from "../individual-holder";
import { riskListLine } from "../risk-presentation";
import { parseSignalState, signalUrl } from "../signals-shared";
import { SITE_ORIGIN } from "../site";
import type { ApiLocality, InstitutionSnapshot } from "./institutions";
import { API_SHARE_SIGNALS, API_SIGNAL_CODES, signalSubject, type SignalSubject } from "./signal-types";

/*
 * The signals the API gives: the complete list the site's /semnale reads (marts.signal_lookup), with each signal's
 * period and one sentence saying what was measured. A signal is a lead, not proof; the documentation says so and asks
 * that it be shown so. No natural person leaves through here: the one type that names a person is not given at all,
 * and a firm that is one person's practice (a PFA, an individual cabinet) is never named.
 */

export interface ApiSignalParty { id: string; cui: string | null; name: string; county: string | null; locality?: ApiLocality | null; url: string }
/** A firm that is one person's practice: said, never named. */
export interface ApiIndividual { individual_practice: true }
export interface ApiSignal {
  id: string;
  type: string;
  type_name: string;
  subject: SignalSubject;
  institution: ApiSignalParty | null;
  firm: ApiSignalParty | ApiIndividual | null;
  period: string | null;
  value_ron: number | null;
  summary: string | null;
  methodology_version: string;
  url: string;
  /**
   * Added on 15 December 2026, after every field the API had: the signal's figures count a contract with several
   * winners as equal parts between them, an estimate (signal-types.ts). `value_ron` keeps its meaning.
   */
  uses_estimated_shares: boolean;
}

export interface SignalFilter {
  counties: readonly string[];
  /** Institutions (entity ids) the signals must be about: a locality's, or one institution. Null: no such filter. */
  institutionIds: readonly string[] | null;
  types: readonly string[];
  subject: SignalSubject | null;
  cursor: string | null;
  limit: number;
}

interface Row { id: string; flag_code: string; subject_type: string; entity_id: string | null; partner_id: string | null; total: number | null; period: string | null;
  evidence: Record<string, unknown> | null; methodology_version: string;
  e_cui: string | null; e_name: string | null; e_county: string | null; e_form: string | null;
  p_cui: string | null; p_name: string | null; p_county: string | null; p_form: string | null }

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** One person's practice, by its registered form or by its name (lib/individual-holder.ts). */
export const isIndividual = (name: string | null, form: string | null): boolean => form === "pfa" || individualHolder(name) !== null;

function party(id: string | null, cui: string | null, name: string | null, county: string | null): ApiSignalParty | null {
  return id === null ? null : { id, cui, name: cleanName(name), county: county ? countyName(county) : null, url: `${SITE_ORIGIN}/entitati/${id}` };
}

/** A row as the API gives it, or null when its subject is a person's practice. */
export function signalOf(r: Row, snapshot: InstitutionSnapshot): ApiSignal | null {
  const subject = signalSubject(r.subject_type), firmSide = subject === "firm";
  const institutionId = firmSide ? r.partner_id : r.entity_id, firmId = firmSide ? r.entity_id : r.partner_id;
  const firmName = firmSide ? r.e_name : r.p_name, firmIndividual = firmId !== null && isIndividual(firmName, firmSide ? r.e_form : r.p_form);
  if (firmSide && firmIndividual) return null;
  const known = institutionId === null ? undefined : snapshot.byId.get(institutionId);
  const institution = known
    ? { id: known.id, cui: known.cui, name: known.name, county: known.county, locality: known.locality, url: known.url }
    : firmSide ? party(r.partner_id, r.p_cui, r.p_name, r.p_county) : party(r.entity_id, r.e_cui, r.e_name, r.e_county);
  const firm = firmId === null ? null : firmIndividual ? { individual_practice: true as const }
    : firmSide ? party(r.entity_id, r.e_cui, r.e_name, r.e_county) : party(r.partner_id, r.p_cui, r.p_name, r.p_county);
  const role = firmSide ? "supplier" : "authority";
  return {
    id: r.id, type: r.flag_code, type_name: flagLabel(r.flag_code), subject, institution, firm,
    period: r.period === "all" ? null : r.period,
    value_ron: r.total === null ? null : Math.round(Number(r.total) * 100) / 100,
    summary: riskListLine(r.flag_code, r.evidence).text,
    methodology_version: r.methodology_version,
    url: r.entity_id === null ? `${SITE_ORIGIN}/semnale/${r.id}`
      : `${SITE_ORIGIN}${signalUrl(parseSignalState({ tip: r.flag_code, rol: role, ent: r.entity_id }))}#caz-${r.id}`,
    uses_estimated_shares: API_SHARE_SIGNALS.has(r.flag_code),
  };
}

/** One page of signals in the order of their ids. A page can hold fewer rows than `limit`: `next_cursor` says whether more follow. */
export async function readSignals(q: DbSql, f: SignalFilter, snapshot: InstitutionSnapshot): Promise<{ data: ApiSignal[]; next_cursor: string | null }> {
  const types = f.types.length ? f.types : [...API_SIGNAL_CODES];
  const subject = f.subject === null ? q`` : f.subject === "firm" ? q`and s.subject_type = 'supplier'` : q`and s.subject_type <> 'supplier'`;
  const county = f.counties.length ? q`and lower(unaccent(e.county)) = any(${f.counties.map(fold)}::text[])` : q``;
  // The institution is the signal's subject, or the partner of a firm's signal (its main client).
  const institutions = f.institutionIds === null ? q``
    : q`and ((s.subject_type <> 'supplier' and s.entity_id = any(${[...f.institutionIds]}::bigint[]))
        or (s.subject_type = 'supplier' and s.partner_id = any(${[...f.institutionIds]}::bigint[])))`;
  const rows = await q`
    select s.id::text id, s.flag_code, s.subject_type, s.entity_id::text entity_id, s.partner_id::text partner_id, s.total_ron::float8 total,
      fl.period, fl.methodology_version,
      case when s.flag_code = 'da_round' then fl.evidence || jsonb_build_object('closing', fl.evidence->>'closing', 'ceiling', fl.evidence->>'ceiling') else fl.evidence end evidence,
      case when e.cui_valid then e.cui_canonical end e_cui, e.name_display e_name, e.county e_county, e.legal_form e_form,
      case when p.cui_valid then p.cui_canonical end p_cui, p.name_display p_name, p.county p_county, p.legal_form p_form
    from marts.signal_lookup s
    join core.flags fl on fl.id = s.id
    left join core.entities e on e.id = s.entity_id
    left join core.entities p on p.id = s.partner_id
    where s.flag_code = any(${types}::text[]) ${subject} ${county} ${institutions}
      ${f.cursor === null ? q`` : q`and s.id > ${f.cursor}::bigint`}
    order by s.id limit ${f.limit + 1}` as unknown as Row[];
  const page = rows.slice(0, f.limit);
  return { data: page.map((r) => signalOf(r, snapshot)).filter((s): s is ApiSignal => s !== null), next_cursor: rows.length > f.limit ? page.at(-1)!.id : null };
}
