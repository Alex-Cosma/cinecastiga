import { canonicalEntityId, createDb, type DbSql } from "@seap/db";
import { FLAG_META } from "../flags";
import { getEntityFlags, getEntityYears, type EntityYear, type Role } from "../marts";
import type { ExportOptions } from "./options";

/*
 * What an entity's export shows (owner, 6 December 2026), read on the populations of the entity's page: accepted
 * direct purchases above 0 and at most 2 million lei, and procedure contracts and call-offs with a positive value.
 * A period is by the year of finalisation (direct purchases) or of signing (contracts); records without a usable date
 * are counted only when no period is chosen. Amounts are contracted values as recorded, not payments, and never
 * adjusted for inflation.
 *
 * A contract with several winners is one row per winner in the mart, at an estimated equal share. The export follows
 * the entity's page (owner, 15 December 2026):
 *   - a record is the contract: its whole value, the other winners named, once in an institution's list;
 *   - a firm's totals are its own: what it won alone plus the whole value of the contracts won with other winners;
 *   - an institution's totals are unchanged, and how they divide between its firms keeps the equal shares, marked as
 *     an estimate.
 */

export interface ExportPartner {
  id: string | null; name: string | null; n: number;
  /** An institution's firm: the firm's part of the institution's total. A firm's institution: what the firm won there, alone or with other winners. */
  value: number;
  /** An institution's firm: the part of the institution's total. Not a part of a whole on a firm's list (0). */
  share: number;
  /** A firm's institution: the part of `value` won with other winners, at the contracts' whole value. */
  joint: number;
  /** An institution's firm: `value` includes estimated equal shares of contracts with several winners. */
  estimated: boolean;
}
export interface ExportRecord {
  date: string | null; src: "da" | "contract"; partner: string | null; object: string | null; procedure: string | null;
  /** The acquisition's value, or the contract's whole value. */
  value: number; nWinners: number;
  /** A contract with several winners: the names of the others (beside `partner` on an institution's list, beside the firm on its own). */
  others: string[];
}
/** A record outside the totals: `kind` is its reason (lib/outside-totals-words.ts); `value` null when the source gives none. */
export interface ExportOutside { date: string | null; title: string | null; partner: string | null; nPartners: number; kind: string; value: number | null }
export interface ExportSignal { label: string; short: string }

