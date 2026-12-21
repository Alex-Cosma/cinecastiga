import { canonicalEntityId, createDb, type DbSql } from "@seap/db";
import { outsideColumns } from "./entity-outside-columns";
import { cpvBinding, partnerNames } from "./entity-tx";
import type { Role } from "./marts";
import { OUTSIDE_REASONS } from "./outside-totals-words";
import { facetOf, unionOf, type Binding, type Channel, type FacetRequest, type FilterSource } from "./table-filters/server/query";
import type { Facet, FilterState } from "./table-filters/types";

type Fragment = ReturnType<DbSql>;

/*
 * „În afara totalurilor” on an institution's or a firm's page: every record of the entity that no total counts, each
 * with the reason in a column of its own (owner, 21 December 2026; first listed on 6 December 2026). One list, read
 * through the records table's filter engine (lib/table-filters), from three channels:
 *   cadre     frameworks and publications SEAP names in two ways   marts.contracts_outside_totals
 *   retinute  contracts whose value is held as a probable mistake  marts.contract_transactions_held
 *   directe   direct acquisitions no total counts                  marts.da_outside_totals
 * A contract is one row: an institution sees every firm of it on the row; a firm sees the institution. The value shown
 * is the record's whole value as the source gives it; nothing here is added to anything.
 */

export interface OutsideRow {
  src: "contract" | "da";
  /** The contract's id, or the direct acquisition's public id (negative for an award notice). */
  rid: string;
  /** Why it is outside the totals (lib/outside-totals-words.ts). */
  reason: string;
  /** 'YYYY-MM-DD', or null when the source date is not plausible. */
  date: string | null;
  title: string | null;
  cpvCode: string | null;
  cpvName: string | null;
  procedureType: string | null;
  /** The value as declared, whole; null when the source gives none. */
  valueRon: number | null;
  nWinners: number;
  /** The contract's page on the site (/contracte/{natId}); null when the source gives no public id. */
  natId: string | null;
  caNoticeId: string | null;
  /** A direct acquisition known from its award notice, not from the catalogue. */
  offline: boolean;
  /** The acquisition this one repeats or that corrects it, and the contract it equals: their pages on the site. */
  refDaId: string | null;
  refContractNatId: string | null;
  /** The administrator's written reason, for a value taken out by a decision. */
  note: string | null;
  /** The other side: the firms for an institution (all of them), the institution for a firm. */
  parties: { id: string; name: string | null }[];
}

export interface OutsidePage {
  filters?: FilterState;
  sort?: "value" | "date";
  dir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
}

export const OUTSIDE_PAGE_SIZE = 10;

const globalSql = globalThis as unknown as { entityOutsideSql?: DbSql };
const db = (database?: DbSql): DbSql => database ?? (globalSql.entityOutsideSql ??= createDb().sql);

/** A publication's kind as the list names it: one we do not know yet reads as „de verificat”. */
const kindReason = (sql: DbSql): Fragment =>
  sql`(case when t.kind in ('framework', 'contract_framework', 'calloff_framework', 'framework_calloff') then t.kind else 'stale' end)`;

/**
 * The list's channels for one entity on one side. An institution's contract with several firms is one row carrying all
 * of them (`t.winner_ids`), so the partner filter offers every firm and a chosen firm keeps the contracts it is in.
 */
