import type { BlockData } from "./compile";
import type { SeriesPoint } from "./series";
import { priceYearPending } from "../price-index";

/*
 * An answer's sums at the base year's prices (lib/price-index.ts, lib/sum-mode.ts), beside the answer as the source
 * states it. The engine runs the question once more with every sum adjusted (adjusted.ts) and the route sends that
 * answer as `real`, beside `data`, never inside it: a saved answer, a capture, a watch and an export keep the source's
 * sums. Plain TypeScript, for the route and the screen alike.
 */
export type RealTwin = BlockData;

/** The records an answer counts, where its data says it (a ranking's rows are only its first places). */
export function recordsCounted(data: BlockData): number | null {
  const sum = (rows: readonly { count: number }[]) => rows.reduce((n, row) => n + row.count, 0);
  switch (data.block) {
    case "stat": return data.stat.count;
    case "timeseries": return sum(data.series);
    case "map": return sum(data.counties) + data.unknown.count;
    case "breakdown": return sum(data.slices) + data.other.count;
    case "table": return data.totals ? data.totals.count : null;
    case "compare": return sum(data.entities);
    default: return null;
  }
}

/**
 * Whether the adjusted answer is the same question's: the same block and, where both say it, the same records. The
 * adjustment changes sums and orders, never which records are counted; a twin that disagrees is not shown.
 */
export function twinAgrees(data: BlockData, twin: BlockData): boolean {
  if (data.block !== twin.block) return false;
  const a = recordsCounted(data), b = recordsCounted(twin);
  if (a !== null && b !== null && a !== b) return false;
  if (data.block === "table" && twin.block === "table") {
    if (data.total !== twin.total || data.totals?.entities !== twin.totals?.entities || data.rows.length !== twin.rows.length) return false;
  }
  return true;
}

/** The years of a series whose sums stay unadjusted: their annual index is not published yet. */
export function pendingYears(series: readonly Pick<SeriesPoint, "year">[]): number[] {
  return [...new Set(series.map((point) => point.year).filter((year) => priceYearPending(year)))].sort((a, b) => a - b);
}

/**
 * An answer that states no sum of records: where a profile stands among its peers („Unde se situează?”) is scores
 * and counts, and the sums inside its patterns' evidence are, by rule, never adjusted. It has no adjusted reading to
 * ask for and nothing to mark.
 */
export function statesNoSums(data: BlockData): boolean {
  return data.block === "distribution";
}
