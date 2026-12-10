import { priceFactorSql } from "./price-index";

/**
 * One record's value at the base year's prices inside a query (lib/price-index.ts), for the lists that rank and add up
 * records by a value column: rounded to bani where its year has a factor; exactly the source's value for the base year,
 * the year in progress and a record without a date, so those sums stay to the ban what they are unadjusted.
 * `yearText` is a four-digit year as text.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function adjustedValueSql(sql: any, value: any, yearText: any) {
  const factor = priceFactorSql(sql, yearText);
  return sql`(case when ${factor} = 1 then ${value} else round(${value} * ${factor}, 2) end)`;
}
