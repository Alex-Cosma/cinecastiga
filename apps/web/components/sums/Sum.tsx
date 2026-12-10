import type { ReactNode } from "react";

/**
 * A sum of several records in both readings (lib/sum-mode.ts): as the source states it and adjusted for inflation. Both
 * are in the page; the mark on <html> shows one. When the two are the same text, it is written once.
 */
export default function Sum({ nominal, real }: { nominal: ReactNode; real: ReactNode }) {
  if (typeof nominal === "string" && nominal === real) return <>{nominal}</>;
  return <><span data-sum="nominal">{nominal}</span><span data-sum="ajustat">{real}</span></>;
}
