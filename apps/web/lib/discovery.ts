import { createDb, type DbSql } from "@seap/db";
import { priceFactorSql } from "./price-index";

export interface DiscoveryCounty {
  county: string;
  totalRon: number;
  /** The same total at the base year's prices (lib/price-index.ts). */
  totalRonReal: number;
  records: number;
}

export interface DiscoverySummary {
  directRecords: number;
  contractRecords: number;
  totalRecords: number;
  totalRon: number;
  /** The total at the base year's prices; records without a year stay as they are. */
  totalRonReal: number;
  yearFrom: string | null;
  yearTo: string | null;
  counties: DiscoveryCounty[];
}

const globalDb = globalThis as unknown as { __seapSql?: DbSql };

/** The discovery links use Ask's positive-value transaction population.
 * These marts apply the same accepted-DA/2-million ceiling and allocate
 * consortium contracts across their suppliers. Entity profiles and
 * partner totals use that same population. Counts here are allocation rows.
 */
export async function getDiscoverySummary(database?: DbSql): Promise<DiscoverySummary> {
  const sql = database ?? (globalDb.__seapSql ??= createDb().sql);
  const factor = priceFactorSql(sql, sql`y`);
  const [national, counties, coverage, realYears, realCounties] = await Promise.all([
    sql`select src, v_plaf, n_plaf from marts.agg_national order by src`,
    sql`select county, v_plaf, n_plaf from marts.agg_map_county order by v_plaf desc`,
    sql`select min(y) year_from, max(y) year_to from marts.agg_years
        where y ~ '^[0-9]{4}$' and n_plaf > 0`,
    // The same sums at the base year's prices (owner, 9–10 December 2026): each year by its factor.
    sql`select coalesce(sum(v_plaf), 0)::text nominal, coalesce(sum(v_plaf * ${factor}), 0)::text real from marts.agg_years`,
    sql`select county, sum(v * ${factor})::text real from marts.agg_map_year group by county`,
  ]);
  const totalRon = national.reduce((total, row) => total + Number(row.v_plaf), 0);
  const realByCounty = new Map(realCounties.map((row) => [String(row.county), Number(row.real)]));
  const streams = new Map(national.map((row) => [String(row.src), row]));
  return {
    directRecords: Number(streams.get("da")?.n_plaf ?? 0),
    contractRecords: Number(streams.get("contracts")?.n_plaf ?? 0),
    totalRecords: national.reduce((total, row) => total + Number(row.n_plaf), 0),
    totalRon,
    // What the years' table does not hold (records without a year) is added as it is.
    totalRonReal: Number(realYears[0]?.real ?? 0) + Math.max(0, totalRon - Number(realYears[0]?.nominal ?? 0)),
    yearFrom: coverage[0]?.year_from ?? null,
    yearTo: coverage[0]?.year_to ?? null,
    counties: counties.map((row) => ({ county: String(row.county), totalRon: Number(row.v_plaf), totalRonReal: realByCounty.get(String(row.county)) ?? Number(row.v_plaf), records: Number(row.n_plaf) })),
  };
}
