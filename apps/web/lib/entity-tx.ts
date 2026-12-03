import { canonicalEntityId, contractKind, createDb, type DbSql } from "@seap/db";
import { NO_PACKAGE, NO_SIGNAL, PACKAGE, SINGLE_BIDDER, txColumns } from "./entity-tx-columns";
import type { DaTx, Role } from "./marts";
import { facetOf, normalizedPattern, unionOf, type Binding, type Channel, type FacetRequest, type FilterSource } from "./table-filters/server/query";
import type { Facet, FilterState } from "./table-filters/types";

type Fragment = ReturnType<DbSql>;

/*
 * The entity page's records table: an entity's direct acquisitions and contracts in one list, filtered by its
 * column funnels (owner decision of 4 November 2026). Three channels:
 *   directe    direct acquisitions in the total (value above 0 and at most 2 million lei)
 *   excluse    the other direct acquisitions, read only when the type funnel chooses them
 *   contracte  contracts awarded through procedures (one row per consortium member, the value an equal share)
 * Every filter, every funnel's counts and the page's rows come from the same channels (lib/table-filters).
 */

const g = globalThis as unknown as { __seapSql?: DbSql };
const db = (): DbSql => (g.__seapSql ??= createDb().sql);

const VALUE_CAP = 2_000_000;

interface EntitySide {
  /** The entity's own column, its partner's id and name. */
  own: Fragment;
  partnerId: Fragment;
  partnerName: Fragment;
}

function side(sql: DbSql, role: Role): EntitySide {
  return role === "authority"
    ? { own: sql`t.authority_id`, partnerId: sql`t.supplier_id`, partnerName: sql`t.supplier_name` }
    : { own: sql`t.supplier_id`, partnerId: sql`t.authority_id`, partnerName: sql`t.authority_name` };
}

/** The bindings every channel shares: date, partner, CPV, value. */
function common(sql: DbSql, s: EntitySide): Record<string, Binding> {
  return {
    data: { kind: "dates", date: sql`t.finalization_date` },
    partener: {
      kind: "list", value: s.partnerId,
      match: (ids) => sql`${s.partnerId} = any(${sql.array(ids)}::bigint[])`,
      names: {
        lookup: (ids) => sql`select id::text v, name_display l from core.entities where id = any(${sql.array(ids.filter((v) => /^\d+$/.test(v)))}::bigint[])`,
        search: (term) => sql`${s.partnerId} in (select id from core.entities where name_normalized like ${normalizedPattern(term)})`,
      },
    },
    cpv: {
      kind: "list", value: sql`t.cpv_code`,
      names: {
        lookup: (codes) => sql`select code v, name_ro l from core.cpv_codes where code = any(${sql.array(codes)}::text[])`,
        search: (term) => /^\d/.test(term)
          ? sql`t.cpv_code like ${`${term.replace(/[^\d-]/g, "")}%`}`
          : sql`t.cpv_code in (select code from core.cpv_codes where lower(unaccent(name_ro)) like ${normalizedPattern(term)})`,
      },
    },
    valoare: { kind: "range", value: sql`t.closing_value` },
  };
}

/** A direct acquisition's signals: the codes on it, or „fără semnal”. */
function daSignals(sql: DbSql): Binding {
  return {
    kind: "list",
    value: sql`unnest(case when cardinality(t.da_flags) = 0 then array[${NO_SIGNAL}]::text[] else t.da_flags end)`,
    match: (codes) => {
      const flags = codes.filter((c) => c !== NO_SIGNAL && c !== SINGLE_BIDDER);
      const parts: Fragment[] = [];
      if (flags.length > 0) parts.push(sql`t.da_flags && ${sql.array(flags)}::text[]`);
      if (codes.includes(NO_SIGNAL)) parts.push(sql`cardinality(t.da_flags) = 0`);
      return parts.length === 0 ? sql`false` : parts.length === 1 ? parts[0]! : sql`(${parts[0]!} or ${parts[1]!})`;
    },
  };
}