export interface EntityExportData {
  id: string;
  name: string;
  cui: string | null;
  county: string | null;
  role: Role;
  /**
   * In the period. `value`: an institution's total, or a firm's own total (`alone + joint`). `nCt`: the contracts the
   * records list holds (an institution's contract once). `alone`: direct purchases and contracts with one winner;
   * `joint`: the whole value of the `nJoint` contracts with several winners (a firm's second fact; for an institution
   * the same sum, shown nowhere).
   */
  summary: { nDa: number; nCt: number; nContracts: number; value: number; valueDa: number; valueCt: number; partners: number; alone: number; joint: number; nJoint: number };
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
    select 'da'::text src, ${partnerId} pid, ${partnerName} pname, closing_value v, closing_value whole, finalization_date d, cpv_name obj, null::text proc,
      1 nw, null::bigint cid, 1 member_no
    from marts.da_transactions
    where ${own} = ${id} and closing_value > 0 and closing_value <= 2000000 and ${inPeriod(q`finalization_date`)}
    union all
    -- v: the row's share of the contract; whole: the contract's value. An institution's rows of one contract are
    -- numbered, so a list of records can hold the contract once (its first winner by id, as the page's table).
    select 'contract', ${partnerId}, ${partnerName}, closing_value, coalesce(contract_value_full, closing_value), finalization_date, cpv_name, procedure_type,
      coalesce(n_winners, 1), contract_id, ${isAuth ? q`row_number() over (partition by contract_id order by supplier_id)` : q`1`}
    from marts.contract_transactions
    where ${own} = ${id} and closing_value > 0 and ${inPeriod(q`finalization_date`)}`;
  // What a row adds to a firm's own numbers: its share where it won alone, the whole contract where it did not.
  const ownValue = isAuth ? q`v` : q`case when nw > 1 then whole else v end`;
  const [summaryRows, years, partnerRows, recordRows, outsideRows, flags] = await Promise.all([
    q`select count(*) filter (where src = 'da')::int n_da, count(*) filter (where src = 'contract' and member_no = 1)::int n_ct,
        count(distinct cid)::int contracts, coalesce(sum(${ownValue}), 0)::text value,
        coalesce(sum(v) filter (where src = 'da'), 0)::text value_da, coalesce(sum(${ownValue}) filter (where src = 'contract'), 0)::text value_ct,
        count(distinct pid)::int partners,
        coalesce(sum(v) filter (where nw = 1), 0)::text alone, coalesce(sum(whole) filter (where nw > 1 and member_no = 1), 0)::text joint,
        count(*) filter (where nw > 1 and member_no = 1)::int n_joint
      from (${population}) u`,
    want("rezumat") ? getEntityYears(id, role).then((y) => y.years) : Promise.resolve([] as EntityYear[]),
    want("parteneri") || want("rezumat") ? q`
      with agg as (select pid, max(pname) pname, count(*)::int n, sum(${ownValue}) t, coalesce(sum(whole) filter (where nw > 1), 0) tj, bool_or(nw > 1) est
        from (${population}) u group by pid)
      select agg.pid::text pid, agg.pname, agg.n, agg.t::text total, agg.tj::text joint, agg.est,
        ${isAuth ? q`(agg.t / nullif((select sum(t) from agg), 0))::float8` : q`0::float8`} share
      from agg order by agg.t desc nulls last, agg.pid asc nulls last limit ${want("parteneri") ? o.rows : 10}` : Promise.resolve([]),
    want("inregistrari") ? q`
      -- The amounts leave as text, exact; the order is by the number, never by an output column of that name.
      select u.src, u.pid::text pid, u.pname, u.whole::text amount, u.d, u.obj, u.proc, u.nw, u.cid::text cid from (${population}) u
      where u.member_no = 1
      order by ${o.order === "data" ? q`u.d desc nulls last, u.whole desc` : q`u.whole desc, u.d desc nulls last`}, u.src, u.cid nulls last, u.pid nulls last limit ${o.rows}` : Promise.resolve([]),
    // Everything no total counts, each with its reason (owner, 21 December 2026): frameworks and publications under
    // review, contracts whose value is held, and the direct acquisitions outside the totals (lib/entity-outside.ts).
    want("afara") ? q`
      with mine as (
        select x.contract_id rid, 0 pos, min(x.title) title, min(x.value_ron) v, min(x.contract_date) d,
          min(case when x.kind in ('framework', 'contract_framework', 'calloff_framework', 'framework_calloff') then x.kind else 'stale' end) kind,
          min(${isAuth ? q`x.supplier_name` : q`x.authority_name`}) pname,
          (select count(*)::int from marts.contracts_outside_totals w where w.contract_id = x.contract_id) np
        from marts.contracts_outside_totals x
        where ${isAuth ? q`x.authority_id` : q`x.supplier_id`} = ${id} and ${inPeriod(q`x.contract_date`)}
        group by x.contract_id
        union all
        select h.contract_id, 1, min(h.cpv_name), min(coalesce(h.contract_value_full, h.closing_value)), min(left(h.finalization_date, 10)), 'value_held',
          min(${isAuth ? q`h.supplier_name` : q`h.authority_name`}),
          (select count(*)::int from marts.contract_transactions_held w where w.contract_id = h.contract_id)
        from marts.contract_transactions_held h
        where ${isAuth ? q`h.authority_id` : q`h.supplier_id`} = ${id} and ${inPeriod(q`h.finalization_date`)}
        group by h.contract_id
        union all
        select t.sicap_da_id, 2, coalesce(t.title, t.cpv_name), t.value_ron, t.record_date, t.reason, ${isAuth ? q`t.supplier_name` : q`t.authority_name`}, 1
        from marts.da_outside_totals t
        where ${isAuth ? q`t.authority_id` : q`t.supplier_id`} = ${id} and ${inPeriod(q`t.record_date`)}
      )
      select m.rid, m.title, m.v::text amount, m.d, m.kind, m.pname, m.np, count(*) over ()::int total from mine m
      order by ${o.order === "data" ? q`m.d desc nulls last, m.pos, m.rid desc` : q`m.v desc nulls last, m.pos, m.rid desc`} limit ${o.rows}` : Promise.resolve([]),
    want("semnale") ? getEntityFlags(id) : Promise.resolve([]),
  ]);
  const s = summaryRows[0]!;
  // The other winners of the listed contracts with several (one indexed read): beside the row's firm on an
  // institution's list, beside the firm itself on its own.
  const jointIds = [...new Set(recordRows.filter((r) => r.cid != null && Number(r.nw ?? 1) > 1).map((r) => String(r.cid)))];
  const othersOf = new Map<string, { pid: string; name: string }[]>();
  if (jointIds.length > 0) {
    const winners = await q`select contract_id::text cid, supplier_id::text pid, supplier_name name from marts.contract_transactions
      where contract_id = any(${jointIds}::bigint[]) order by contract_id, supplier_id`;
    for (const w of winners) {
      const list = othersOf.get(String(w.cid)) ?? [];
      if (w.name) list.push({ pid: String(w.pid), name: String(w.name) });
      othersOf.set(String(w.cid), list);
    }
  }
  const others = (r: Record<string, unknown>): string[] => (othersOf.get(String(r.cid)) ?? []).filter((w) => w.pid !== (isAuth ? String(r.pid) : id)).map((w) => w.name);
  return {
    id, role,
    name: String(entity.name_display ?? `Entitate #${id}`),
    cui: entity.cui_valid && entity.cui_canonical ? String(entity.cui_canonical) : null,
    county: (entity.county as string | null) ?? null,
    summary: { nDa: Number(s.n_da), nCt: Number(s.n_ct), nContracts: Number(s.contracts), value: Number(s.value), valueDa: Number(s.value_da), valueCt: Number(s.value_ct), partners: Number(s.partners),
      alone: Number(s.alone), joint: Number(s.joint), nJoint: Number(s.n_joint) },
    years,
    partners: partnerRows.map((r) => ({ id: r.pid == null ? null : String(r.pid), name: (r.pname as string | null) ?? null, n: Number(r.n), value: Number(r.total ?? 0), share: Number(r.share ?? 0),
      joint: isAuth ? 0 : Number(r.joint ?? 0), estimated: isAuth && r.est === true })),
    records: recordRows.map((r) => ({ date: (r.d as string | null) ?? null, src: r.src as "da" | "contract", partner: (r.pname as string | null) ?? null,
      object: (r.obj as string | null) ?? null, procedure: (r.proc as string | null) ?? null, value: Number(r.amount), nWinners: Number(r.nw ?? 1), others: Number(r.nw ?? 1) > 1 ? others(r) : [] })),
    outside: { total: Number(outsideRows[0]?.total ?? 0), rows: outsideRows.map((r) => ({ date: (r.d as string | null) ?? null, title: (r.title as string | null) ?? null,
      partner: (r.pname as string | null) ?? null, nPartners: isAuth ? Number(r.np ?? 1) : 1, kind: String(r.kind), value: r.amount == null ? null : Number(r.amount) })) },
    signals: (flags.find((f) => f.role === role)?.flags ?? []).flatMap((code) => { const m = FLAG_META[code]; return m ? [{ label: m.label ?? m.title, short: m.short }] : []; }),
  };
}
