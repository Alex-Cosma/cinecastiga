import { canonicalEntityId, createDb, type DbSql } from "@seap/db";
import type { Role } from "./marts";

/*
 * „În afara totalurilor” on an institution's or a firm's page (owner, 6 December 2026): its framework agreements and
 * the publications SEAP names in two ways, which no total counts and no list showed. Read from
 * marts.contracts_outside_totals (packages/db/src/contracts-outside.ts), newest first, one row per publication: an
 * institution sees every firm of a framework on its row; a firm sees the institution.
 */

export interface OutsideRow {
  contractId: string;
  /** The publication's page on the site (/contracte/{natId}); null when the source gives no public id. */
  natId: string | null;
  caNoticeId: string | null;
  noticeNo: string | null;
  title: string | null;
  cpvName: string | null;
  procedureType: string | null;
  /** The value as declared, whole. */
  valueRon: number;
  nWinners: number;
  /** 'YYYY-MM-DD', or null when the source date is not plausible. */
  date: string | null;
  kind: string;
  /** The other side: the firms for an institution (all of them), the institution for a firm. */
  parties: { id: string; name: string | null }[];
}

export const OUTSIDE_PAGE_SIZE = 10;

const globalSql = globalThis as unknown as { entityOutsideSql?: DbSql };

export async function getEntityOutside(entityId: string, role: Role, page = 1, database?: DbSql): Promise<{ rows: OutsideRow[]; total: number }> {
  const q = database ?? (globalSql.entityOutsideSql ??= createDb().sql);
  const id = await canonicalEntityId(q, /^\d{1,16}$/.test(entityId) ? entityId : "0");
  const own = role === "authority" ? q`o.authority_id` : q`o.supplier_id`;
  const offset = (Math.max(1, Math.floor(page)) - 1) * OUTSIDE_PAGE_SIZE;
  const rows = await q`
    with mine as (
      select o.contract_id, min(o.nat_id) nat_id, min(o.ca_notice_id) ca_notice_id, min(o.notice_no) notice_no, min(o.title) title,
        min(o.cpv_name) cpv_name, min(o.procedure_type) procedure_type, min(o.value_ron) value_ron, min(o.n_winners) n_winners,
        min(o.contract_date) contract_date, min(o.kind) kind, min(o.authority_id) authority_id, min(o.authority_name) authority_name
      from marts.contracts_outside_totals o
      where ${own} = ${id}
      group by o.contract_id
    ), shown as (
      select m.*, count(*) over ()::int total from mine m
      order by m.contract_date desc nulls last, m.contract_id desc
      limit ${OUTSIDE_PAGE_SIZE} offset ${offset}
    )
    select s.*, ${role === "authority"
      ? q`(select jsonb_agg(jsonb_build_object('id', w.supplier_id::text, 'name', w.supplier_name) order by w.supplier_name, w.supplier_id)
          from marts.contracts_outside_totals w where w.contract_id = s.contract_id)`
      : q`jsonb_build_array(jsonb_build_object('id', s.authority_id::text, 'name', s.authority_name))`} parties
    from shown s
    order by s.contract_date desc nulls last, s.contract_id desc`;
  let total = Number(rows[0]?.total ?? 0);
  // A page past the end has no rows to carry the count.
  if (rows.length === 0 && offset > 0) {
    const [n] = await q`select count(distinct o.contract_id)::int n from marts.contracts_outside_totals o where ${own} = ${id}`;
    total = Number(n?.n ?? 0);
  }
  return {
    total,
    rows: rows.map((r) => ({
      contractId: String(r.contract_id),
      natId: r.nat_id == null ? null : String(r.nat_id),
      caNoticeId: r.ca_notice_id == null ? null : String(r.ca_notice_id),
      noticeNo: (r.notice_no as string | null) ?? null,
      title: (r.title as string | null) ?? null,
      cpvName: (r.cpv_name as string | null) ?? null,
      procedureType: (r.procedure_type as string | null) ?? null,
      valueRon: Number(r.value_ron),
      nWinners: Number(r.n_winners ?? 1),
      date: (r.contract_date as string | null) ?? null,
      kind: String(r.kind),
      parties: ((r.parties as { id: string; name: string | null }[] | null) ?? []),
    })),
  };
}