/** A direct purchase of goods written as packages, or not (owner, 3 December 2026). */
function daPackage(sql: DbSql): Binding {
  return { kind: "list", value: sql`case when t.package then ${PACKAGE}::text else ${NO_PACKAGE}::text end` };
}

/** A contract's lead: a single reported offer, or none. */
function contractSignals(sql: DbSql): Binding {
  return {
    kind: "list",
    value: sql`case when t.is_single_bidder then ${SINGLE_BIDDER}::text else ${NO_SIGNAL}::text end`,
    match: (codes) => {
      const single = codes.includes(SINGLE_BIDDER);
      const none = codes.includes(NO_SIGNAL);
      return single && none ? sql`true` : single ? sql`t.is_single_bidder is true` : none ? sql`t.is_single_bidder is not true` : sql`false`;
    },
  };
}

/** The table's channels for one entity on one side. */
export function entityTxSource(sql: DbSql, id: string, role: Role): FilterSource {
  const s = side(sql, role);
  const shared = common(sql, s);
  const channels: Channel[] = [
    {
      name: "directe",
      from: sql`marts.da_transactions t`,
      where: sql`${s.own} = ${id} and t.closing_value > 0 and t.closing_value <= ${VALUE_CAP}`,
      bindings: { ...shared, tip: { kind: "constant", value: "directe" }, semnale: daSignals(sql), pachet: daPackage(sql) },
    },
    {
      name: "excluse",
      from: sql`marts.da_transactions t`,
      where: sql`${s.own} = ${id} and (t.closing_value is null or t.closing_value <= 0 or t.closing_value > ${VALUE_CAP})`,
      bindings: { ...shared, tip: { kind: "constant", value: "excluse" }, semnale: daSignals(sql), pachet: daPackage(sql) },
      optIn: "tip",
    },
    {
      name: "contracte",
      // The counted contracts and, marked, the ones the value review holds out of the totals (owner, 26 November 2026).
      from: sql`(select x.*, false value_held from marts.contract_transactions x
        union all select h.*, true from marts.contract_transactions_held h) t left join core.contracts cc on cc.id = t.contract_id`,
      where: sql`${s.own} = ${id} and t.closing_value > 0`,
      bindings: { ...shared, tip: { kind: "constant", value: "contracte" }, semnale: contractSignals(sql), pachet: { kind: "constant", value: NO_PACKAGE } },
    },
  ];
  return { columns: txColumns(role === "authority"), channels };
}

/** The columns of one row, the same in every channel (channel-specific ones null-padded). */
function projection(sql: DbSql, role: Role, channel: Channel): Fragment {
  const s = side(sql, role);
  if (channel.name === "contracte") {
    return sql`'contract' src, t.contract_id::text rid, t.contract_no code, ${s.partnerName} cp_name, ${s.partnerId} cp_id,
      t.county, t.cpv_code, t.cpv_name, null::numeric estimated_value_ron, t.closing_value,
      t.finalization_date, array[]::text[] da_flags,
      t.procedure_type, t.ca_notice_id, t.is_single_bidder single_bidder,
      cc.ca_notice_contract_id nat_id, false value_suspect,
      t.n_winners, t.contract_value_full, ${contractKind(sql, "cc")} financial_kind, t.value_held, false package`;
  }
  return sql`'da' src, t.sicap_da_id::text rid, t.da_code code, ${s.partnerName} cp_name, ${s.partnerId} cp_id,
    t.county, t.cpv_code, t.cpv_name, t.estimated_value_ron, t.closing_value,
    t.finalization_date, t.da_flags,
    null::text procedure_type, null::bigint ca_notice_id, null::boolean single_bidder,
    null::bigint nat_id, t.value_suspect,
    null::int n_winners, null::numeric contract_value_full, null::text financial_kind, false value_held, t.package`;
}

