import { createDb, type DbSql } from "@seap/db";

/*
 * „Pachete fără detalii” on an institution's or a firm's page (owner, 3 December 2026): of the goods it bought or sold
 * by direct purchase in the current year and the one before, how much was written in SEAP as packages. Read from
 * marts.entity_packages, which every processing run writes again (packages/db/src/opaque-packages.ts).
 */

/** From this share of the goods' value the page says it; under it, or with fewer purchases, it says nothing. */
export const PACKAGE_NOTE = { minShare: 0.1, minPurchases: 3 } as const;

export interface EntityPackages {
  /** The years counted: the current one and the one before. */
  from: number; to: number;
  goodsValue: number; packageN: number; packageValue: number;
}

const globalSql = globalThis as unknown as { entityPackagesSql?: DbSql };

export async function getEntityPackages(id: string, role: "authority" | "supplier", database?: DbSql, now: Date = new Date()): Promise<EntityPackages | null> {
  if (!/^\d{1,16}$/.test(id)) return null;
  const q = database ?? (globalSql.entityPackagesSql ??= createDb().sql);
  const to = now.getFullYear(), from = to - 1;
  const [r] = await q<{ goods_value: string | null; package_n: number | null; package_value: string | null }[]>`
    select sum(goods_value)::text goods_value, sum(package_n)::int package_n, sum(package_value)::text package_value
    from marts.entity_packages where entity_id = ${id} and role = ${role} and year between ${from} and ${to}`;
  const goodsValue = Number(r?.goods_value ?? 0), packageN = Number(r?.package_n ?? 0), packageValue = Number(r?.package_value ?? 0);
  if (!(goodsValue > 0) || packageN < PACKAGE_NOTE.minPurchases || packageValue / goodsValue < PACKAGE_NOTE.minShare) return null;
  return { from, to, goodsValue, packageN, packageValue };
}
