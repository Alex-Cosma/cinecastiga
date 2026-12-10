import type { DbSql } from "@seap/db";
import { PRICE_BASE_YEAR, PRICE_REAL_SCALE, priceFactorSql } from "@seap/domain";

/**
 * Sums at the base year's prices stored by processing (owner, 10 December 2026: „Ajustare la inflație”, „lei 2025”).
 * Three marts keep sums of several years without the year (entity_flags, supplier_dependency, data_coverage), so the
 * site cannot adjust them when it reads. Their builders, which have each record's year at hand, store the adjusted
 * reading beside the sum: a `*_real` twin, and the base year it was computed for in `price_base_year`.
 *
 * The rule is the site's (packages/domain/src/price-index.ts): each record's value times the factor of its own year,
 * the same numeric factor the site's queries use; the year in progress, a year after the base and a record without a
 * date keep factor 1. A twin is Σ(value × factor) rounded once, to the ban (PRICE_REAL_SCALE). numeric arithmetic is
 * exact, so the same sum grouped by year first gives the same twin: the publication check recomputes it that way.
 *
 * A twin is our computation, never a source value. It never replaces the sum beside it, and nothing compared with a
 * legal threshold, no signal and no score reads it.
 */
type Query = DbSql | Parameters<Parameters<DbSql["begin"]>[1]>[0];
type Fragment = ReturnType<DbSql>;

/** `value` at the base year's prices, unrounded: `yearText` is the record's four-digit year as text, or null. */
export function realValueSql(q: Query, value: Fragment, yearText: Fragment): Fragment {
  return q`(${value} * ${priceFactorSql(q, yearText)})`;
}

/** Rounds a sum of realValueSql values once, to the ban. */
export function realRoundSql(q: Query, sum: Fragment): Fragment {
  return q`round(${sum}, ${PRICE_REAL_SCALE}::int)`;
}

/** The base year a build stamps beside its twins. */
export function priceBaseYearSql(q: Query): Fragment {
  return q`${PRICE_BASE_YEAR}::int`;
}

/** The year of a timestamp as the site's marts write it: four digits, in the session's (Romanian) calendar. */
export function yearTextSql(q: Query, timestamp: Fragment): Fragment {
  return q`to_char(${timestamp}, 'YYYY')`;
}

/** What each `*_real` column says in the database, for anyone reading the tables directly. */
export const REAL_TWIN_COMMENT =
  "Our computation, not a source value: the sum beside it at the prices of price_base_year (INS annual consumer price index, compounded; each record by its own year, the year in progress and undated records unadjusted), rounded to 2 decimals.";
export const PRICE_BASE_YEAR_COMMENT =
  "The base year the *_real sums of this row were computed for. The site trusts them only while it equals the base year of its code.";
