import type { ReactNode } from "react";
import "./still.css";

/**
 * A sum of several records in both readings (lib/sum-mode.ts), in a box as wide as the wider of the two: turning the
 * inflation adjustment on or off changes the figure and nothing around it (owner, 10 December 2026: the page must not
 * move). Figures say „lei” in both readings. When the two are the same text, it is written once.
 */
export function StillSum({ nominal, real }: { nominal: ReactNode; real: ReactNode }) {
  if (typeof nominal === "string" && nominal === real) return <>{nominal}</>;
  return <span className="sum-still"><span data-sum="nominal">{nominal}</span><span data-sum="ajustat">{real}</span></span>;
}

/**
 * Two readings of one block whose content differs (a list ranked again by the adjusted value, a sentence with other
 * words): both are laid out in the same place, so the block is as tall as the taller of the two whichever is shown.
 */
export function StillStack({ nominal, real, className }: { nominal: ReactNode; real: ReactNode; className?: string }) {
  return <div className={className ? `sum-stack ${className}` : "sum-stack"}><div data-sum="nominal">{nominal}</div><div data-sum="ajustat">{real}</div></div>;
}