export function entityOutsideSource(sql: DbSql, id: string, role: Role): FilterSource {
  const isAuth = role === "authority";
  const own: Fragment = isAuth ? sql`t.authority_id` : sql`t.supplier_id`;
  const partnerId: Fragment = isAuth ? sql`t.supplier_id` : sql`t.authority_id`;
  const names = partnerNames(sql, partnerId, isAuth);
  const partner: Binding = { kind: "list", value: partnerId, match: (ids) => sql`${partnerId} = any(${sql.array(ids)}::bigint[])`, names };
  const firms: Binding = isAuth
    ? { kind: "list", value: sql`unnest(t.winner_ids)`, match: (ids) => sql`t.winner_ids && ${sql.array(ids)}::bigint[]`, names }
    : partner;
  // All the firms of a contract share its institution, date and value: the row kept is the first by id, with the ids
  // of all of them beside it. The institution is named inside, where its index serves the read.
  const once = (table: Fragment): Fragment => isAuth
    ? sql`(select y.* from (
        select x.*, row_number() over (partition by x.contract_id order by x.supplier_id) member_no,
          array_agg(x.supplier_id) over (partition by x.contract_id) winner_ids
        from ${table} x where x.authority_id = ${id}
      ) y where y.member_no = 1) t`
    : sql`${table} t`;
  const heldValue: Fragment = sql`coalesce(t.contract_value_full, t.closing_value)`;
  const channels: Channel[] = [
    {
      name: "cadre",
      from: once(sql`marts.contracts_outside_totals`),
      where: sql`${own} = ${id}`,
      bindings: {
        data: { kind: "dates", date: sql`t.contract_date` }, motiv: { kind: "list", value: kindReason(sql) }, partener: firms,
        cpv: cpvBinding(sql), valoare: { kind: "range", value: sql`t.value_ron` },
      },
    },
    {
      name: "retinute",
      from: sql`${once(sql`marts.contract_transactions_held`)} left join core.contracts cc on cc.id = t.contract_id`,
      where: sql`${own} = ${id}`,
      bindings: {
        data: { kind: "dates", date: sql`t.finalization_date` }, motiv: { kind: "constant", value: "value_held" }, partener: firms,
        cpv: cpvBinding(sql), valoare: { kind: "range", value: heldValue },
      },
    },
    {
      name: "directe",
      from: sql`marts.da_outside_totals t`,
      where: sql`${own} = ${id}`,
      bindings: {
        data: { kind: "dates", date: sql`t.record_date` }, motiv: { kind: "list", value: sql`t.reason` }, partener: partner,
        cpv: cpvBinding(sql), valoare: { kind: "range", value: sql`t.value_ron` },
      },
    },
  ];
  return { columns: outsideColumns(isAuth), channels };
}

/** The columns of one row, the same in every channel. */
function projection(sql: DbSql, role: Role, channel: Channel): Fragment {
  const cp = role === "authority" ? sql`t.supplier_id cp_id, t.supplier_name cp_name` : sql`t.authority_id cp_id, t.authority_name cp_name`;
  if (channel.name === "cadre") {
    return sql`'contract'::text src, t.contract_id rid, ${kindReason(sql)}::text reason, t.contract_date::text d, t.title::text title, t.cpv_code::text cpv_code,
      t.cpv_name::text cpv_name, t.procedure_type::text procedure_type, t.value_ron::numeric record_value, t.n_winners::int n_winners,
      t.nat_id::bigint nat_id, t.ca_notice_id::bigint ca_notice_id, false offline, null::bigint ref_da_id, null::bigint ref_contract_nat_id,
      null::text note, ${cp}`;
  }
  if (channel.name === "retinute") {
    return sql`'contract'::text src, t.contract_id rid, 'value_held'::text reason, left(t.finalization_date, 10)::text d, null::text title, t.cpv_code::text cpv_code,
      t.cpv_name::text cpv_name, t.procedure_type::text procedure_type, coalesce(t.contract_value_full, t.closing_value)::numeric record_value,
      t.n_winners::int n_winners, cc.ca_notice_contract_id::bigint nat_id, t.ca_notice_id::bigint ca_notice_id, false offline,
      null::bigint ref_da_id, null::bigint ref_contract_nat_id, null::text note, ${cp}`;
  }
  return sql`'da'::text src, t.sicap_da_id rid, t.reason::text reason, t.record_date::text d, t.title::text title, t.cpv_code::text cpv_code,
    t.cpv_name::text cpv_name, null::text procedure_type, t.value_ron::numeric record_value, 1::int n_winners,
    null::bigint nat_id, null::bigint ca_notice_id, t.offline, t.ref_da_id::bigint ref_da_id, t.ref_contract_nat_id::bigint ref_contract_nat_id,
    t.note::text note, ${cp}`;
}

const canonical = (sql: DbSql, entityId: string) => canonicalEntityId(sql, /^\d{1,16}$/.test(entityId) ? entityId : "0");
const text = (v: unknown): string | null => (v == null ? null : String(v));

/**
 * One page of an entity's records outside the totals under the list's filters, newest first unless asked otherwise.
 * `total` counts the rows the filters keep; `all` the entity's rows without any filter (whether the page has the list).
 */
