import { formatRon } from "../../lib/format";
import { atBasePrices, priceFactor, PRICE_BASE_YEAR } from "../../lib/price-index";

/** The words of a record's amount at the base year's prices („≈ 37 mil. lei 2025”), or null when its year changes nothing. */
export function recordRealWords(value: string | number | null | undefined, date: string | null | undefined): string | null {
  const n = typeof value === "string" ? Number(value) : value;
  if (n == null || !Number.isFinite(n) || !(n > 0) || priceFactor(date) === 1) return null;
  return `≈ ${formatRon(atBasePrices(n, date))} ${PRICE_BASE_YEAR}`;
}
