import { daActivityDate, daValueHeldPublished, type DbSql } from "@seap/db";
import type { DrillRow } from "./ask/compile";
import { sumDecimalStrings } from "./ask/evidence";
import { roCount } from "./ro-count";
export type SourceRecord = DrillRow & { originalValueExact?: string | null };

/** A server-selected population, suitable for viewing and freezing in a case. */
export interface SourceEvidence {
  title: string;
  methodology: string;
  records: SourceRecord[];
  totalExact: string;
  sourceCount: number;
  context: Record<string, unknown>;
  warnings: string[];
}

// Fail explicitly before saving an incomplete finding. Query captures have their
// own paged pipeline; these named findings are deliberately bounded.
export const FINDING_SOURCE_LIMIT = 200_000;
export function completeFindingRows<T extends DrillRow>(rows: T[]): T[] {
  if (rows.length > FINDING_SOURCE_LIMIT) throw new Error("Această selecție depășește 200.000 de surse. Nu am salvat o captură parțială. Restrânge perioada în Construiește.");
  return rows;
}

export function sourceEvidence(input: Omit<SourceEvidence, "sourceCount" | "totalExact">): SourceEvidence {
  const records = completeFindingRows(input.records);
  const unknown = records.filter(row => row.originalValueExact === null).length;
  if (unknown) input.warnings.push(`${unknown === 1 ? "O înregistrare nu are" : `${roCount(unknown, "", "înregistrări")} nu au`} valoare publicată. Suma afișată include numai valorile cunoscute; lipsa nu este zero.`);
  return { ...input, records, sourceCount: records.length, totalExact: sumDecimalStrings(records.map(row => row.valueExact)) };
}

/**
 * The published names of records, keyed `${src}:${refId}`: a direct acquisition's from its source document, a
 * contract's title. A record without one keeps its CPV name where it is shown.
 */
export async function readRecordTitles(sql: DbSql, records: readonly Pick<DrillRow, "src" | "refId">[]): Promise<Map<string, string>> {
  const daIds = records.filter((r) => r.src === "da" && r.refId).map((r) => r.refId!);
  const contractIds = records.filter((r) => r.src === "contracts" && r.refId).map((r) => r.refId!);
  const titles = new Map<string, string>();
  if (daIds.length) for (const row of await sql`select da.sicap_da_id::text id, coalesce(nullif(btrim(da.contract_object), ''), raw.payload->>'directAcquisitionName') title
    from core.direct_acquisitions da left join raw.raw_documents raw on raw.id = da.raw_id and da.award_notice_id is null where da.sicap_da_id = any(${daIds}::bigint[])`)
    if (row.title) titles.set(`da:${row.id}`, String(row.title));
  if (contractIds.length) for (const row of await sql`select ca_notice_contract_id::text id, title from core.contracts where ca_notice_contract_id = any(${contractIds}::bigint[])`)
    if (row.title) titles.set(`contracts:${row.id}`, String(row.title));
  return titles;
}

/** Aliases are da (raw acquisition), a (authority), s (supplier). */
export async function readDaEvidence(sql: DbSql, where: ReturnType<DbSql>): Promise<SourceRecord[]> {
  const rows = await sql`select da.da_code "daCode", (${daActivityDate(sql, "da")} at time zone 'Europe/Bucharest')::date::text date,
      da.authority_entity_id::text "authorityId", a.name_display authority, a.county,
      -- A recorded supplier equal to the authority is not a supplier (audit F12), as in
      -- marts.da_transactions: no supplier entity or link, the source name stays.
      nullif(da.supplier_entity_id, da.authority_entity_id)::text "supplierId", s.name_display supplier,
      da.cpv_code "cpvCode", cpv.name_ro "cpvName", coalesce(da.closing_value, 0)::text "valueExact",
      da.closing_value::text "originalValueExact",
      'da'::text src, da.sicap_da_id::text "refId", null::text "caNoticeId", null::text "tedPubnum",
      da.estimated_value_ron::text "estimatedValueRon", da.state,
      da.closing_value is null or da.closing_value <= 0 or ${daValueHeldPublished(sql, "da")} "valueSuspect",
      null::int "nWinners", null::text "contractValueFull"
    from core.direct_acquisitions da
    left join core.entities a on a.id = da.authority_entity_id
    left join core.entities s on s.id = da.supplier_entity_id
    left join core.cpv_codes cpv on cpv.code = da.cpv_code
    where ${where} order by da.sicap_da_id limit ${FINDING_SOURCE_LIMIT + 1}`;
  return completeFindingRows(rows.map(row => ({ ...row, value: Number(row.valueExact), estimatedValueRon: row.estimatedValueRon === null ? null : Number(row.estimatedValueRon) })) as SourceRecord[]);
}

/** Canonical contract-supplier allocations; alias ct. */
export async function readContractEvidence(sql: DbSql, where: ReturnType<DbSql>): Promise<DrillRow[]> {
  const rows = await sql`select ct.notice_no "daCode", left(ct.finalization_date, 10) date,
      ct.authority_id::text "authorityId", ct.authority_name authority, ct.county,
      ct.supplier_id::text "supplierId", ct.supplier_name supplier,
      ct.cpv_code "cpvCode", ct.cpv_name "cpvName", ct.closing_value::text "valueExact",
      'contracts'::text src, contract.ca_notice_contract_id::text "refId", ct.ca_notice_id::text "caNoticeId", ct.ted_pubnum "tedPubnum",
      null::numeric "estimatedValueRon", null::text state, false "valueSuspect",
      ct.n_winners "nWinners", ct.contract_value_full::text "contractValueFull"
    from marts.contract_transactions ct join core.contracts contract on contract.id = ct.contract_id where ${where}
    order by ct.contract_id, ct.supplier_id limit ${FINDING_SOURCE_LIMIT + 1}`;
  return completeFindingRows(rows.map(row => ({ ...row, value: Number(row.valueExact) })) as DrillRow[]);
}