export async function getEntityOutside(
  entityId: string, role: Role, page: OutsidePage = {}, database?: DbSql,
): Promise<{ rows: OutsideRow[]; total: number; all: number }> {
  const sql = db(database);
  const id = await canonical(sql, entityId);
  const source = entityOutsideSource(sql, id, role);
  const filters = page.filters ?? {};
  const filtered = Object.keys(filters).length > 0;
  const count = async (state: FilterState): Promise<number> => {
    const rows = unionOf(sql, source.channels, state, () => sql`1`);
    return rows ? Number(((await sql`select count(*)::int c from (${rows}) u`) as unknown as { c: number }[])[0]?.c ?? 0) : 0;
  };
  const body = unionOf(sql, source.channels, filters, (channel) => projection(sql, role, channel));
  if (!body) return { rows: [], total: 0, all: filtered ? await count({}) : 0 };
  const pageSize = page.pageSize ?? OUTSIDE_PAGE_SIZE;
  const offset = (Math.max(1, Math.floor(page.page ?? 1)) - 1) * pageSize;
  const col = page.sort === "value" ? sql`record_value` : sql`d`;
  const order = page.dir === "asc" ? sql`${col} asc nulls last` : sql`${col} desc nulls last`;
  const [rows, total, all] = await Promise.all([
    sql`select * from (${body}) u order by ${order}, src asc, rid desc limit ${pageSize} offset ${offset}` as unknown as Promise<Record<string, unknown>[]>,
    count(filters),
    filtered ? count({}) : Promise.resolve(-1),
  ]);

  // Every firm of the contracts on this page, for an institution (one indexed lookup).
  const firms = new Map<string, { id: string; name: string | null }[]>();
  const contractIds = role === "authority" ? rows.filter((r) => r["src"] === "contract" && Number(r["n_winners"] ?? 1) > 1).map((r) => String(r["rid"])) : [];
  if (contractIds.length > 0) {
    const found = (await sql`
      select contract_id::text cid, supplier_id::text sid, supplier_name
      from (select contract_id, supplier_id, supplier_name from marts.contracts_outside_totals
        union all select contract_id, supplier_id, supplier_name from marts.contract_transactions_held) m
      where contract_id = any(${sql.array(contractIds)}::bigint[])
      order by contract_id, supplier_name, supplier_id
    `) as unknown as { cid: string; sid: string; supplier_name: string | null }[];
    for (const m of found) {
      const list = firms.get(m.cid) ?? [];
      if (!list.some((x) => x.id === m.sid)) list.push({ id: m.sid, name: m.supplier_name });
      firms.set(m.cid, list);
    }
  }
  // A firm the partner filter names stands first on its contract's row.
  const asked = filters["partener"];
  const askedIds = new Set(asked && (asked.kind === "pick" || asked.kind === "options") ? asked.values : []);
  const partiesOf = (r: Record<string, unknown>): { id: string; name: string | null }[] => {
    const all = r["src"] === "contract" ? firms.get(String(r["rid"])) : undefined;
    if (all && all.length > 0) return [...all.filter((m) => askedIds.has(m.id)), ...all.filter((m) => !askedIds.has(m.id))];
    return r["cp_id"] == null ? [] : [{ id: String(r["cp_id"]), name: text(r["cp_name"]) }];
  };

  return {
    total,
    all: all < 0 ? total : all,
    rows: rows.map((r) => ({
      src: r["src"] === "contract" ? ("contract" as const) : ("da" as const),
      rid: String(r["rid"]),
      reason: (OUTSIDE_REASONS as readonly string[]).includes(String(r["reason"])) ? String(r["reason"]) : "stale",
      date: /^\d{4}-\d{2}-\d{2}$/.test(String(r["d"] ?? "")) ? String(r["d"]) : null,
      title: text(r["title"]),
      cpvCode: text(r["cpv_code"]),
      cpvName: text(r["cpv_name"]),
      procedureType: text(r["procedure_type"]),
      valueRon: r["record_value"] == null ? null : Number(r["record_value"]),
      nWinners: Number(r["n_winners"] ?? 1),
      natId: text(r["nat_id"]),
      caNoticeId: text(r["ca_notice_id"]),
      offline: r["offline"] === true,
      refDaId: text(r["ref_da_id"]),
      refContractNatId: text(r["ref_contract_nat_id"]),
      note: text(r["note"]),
      parties: partiesOf(r),
    })),
  };
}

/** One funnel of the list: the column's values in the rows the other filters keep. */
export async function getEntityOutsideFacet(
  entityId: string, role: Role, key: string, filters: FilterState, request: FacetRequest = {}, database?: DbSql,
): Promise<Facet> {
  const sql = db(database);
  const id = await canonical(sql, entityId);
  return facetOf(sql, entityOutsideSource(sql, id, role), key, filters, request);
}
