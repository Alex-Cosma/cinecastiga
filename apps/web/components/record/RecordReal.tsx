import type { ReactNode } from "react";
import Term from "../Term";
import "../still/still.css";
import { recordRealWords } from "./record-real";

export { recordRealWords };

/**
 * One record keeps its SEAP value (owner, 9–10 December 2026; lib/sum-mode.ts). With the inflation adjustment on, the
 * figure is the trigger of its own explanation, on hover, focus or a tap: „Ajustat la inflație: ≈ 37 mil. lei 2025”,
 * and under it the exact sum where the value has bani. One way everywhere a record's value is shown (owner, 10 December
 * 2026); never a line of its own, which would grow the block it sits in (the page must not move).
 * `seap` is the value as the page shows it without the adjustment (its element, its own tip); `shown` the same figure
 * as text; `exact` the amount to the ban when it has bani. Without a year that changes the amount, only `seap`.
 */
export default function RecordReal({ value, date, seap, shown, exact = null }: {
  value: string | number | null | undefined; date: string | null | undefined; seap: ReactNode; shown: string; exact?: string | null;
}) {
  const words = recordRealWords(value, date);
  if (!words) return <>{seap}</>;
  return <span className="sum-still">
    <span data-sum="nominal">{seap}</span>
    <span data-sum="ajustat"><Term tip hold="line" className="lei-exact" title="Ajustat la inflație" text={exact ? `${words}\nSuma exactă: ${exact}` : words}>{shown}</Term></span>
  </span>;
}
