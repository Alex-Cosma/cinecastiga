import type { DbSql } from './client.js';
type Query = DbSql | Parameters<Parameters<DbSql['begin']>[1]>[0];

/**
 * „Pachet fără detalii” (owner, 3 December 2026): a direct purchase of goods that the institution wrote in SEAP as
 * packages, so neither the products nor their prices can be read from the record. A description of the record, never a
 * signal: it does not enter any score, and the value stays in every total.
 *
 * The rule, measured on the purchases of 2026: every line of the purchase has the quantity 1 and is a package, by its
 * name („Pachet …”, „Pachete …”, „Lot …”) or by its unit („pachet”, „pac”, „lot”). „Set” and „kit” are left out: most
 * are a product sold as a set („Set chei imbus”). A purchase with one line that names its products stays out too.
 */

/** A line's name that begins with the word for a package or a lot. */
export const PACKAGE_LINE_NAME = '^[[:space:][:punct:]]*(pachet(e|ul|ele)?|lot(ul|uri|urile)?)([^[:alpha:]]|$)';
/** A line's unit that is a package or a lot („pachet”, „pac”, „pach.”, „lot”). */
export const PACKAGE_LINE_UNIT = '^[[:space:]]*(pachet(e)?|pach|pac|lot)[[:space:].]*$';

/** Boolean: the item line `alias` (core.da_items) is one package. */
export function packageLine(q: Query, alias = 'i') {
  return q`(${q(alias)}.quantity = 1 and (coalesce(${q(alias)}.catalog_item_name, '') ~* ${PACKAGE_LINE_NAME}
    or coalesce(${q(alias)}.unit_raw, '') ~* ${PACKAGE_LINE_UNIT}))`;
}

/**
 * Boolean: a purchase of goods, by the source's type, or by its CPV division where the source gives no type
 * (divisions 03 to 44 and 48 are goods; 45 is works and the rest are services).
 */
export function goodsPurchase(q: Query, acquisitionType: ReturnType<Query>, cpv: ReturnType<Query>) {
  return q`(lower(btrim(coalesce(${acquisitionType}, ''))) in ('furnizare', 'produse')
    or (nullif(btrim(coalesce(${acquisitionType}, '')), '') is null
      and (left(btrim(${cpv}), 2) between '03' and '44' or left(btrim(${cpv}), 2) = '48')))`;
}

/** The purchases whose every line is one package: `da_id` of core.da_items. A purchase without lines is not one. */
export function packagePurchases(q: Query) {
  return q`select i.da_id from core.da_items i group by i.da_id having bool_and(${packageLine(q, 'i')})`;
}

/**
 * marts.entity_packages: per institution and per firm, by year, the direct purchases of goods the totals count and the
 * packages among them (a year without packages keeps its row: the share of two years needs both). Written again whole
 * by every run, after marts.da_transactions (its `package` column).
 */
export async function buildEntityPackages(q: Query): Promise<number> {
  await q`delete from marts.entity_packages`;
  const rows = await q`
    insert into marts.entity_packages (entity_id, role, year, goods_n, goods_value, package_n, package_value)
    select eid, role, y, count(*)::int, sum(v), (count(*) filter (where pk))::int, coalesce(sum(v) filter (where pk), 0)
    from (
      select t.authority_id eid, 'authority'::text role, left(t.finalization_date, 4)::int y, t.closing_value v, t.package pk
      from marts.da_transactions t
      where t.closing_value > 0 and t.closing_value <= 2000000 and t.finalization_date is not null and t.authority_id is not null
        and ${goodsPurchase(q, q`t.acquisition_type`, q`t.cpv_code`)}
      union all
      select t.supplier_id, 'supplier', left(t.finalization_date, 4)::int, t.closing_value, t.package
      from marts.da_transactions t
      where t.closing_value > 0 and t.closing_value <= 2000000 and t.finalization_date is not null and t.supplier_id is not null
        and ${goodsPurchase(q, q`t.acquisition_type`, q`t.cpv_code`)}
    ) x
    group by eid, role, y`;
  return rows.count;
}
