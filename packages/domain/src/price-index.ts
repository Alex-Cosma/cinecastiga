/**
 * Sums at the prices of one year (owner, 9–10 December 2026). One index for every domain: the consumer price index of
 * the National Institute of Statistics (INS), annual average, previous year = 100 („IPC – serie de date anuală”,
 * insse.ro; read from the source on 10 December 2026). A sum of year X is multiplied by the index of every year after
 * X up to the base year, the last year INS has published. The year in progress has no annual index yet and stays as it
 * is; so does a record without a date.
 *
 * This is our computation over the source, never a source value: a record keeps the amount SEAP states.
 *
 * One place for the site and for processing: the web reads sums at query time with `priceFactorSql`, and processing
 * stores the same reading beside the sums of the marts that keep no year (`*_real` columns, each with the base year
 * it was computed for in `price_base_year`). Adding a year's index here moves the base year for both.
 */
export const CPI_ANNUAL: Readonly<Record<number, number>> = {
  2017: 101.34, 2018: 104.63, 2019: 103.83, 2020: 102.63, 2021: 105.05, 2022: 113.8, 2023: 110.4, 2024: 105.59, 2025: 107.32,
};

const CPI_YEARS = Object.keys(CPI_ANNUAL).map(Number).sort((a, b) => a - b);
/** The base year: the last one with a published annual index. */
export const PRICE_BASE_YEAR = CPI_YEARS[CPI_YEARS.length - 1]!;
/** The first year a sum can be brought forward from (its following year has an index). */
export const PRICE_FIRST_YEAR = CPI_YEARS[0]! - 1;
/** The unit of an adjusted sum, e.g. „lei 2025”. */
export const REAL_UNIT = `lei ${PRICE_BASE_YEAR}`;

/** [year, factor to the base year] for every year before the base, oldest first. */
export const PRICE_FACTORS: readonly (readonly [number, number])[] = (() => {
  const out: [number, number][] = [];
  let factor = 1;
  for (let year = PRICE_BASE_YEAR - 1; year >= PRICE_FIRST_YEAR; year--) {
    factor *= CPI_ANNUAL[year + 1]! / 100;
    out.unshift([year, factor]);
  }
  return out;
})();
const FACTOR_OF = new Map(PRICE_FACTORS);

/** Decimals of a factor inside a query: the factor a stored or queried sum is multiplied by is exactly this numeric. */
export const PRICE_FACTOR_SQL_SCALE = 6;
/** Decimals of a sum stored at the base year's prices (processing): Σ(value × factor) rounded once, to the ban. */
export const PRICE_REAL_SCALE = 2;

/**
 * What a sum of `year` is multiplied by to read at the base year's prices. 1 for the base year, for the year in
 * progress, for a missing year and for a year older than the index reaches.
 */
export function priceFactor(year: number | string | null | undefined): number {
  const y = typeof year === "string" ? Number(year.slice(0, 4)) : year;
  return y != null && Number.isInteger(y) ? FACTOR_OF.get(y) ?? 1 : 1;
}

/** Whether a year's sums stay unadjusted because its annual index is not published yet. */
export function priceYearPending(year: number | string | null | undefined): boolean {
  const y = typeof year === "string" ? Number(year.slice(0, 4)) : year;
  return y != null && Number.isInteger(y) && y > PRICE_BASE_YEAR;
}

/** `value` of `year` at the base year's prices. */
export function atBasePrices(value: number | string | null | undefined, year: number | string | null | undefined): number {
  const n = typeof value === "string" ? Number(value) : value;
  return n == null || !Number.isFinite(n) ? 0 : n * priceFactor(year);
}

/** The same factor inside a query: `yearText` is a four-digit year as text (the marts' `y`). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function priceFactorSql(sql: any, yearText: any) {
  const whens = PRICE_FACTORS.map(([year, factor]) => sql`when ${String(year)} then ${factor.toFixed(PRICE_FACTOR_SQL_SCALE)}::numeric`);
  return sql`(case ${yearText} ${whens.reduce((all, one) => sql`${all} ${one}`)} else 1 end)`;
}

/**
 * A sum stored at the base year's prices is trusted only when it was computed for the base year the code has now
 * (`price_base_year` beside the stored sums). The base year moves when a year's index is added above, and a mart keeps
 * its stored sums until its next build: in between they are another year's prices and the surface says „neajustat”.
 */
export function priceBaseCurrent(storedBaseYear: number | string | null | undefined): boolean {
  if (storedBaseYear == null || storedBaseYear === "") return false;
  return Number(storedBaseYear) === PRICE_BASE_YEAR;
}
