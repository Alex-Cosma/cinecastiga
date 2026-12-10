import { createDb, type DbSql } from "@seap/db";
import { priceFactorSql } from "./price-index";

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
  /** The two sums at the base year's prices (lib/price-index.ts), each year by its factor; whether the line shows is decided on the source's sums. */
  goodsValueReal: number; packageValueReal: number;
}

const globalSql = globalThis as unknown as { entityPackagesSql?: DbSql };

export async function getEntityPackages(id: string, role: "authority" | "supplier", database?: DbSql, now: Date = new Date()): Promise<EntityPackages | null> {
  if (!/^\d{1,16}$/.test(id)) return null;
  const q = database ?? (globalSql.entityPackagesSql ??= createDb().sql);
  const to = now.getFullYear(), from = to - 1;
  const factor = priceFactorSql(q, q`year::text`);
  const [r] = await q<{ goods_value: string | null; package_n: number | null; package_value: string | null; goods_real: string | null; package_real: string | null }[]>`
    select sum(goods_value)::text goods_value, sum(package_n)::int package_n, sum(package_value)::text package_value,
      sum(goods_value * ${factor})::text goods_real, sum(package_value * ${factor})::text package_real
    from marts.entity_packages where entity_id = ${id} and role = ${role} and year between ${from} and ${to}`;
  const goodsValue = Number(r?.goods_value ?? 0), packageN = Number(r?.package_n ?? 0), packageValue = Number(r?.package_value ?? 0);
  if (!(goodsValue > 0) || packageN < PACKAGE_NOTE.minPurchases || packageValue / goodsValue < PACKAGE_NOTE.minShare) return null;
  return { from, to, goodsValue, packageN, packageValue, goodsValueReal: Number(r?.goods_real ?? goodsValue), packageValueReal: Number(r?.package_real ?? packageValue) };
}
