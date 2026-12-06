import { canonicalEntityId, createDb, type DbSql } from "@seap/db";
import { FLAG_META } from "../flags";
import { getEntityFlags, getEntityYears, type EntityYear, type Role } from "../marts";
import type { ExportOptions } from "./options";

/*
 * What an entity's export shows (owner, 6 December 2026), read on the populations of the entity's page: accepted
 * direct purchases above 0 and at most 2 million lei, and procedure contracts and call-offs with a positive value, a
 * consortium's contract as each winner's equal share. A period is by the year of finalisation (direct purchases) or of
 * signing (contracts); records without a usable date are counted only when no period is chosen. Amounts are
 * contracted values, not payments.
 */

export interface ExportPartner { id: string | null; name: string | null; n: number; value: number; share: number }
export interface ExportRecord {
  date: string | null; src: "da" | "contract"; partner: string | null; object: string | null; procedure: string | null;
  value: number; nWinners: number;
}
export interface ExportOutside { date: string | null; title: string | null; partner: string | null; nPartners: number; kind: string; value: number }
export interface ExportSignal { label: string; short: string }

export interface EntityExportData {
  id: string;
  name: string;
  cui: string | null;
  county: string | null;
  role: Role;
  /** In the period. */
  summary: { nDa: number; nCt: number; nContracts: number; value: number; valueDa: number; valueCt: number; partners: number };
  /** Every year of the entity, for the chart (the period is marked on it). */
  years: EntityYear[];
  partners: ExportPartner[];
  records: ExportRecord[];
  outside: { rows: ExportOutside[]; total: number };
  signals: ExportSignal[];
}

const g = globalThis as unknown as { entityExportSql?: DbSql };

