import { countedDa, cuiCorroborated, daActivityDate, daValueHeldPublished, onrcIdentityBirthDate, repRoleLinksFirms, type DbSql } from "@seap/db";
import { flagFindingLabel } from "./flags";
import { numericSourceIds } from "./signal-sources";
import { awardUrl, daUrl } from "./elicitatie";
import { readDaEvidence, readContractEvidence, sourceEvidence, type SourceEvidence, type SourceRecord } from "./source-evidence";
import { sumDecimalStrings } from "./ask/evidence";
import type { DrillRow } from "./ask/compile";

/**
 * The signals that record their own acquisitions (evidence.source_ids, evidence.count): a split group, and a firm's
 * first month from either side (rf-2026.24). Their sources are exactly those records, never a reconstruction.
 */
export const RECORDED_ID_CODES: ReadonlySet<string> = new Set(["da_split", "da_first_month", "da_first_month_buyer"]);

/** How many of a partner signal's other acquisitions travel with it, largest first. */
export const ASIDE_SHOWN = 10;

/**
 * A concentration (an institution's main supplier) or a dependence (a firm's main client) signal: the acquisitions
 * with that partner are the signal's sources; the rest of the profile is set aside. The partner is the one the build
 * stored (top_supplier, top_authority), else the flag's partner; without one, nothing is set aside.
 */
export function splitPartnerRecords<T extends Pick<DrillRow, "authorityId" | "supplierId">>(code: string, evidence: Record<string, unknown>, flagPartner: unknown, all: readonly T[]): { partnerId: string | null; mine: T[]; aside: T[] } {
  const stored = code === "da_dependence" ? evidence.top_authority : evidence.top_supplier;
  const partner = [stored, flagPartner].map((v) => (v == null ? "" : String(v))).find((v) => /^[1-9]\d*$/.test(v)) ?? null;
  if (!partner) return { partnerId: null, mine: [...all], aside: [] };
  const side = (row: T) => (code === "da_dependence" ? row.authorityId : row.supplierId);
  return { partnerId: partner, mine: all.filter((row) => side(row) === partner), aside: all.filter((row) => side(row) !== partner) };
}
/** A partner signal's set-aside acquisitions, as its context carries them. */
export type AsideRecords = { count: number; totalExact: string; top: SourceRecord[] };

