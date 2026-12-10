import type { Observation } from "./coverage";
import { priceBaseCurrent } from "./price-index";

/*
 * The inventory's sums adjusted for inflation (owner, 10 December 2026; lib/sum-mode.ts). The inventory has no years of
 * its own, so processing stores each sum a second time at the base year's prices (`<key>_real`) with the base year it
 * used (`price_base_year`). A stored sum is trusted only for the base year the code has now: an inventory calculated
 * before the twins existed, or for another base year, keeps its sums as SEAP states them and says „neajustat”.
 * `value_cap` is a threshold: never adjusted.
 */

/** The inventory's sums that have a twin at the base year's prices. */
export const COVERAGE_SUMS = [
  "supplier_is_authority_value", "above_value_cap_value", "value_held_under_cap_value", "above_value_cap_counted_value",
  "winner_is_authority_value", "title_classified_value", "title_classified_included_value",
] as const;
export type CoverageSum = (typeof COVERAGE_SUMS)[number];

/** A sum at the base year's prices, as a decimal string; null when the inventory has no twin it can trust. */
export function coverageRealSum(o: Observation, key: CoverageSum): string | null {
  if (!priceBaseCurrent(o.price_base_year)) return null;
  const real = o[`${key}_real`];
  return typeof real === "string" && /^\d+(?:\.\d+)?$/.test(real) ? real : null;
}

/**
 * How a source's card reads its sums while the adjustment is on: "none" without sums, "ajustat" when every sum it holds
 * has a trusted twin, else "neajustat": then all of them stay as SEAP states them, never some adjusted beside others.
 */
export function coverageSumsReading(o: Observation): "none" | "ajustat" | "neajustat" {
  const held = COVERAGE_SUMS.filter((key) => o[key] !== undefined);
  if (!held.length) return "none";
  return held.every((key) => coverageRealSum(o, key) !== null) ? "ajustat" : "neajustat";
}