export async function getEntityExportData(entityId: string, role: Role, o: ExportOptions, database?: DbSql): Promise<EntityExportData | null> {
  const q = database ?? (g.entityExportSql ??= createDb().sql);
  if (!/^\d{1,16}$/.test(entityId)) return null;
  const id = await canonicalEntityId(q, entityId);
  const [entity] = await q`select name_display, cui_canonical, cui_valid, county from core.entities where id = ${id}`;
  if (!entity) return null;
  const isAuth = role === "authority";
  const own = isAuth ? q`authority_id` : q`supplier_id`;
  const partnerId = isAuth ? q`supplier_id` : q`authority_id`;
  const partnerName = isAuth ? q`supplier_name` : q`authority_name`;
  const open = o.from === null && o.to === null;
  const lo = String(o.from ?? 0).padStart(4, "0"), hi = String(o.to ?? 9999);
  const inPeriod = (date: ReturnType<DbSql>) => open ? q`true` : q`left(${date}, 4) between ${lo} and ${hi}`;
  const want = (s: ExportOptions["sections"][number]) => o.sections.includes(s);
  // One row per record of the page's totals, in the period.
  const population = q`
    select 'da'::text src, ${partnerId} pid, ${partnerName} pname, closing_value v, finalization_date d, cpv_name obj, null::text proc, 1 nw, null::bigint cid
    from marts.da_transactions
    where ${own} = ${id} and closing_value > 0 and closing_value <= 2000000 and ${inPeriod(q`finalization_date`)}
    union all
    select 'contract', ${partnerId}, ${partnerName}, closing_value, finalization_date, cpv_name, procedure_type, n_winners, contract_id
    from marts.contract_transactions
    where ${own} = ${id} and closing_value > 0 and ${inPeriod(q`finalization_date`)}`;
  const [summaryRows, years, partnerRows, recordRows, outsideRows, flags] = await Promise.all([
    q`select count(*) filter (where src = 'da')::int n_da, count(*) filter (where src = 'contract')::int n_ct,
        count(distinct cid)::int contracts, coalesce(sum(v), 0)::text value,
        coalesce(sum(v) filter (where src = 'da'), 0)::text value_da, coalesce(sum(v) filter (where src = 'contract'), 0)::text value_ct,
        count(distinct pid)::int partners
      from (${population}) u`,
    want("rezumat") ? getEntityYears(id, role).then((y) => y.years) : Promise.resolve([] as EntityYear[]),
    want("parteneri") || want("rezumat") ? q`
      with agg as (select pid, max(pname) pname, count(*)::int n, sum(v) t from (${population}) u group by pid)
      select agg.pid::text pid, agg.pname, agg.n, agg.t::text total, (agg.t / nullif((select sum(t) from agg), 0))::float8 share
      from agg order by agg.t desc nulls last, agg.pid asc nulls last limit ${want("parteneri") ? o.rows : 10}` : Promise.resolve([]),
    want("inregistrari") ? q`
      -- The amounts leave as text, exact; the order is by the number, never by an output column of that name.
      select u.src, u.pname, u.v::text amount, u.d, u.obj, u.proc, u.nw from (${population}) u
      order by ${o.order === "data" ? q`u.d desc nulls last, u.v desc` : q`u.v desc, u.d desc nulls last`}, u.src, u.pid nulls last limit ${o.rows}` : Promise.resolve([]),
    want("afara") ? q`
      with mine as (
        select x.contract_id, min(x.title) title, min(x.value_ron) v, min(x.contract_date) d, min(x.kind) kind,
          min(${isAuth ? q`x.supplier_name` : q`x.authority_name`}) pname,
          (select count(*)::int from marts.contracts_outside_totals w where w.contract_id = x.contract_id) np
        from marts.contracts_outside_totals x
        where ${isAuth ? q`x.authority_id` : q`x.supplier_id`} = ${id} and ${inPeriod(q`x.contract_date`)}
        group by x.contract_id
      )
      select m.contract_id, m.title, m.v::text amount, m.d, m.kind, m.pname, m.np, count(*) over ()::int total from mine m
      order by ${o.order === "data" ? q`m.d desc nulls last, m.contract_id desc` : q`m.v desc, m.contract_id desc`} limit ${o.rows}` : Promise.resolve([]),
    want("semnale") ? getEntityFlags(id) : Promise.resolve([]),
  ]);
  const s = summaryRows[0]!;
  return {
    id, role,
    name: String(entity.name_display ?? `Entitate #${id}`),
    cui: entity.cui_valid && entity.cui_canonical ? String(entity.cui_canonical) : null,
    county: (entity.county as string | null) ?? null,
    summary: { nDa: Number(s.n_da), nCt: Number(s.n_ct), nContracts: Number(s.contracts), value: Number(s.value), valueDa: Number(s.value_da), valueCt: Number(s.value_ct), partners: Number(s.partners) },
    years,
    partners: partnerRows.map((r) => ({ id: r.pid == null ? null : String(r.pid), name: (r.pname as string | null) ?? null, n: Number(r.n), value: Number(r.total ?? 0), share: Number(r.share ?? 0) })),
    records: recordRows.map((r) => ({ date: (r.d as string | null) ?? null, src: r.src as "da" | "contract", partner: (r.pname as string | null) ?? null,
      object: (r.obj as string | null) ?? null, procedure: (r.proc as string | null) ?? null, value: Number(r.amount), nWinners: Number(r.nw ?? 1) })),
    outside: { total: Number(outsideRows[0]?.total ?? 0), rows: outsideRows.map((r) => ({ date: (r.d as string | null) ?? null, title: (r.title as string | null) ?? null,
      partner: (r.pname as string | null) ?? null, nPartners: isAuth ? Number(r.np ?? 1) : 1, kind: String(r.kind), value: Number(r.amount) })) },
    signals: (flags.find((f) => f.role === role)?.flags ?? []).flatMap((code) => { const m = FLAG_META[code]; return m ? [{ label: m.label ?? m.title, short: m.short }] : []; }),
  };
}