/** The transaction belongs to the caller: display and capture use the same selection. */
export async function readSignalEvidence(sql: DbSql, id: string): Promise<SourceEvidence | null> {
  if (!/^[1-9]\d{0,17}$/.test(id)) return null;
  const [flag] = await sql`select *, subject_id::text subject, partner_id::text partner,
    coalesce(evidence->>'total', evidence->>'public_total', evidence->>'combined', evidence->>'closing', evidence->>'value') recorded_total
    from core.flags where id = ${id} and triggered`;
  if (!flag) return null;
  const code = String(flag.flag_code), e = (flag.evidence ?? {}) as Record<string, unknown>;
  const warnings: string[] = [], context: Record<string, unknown> = {
    kind: "signal", signalId: id, code, subjectType: flag.subject_type, subjectId: flag.subject,
    partnerId: flag.partner, period: flag.period, evidence: e, recordedTotalExact: flag.recorded_total,
    membership: "reconstructed_from_current_records",
  };
  let records: DrillRow[] = [];
  // A recorded DA supplier equal to its authority is not a supplier (audit F12):
  // the supplier-side selections below leave it out, as the flag build does.
  // The population the money rules read (rf-2026.27): the acquisitions the totals count, the offline ones too, each
  // in the year of its activity day. December (da_year_end) reads the catalogue alone, as its rule does.
  const eligibleDa = sql`${countedDa(sql, "da")} and da.closing_value > 0 and not ${daValueHeldPublished(sql, "da")}`;
  const daYear = sql`extract(year from ${daActivityDate(sql, "da")})`;
  if (flag.subject_type === "da") {
    records = await readDaEvidence(sql, sql`da.id = ${flag.subject}`);
    context.membership = "recorded_subject";
  } else if (RECORDED_ID_CODES.has(code)) {
    const ids = numericSourceIds(e.source_ids);
    context.sourceIds = ids;
    context.sourceUrls = ids.map(daUrl);
    context.membership = "recorded_ids";
    records = ids.length ? await readDaEvidence(sql, sql`da.sicap_da_id = any(${ids}::bigint[])`) : [];
    if (!Array.isArray(e.source_ids) || ids.length !== e.source_ids.length || ids.length !== Number(e.count)) warnings.push("Lista de identificatori înregistrată în semnal este incompletă sau nevalidă.");
    if (records.length !== ids.length) warnings.push("Unele înregistrări nu mai sunt disponibile. Identificatorii și linkurile lor rămân în captura contextului.");
  } else if (flag.subject_type === "award") {
    const [award] = await sql`select ca_notice_id::text id from core.awards where id = ${flag.subject}`;
    context.awardId = award?.id ?? null;
    context.sourceUrls = award ? [awardUrl(award.id)] : [];
    if (code === "award_single_bid") {
      const pairs = Array.isArray(e.contracts) ? e.contracts as Record<string, unknown>[] : [];
      const ids = numericSourceIds(pairs.map(pair => pair?.contract_id));
      records = ids.length ? await readContractEvidence(sql, sql`contract.ca_notice_contract_id = any(${ids}::bigint[])`) : [];
      context.membership = "recorded_contract_ids";
      context.contractLotPairs = pairs;
      if (new Set(records.map(row => row.refId)).size !== ids.length || !ids.length) warnings.push("Nu toate contractele semnalului sunt disponibile în populația analitică actuală. Asocierile înregistrate cu loturile TED sunt păstrate în context.");
      warnings.push("Lista arată contractele identificate în semnal; la un contract cu mai mulți câștigători, partea fiecăruia e estimată. Numărul de oferte se referă la loturile TED asociate, nu la toate loturile anunțului.");
    } else if (award) records = await readContractEvidence(sql, sql`ct.ca_notice_id = ${award.id}`);
    warnings.push("Valoarea anunțului și suma contractelor disponibile au definiții diferite. Verifică și anunțul SEAP original; nu presupune că sumele trebuie să coincidă.");
    // Audit F14: one signal per published notice; a ceiling is never spending.
    if (e.notice_contracts === "framework") warnings.push("Anunțul conține doar plafonul unui acord-cadru. Valoarea semnalului este plafonul, nu o cheltuială, și nu se adună la totaluri.");
    warnings.push("Semnalul se numără o dată pentru fiecare anunț: versiunile republicate de SEAP sub același număr de anunț se numără o singură dată, iar lista arată contractele versiunii afișate. Același contract republicat sub alt număr de anunț, sau contractul subsecvent al unui acord-cadru, poate apărea ca semnal separat.");
  } else if (["da_concentration", "da_dependence", "da_year_end"].includes(code)) {
    const roleWhere = flag.subject_type === "authority" ? sql`da.authority_entity_id = ${flag.subject}` : sql`da.supplier_entity_id = ${flag.subject}`;
    const period = code === "da_year_end" ? sql`and ${daYear}::text = ${flag.period}` : sql``;
    const knownParties = code === "da_year_end" ? sql`` : sql`and da.authority_entity_id is not null and da.supplier_entity_id is not null and da.supplier_entity_id <> da.authority_entity_id`;
    const population = code === "da_year_end" ? sql`da.award_notice_id is null and ${eligibleDa}` : eligibleDa;
    const all = await readDaEvidence(sql, sql`${population} and ${roleWhere} ${period} ${knownParties}`);
    if (code === "da_year_end") records = all;
    else {
      // The signal's sources are the acquisitions with the main partner (owner, 6 November 2026); the profile's
      // other acquisitions are its remaining share, kept beside them as a count, a sum and the largest few.
      const split = splitPartnerRecords(code, e, flag.partner, all);
      records = split.mine;
      context.partnerId = split.partnerId;
      context.allTotalExact = sumDecimalStrings(all.map((row) => row.valueExact));
      const aside: AsideRecords = { count: split.aside.length, totalExact: sumDecimalStrings(split.aside.map((row) => row.valueExact)),
        top: [...split.aside].sort((a, b) => b.value - a.value).slice(0, ASIDE_SHOWN) };
      context.aside = aside;
    }
  } else if (["award_concentration", "award_dependence"].includes(code)) {
    records = await readContractEvidence(sql, sql`ct.closing_value > 0 and ct.authority_id is not null and ct.supplier_id is not null
      and ${flag.subject_type === "authority" ? sql`ct.authority_id = ${flag.subject}` : sql`ct.supplier_id = ${flag.subject}`}`);
  } else if (["fin_tiny_staff", "fin_public_reliance", "fin_young_reliance"].includes(code)) {
    const financials = await sql`select f.year, f.employees, f.net_turnover::text turnover
      from reference.company_financials f join core.entities ent on ent.cui_canonical = f.cui where ent.id = ${flag.subject} and ${cuiCorroborated(sql, "ent")}
        and ${code === "fin_public_reliance" ? sql`f.net_turnover > 0` : sql`f.year::text = ${flag.period}`}`;
    context.financials = financials;
    const years = financials.map(row => Number(row.year));
    if (years.length) records = [
      ...await readDaEvidence(sql, sql`${eligibleDa} and da.supplier_entity_id = ${flag.subject} and da.supplier_entity_id is distinct from da.authority_entity_id and ${daYear}::int = any(${years}::int[])`),
      ...await readContractEvidence(sql, sql`ct.supplier_id = ${flag.subject} and left(ct.finalization_date,4)::int = any(${years}::int[])`),
    ];
    warnings.push("Valorile contractate nu sunt plăți sau venituri încasate. Datele bilanțului sunt păstrate separat de înregistrările de achiziție.");
  } else if (code === "da_capacity" && /^\d{4}$/.test(String(flag.period))) {
    // rf-2026.20: the firm's direct acquisitions in the flagged year, and the balance sheets the rule could read
    // (that year or up to two before, through a corroborated CUI).
    const year = Number(flag.period);
    context.financials = await sql`select f.year, f.employees, f.net_turnover::text turnover
      from reference.company_financials f join core.entities ent on ent.cui_canonical = f.cui where ent.id = ${flag.subject} and ${cuiCorroborated(sql, "ent")}
        and f.year between ${year - 2} and ${year} order by f.year`;
    records = await readDaEvidence(sql, sql`${eligibleDa} and da.supplier_entity_id = ${flag.subject} and da.supplier_entity_id is distinct from da.authority_entity_id and ${daYear}::int = ${year}`);
    warnings.push("Achizițiile directe sunt valori înregistrate, nu încasări; cifra de afaceri vine din bilanțul anual. Contractele multianuale și subcontractarea pot explica diferența.");
  } else if (code === "net_shared_admin") {
    // The old flag stores name/year, not a stable person key. Resolve only an
    // unambiguous identity associated with this subject; never merge namesakes.
    const matches = await sql`select distinct r.person_key from reference.company_reps r
      join core.entities ent on ent.cui_canonical = r.cui
      where ent.id = ${flag.subject} and ${cuiCorroborated(sql, "ent")} and r.person_name = ${String(e.person ?? "")}
        and extract(year from r.birth_date)::text = ${String(e.birth_year ?? "")} and ${onrcIdentityBirthDate(sql, "r")}`;
    if (matches.length === 1 && matches[0]?.person_key) {
      // Same roles as the rule: a supervisory-board, insolvency or liquidation
      // role never adds a firm to the group (audit F31).
      const siblings = await sql`select distinct ent.id::text id from reference.company_reps r
        join core.entities ent on ent.cui_canonical = r.cui where r.person_key = ${matches[0].person_key}
          and ${repRoleLinksFirms(sql, "r")} and ${cuiCorroborated(sql, "ent")}`;
      const ids = siblings.map(row => String(row.id));
      context.supplierIds = ids;
      if (ids.length && flag.partner) records = [
        ...await readDaEvidence(sql, sql`${eligibleDa} and da.authority_entity_id = ${flag.partner} and da.supplier_entity_id = any(${ids}::bigint[]) and da.supplier_entity_id <> da.authority_entity_id`),
        ...await readContractEvidence(sql, sql`ct.authority_id = ${flag.partner} and ct.supplier_id = any(${ids}::bigint[])`),
      ];
    } else warnings.push("Identitatea reprezentantului nu poate fi reconstituită fără ambiguitate. Nu am substituit un grup de firme ales doar după nume.");
    warnings.push("Relațiile sunt cele din registrul disponibil acum. Un reprezentant legal nu este automat beneficiar real, iar relația curentă nu dovedește o legătură la data atribuirii.");
  } else warnings.push("Acest tip de semnal nu are încă o selecție de surse reproductibilă. Contextul calculat poate fi păstrat, dar nu înlocuiește documentele originale.");
  const result = sourceEvidence({ title: flagFindingLabel(code), methodology: String(flag.methodology_version), records, context, warnings });
  if (context.membership === "reconstructed_from_current_records") warnings.push("Selecția este reconstituită din datele actuale după criteriile semnalului. O captură o păstrează la momentul salvării.");
  if (flag.subject_type !== "award" && typeof flag.recorded_total === "string" && /^-?\d+(\.\d+)?$/.test(flag.recorded_total)) {
    // A partner signal records the profile's whole total: it is checked against all its acquisitions, not the partner's.
    const compared = typeof context.allTotalExact === "string" ? context.allTotalExact : result.totalExact;
    const [check] = await sql`select ${compared}::numeric = ${flag.recorded_total}::numeric matches`;
    context.reconciled = !!check?.matches;
    if (!check?.matches) warnings.push("Suma surselor actuale diferă de suma înregistrată în semnal. Diferența rămâne vizibilă în captură și în export.");
  }
  return result;
}
