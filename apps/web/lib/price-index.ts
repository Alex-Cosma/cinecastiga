/**
 * Sums at the prices of one year (owner, 9–10 December 2026). One index for every domain: the consumer price index of
 * the National Institute of Statistics (INS), annual average, compounded year by year up to the base year.
 *
 * The index, its factors and the rules live in `@seap/domain` (packages/domain/src/price-index.ts), the one place the
 * site and processing both read: processing stores the same reading beside the sums of the marts that keep no year
 * (`*_real`, with `price_base_year`). This module keeps the names the site imports.
 *
 * This is our computation over the source, never a source value: a record keeps the amount SEAP states.
 */
export {
  CPI_ANNUAL, PRICE_BASE_YEAR, PRICE_FIRST_YEAR, REAL_UNIT, PRICE_FACTORS, PRICE_FACTOR_SQL_SCALE, PRICE_REAL_SCALE,
  priceFactor, priceYearPending, atBasePrices, priceFactorSql, priceBaseCurrent,
} from "@seap/domain";