export interface TxPage {
  filters: FilterState;
  sort?: "value" | "date";
  dir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
  /**
   * An institution's table shows a consortium contract as one row with all its members (UX audit Z5-11, 16 November
   * 2026): a page never splits one contract's member records. A page holds `pageSize` rows of the table (a consortium
   * contract is one row, however many members it has: owner, 20 November 2026), and `groups` counts those rows.
   */
  wholeConsortia?: boolean;
}

const canonical = (sql: DbSql, entityId: string) => canonicalEntityId(sql, /^\d+$/.test(entityId) ? entityId : "0");

/** One page of an entity's records under the table's filters, and how many there are. */
export async function getEntityTransactions(entityId: string, role: Role, q: TxPage): Promise<{ rows: DaTx[]; total: number; groups: number }> {
  const sql = db();
  const id = await canonical(sql, entityId);
  const source = entityTxSource(sql, id, role);
  const body = unionOf(sql, source.channels, q.filters, (channel) => projection(sql, role, channel));
  if (!body) return { rows: [], total: 0, groups: 0 };
  const grouped = Boolean(q.wholeConsortia && role === "authority");
  const pageSize = q.pageSize ?? 50;
  const offset = ((q.page ?? 1) - 1) * pageSize;
  const col = q.sort === "date" ? sql`finalization_date` : sql`closing_value`;
  const order = q.dir === "asc" ? sql`${col} asc nulls last` : sql`${col} desc nulls last`;

  // The members of one consortium contract split its value equally (the first takes the remaining bani) and share its
  // date, so they are neighbours in either order: one row of the table. A page takes `pageSize` such rows, numbered by
  // where each contract's first record falls. A member with its own published value is not an equal share and stays
  // a row of its own, where its value puts it.
  const groupKey = sql`case when u.src = 'contract' and coalesce(u.n_winners, 1) > 1
    and abs(u.closing_value - u.contract_value_full / u.n_winners) < 1 then u.rid::text end`;
  const rows = (grouped
    ? await sql`
      select * from (
        select f.*, dense_rank() over (order by f.first_rn) row_no
        from (
          select o.*, min(o.rn) over (partition by coalesce(o.gk, o.rn::text)) first_rn
          from (
            select u.*, row_number() over (order by ${order}, src asc, rid::bigint asc, cp_id asc nulls last) rn,
              ${groupKey} gk
            from (${body}) u
          ) o
        ) f
      ) p
      where p.row_no > ${offset} and p.row_no <= ${offset + pageSize}
      order by p.rn
    `
    : await sql`
      select * from (${body}) u
      order by ${order}, src asc, rid::bigint asc, cp_id asc nulls last
      limit ${pageSize} offset ${offset}
    `) as unknown as Record<string, unknown>[];
  const totalRows = (grouped
    ? await sql`select count(*)::int c, (count(*) filter (where ${groupKey} is null) + count(distinct ${groupKey}))::int g from (${body}) u`
    : await sql`select count(*)::int c, count(*)::int g from (${body}) u`) as unknown as { c: number; g: number }[];

  // Name the other members of each consortium on this page (one indexed lookup).
  const consortiumIds = [...new Set(rows
    .filter((r) => r["src"] === "contract" && Number(r["n_winners"] ?? 1) > 1)
    .map((r) => String(r["rid"])))];
  const members = new Map<string, { supplierId: string; name: string | null }[]>();
  if (consortiumIds.length > 0) {
    const memberRows = (await sql`
      select contract_id::text cid, supplier_id::text sid, supplier_name
      from (select contract_id, supplier_id, supplier_name from marts.contract_transactions
        union all select contract_id, supplier_id, supplier_name from marts.contract_transactions_held) m
      where contract_id = any(${sql.array(consortiumIds)}::bigint[])
      order by contract_id, supplier_id
    `) as unknown as { cid: string; sid: string; supplier_name: string | null }[];
    for (const m of memberRows) {
      const list = members.get(m.cid) ?? [];
      list.push({ supplierId: m.sid, name: m.supplier_name });
      members.set(m.cid, list);
    }
  }
  // The published title of each direct acquisition on this page (one indexed lookup; UX audit Z5-06): what was bought,
  // beside its CPV category.
  const daIds = rows.filter((r) => r["src"] === "da").map((r) => String(r["rid"]));
  const titles = new Map<string, string>();
  if (daIds.length > 0) {
    const titleRows = (await sql`
      select d.sicap_da_id::text id, nullif(btrim(r.payload->>'directAcquisitionName'), '') title
      from core.direct_acquisitions d
      left join raw.raw_documents r on r.id = d.raw_id
      where d.sicap_da_id = any(${sql.array(daIds)}::bigint[])
    `) as unknown as { id: string; title: string | null }[];
    for (const t of titleRows) if (t.title) titles.set(t.id, t.title);
  }
  const winnerOf = (r: Record<string, unknown>) => (role === "authority" ? String(r["cp_id"]) : String(id));
  const othersOf = (r: Record<string, unknown>) => (members.get(String(r["rid"])) ?? [])
    .filter((m) => m.supplierId !== winnerOf(r))
    .slice(0, 4)
    .flatMap((m) => (m.name ?? "").length > 0 ? [{ id: m.supplierId, name: m.name! }] : []);

  return {
    total: Number(totalRows[0]?.c ?? 0),
    groups: Number(totalRows[0]?.g ?? 0),
    rows: rows.map((r) => ({
      src: r["src"] === "contract" ? ("contract" as const) : ("da" as const),
      sicapDaId: String(r["rid"]),
      daCode: (r["code"] as string | null) ?? null,
      partnerId: r["cp_id"] != null ? String(r["cp_id"]) : null,
      partnerName: (r["cp_name"] as string | null) ?? null,
      county: (r["county"] as string | null) ?? null,
      cpvCode: (r["cpv_code"] as string | null) ?? null,
      cpvName: (r["cpv_name"] as string | null) ?? null,
      estimatedValueRon: r["estimated_value_ron"] != null ? Number(r["estimated_value_ron"]) : null,
      closingValue: r["closing_value"] != null ? Number(r["closing_value"]) : null,
      closingValueExact: r["closing_value"] != null ? String(r["closing_value"]) : null,
      finalizationDate: (r["finalization_date"] as string | null) ?? null,
      daFlags: (r["da_flags"] as string[] | null) ?? [],
      procedureType: (r["procedure_type"] as string | null) ?? null,
      caNoticeId: r["ca_notice_id"] != null ? String(r["ca_notice_id"]) : null,
      singleBidder: (r["single_bidder"] as boolean | null) ?? null,
      natId: r["nat_id"] != null ? String(r["nat_id"]) : null,
      valueSuspect: Boolean(r["value_suspect"]),
      package: r["package"] === true,
      valueHeld: r["value_held"] === true,
      nWinners: r["n_winners"] != null ? Number(r["n_winners"]) : null,
      contractValueFull: r["contract_value_full"] != null ? Number(r["contract_value_full"]) : null,
      financialKind: (r["financial_kind"] as string | null) ?? null,
      consortiumOthers: othersOf(r).map((m) => m.name),
      consortiumMembers: othersOf(r),
      title: r["src"] === "da" ? titles.get(String(r["rid"])) ?? null : null,
    })),
  };
}

/** One funnel of an entity's table: the column's values in the rows the other filters keep. */
export async function getEntityTxFacet(entityId: string, role: Role, key: string, filters: FilterState, request: FacetRequest = {}): Promise<Facet> {
  const sql = db();
  const id = await canonical(sql, entityId);
  return facetOf(sql, entityTxSource(sql, id, role), key, filters, request);
}
