"use client";

import { useEffect, useState } from "react";
import { SUM_MODE_EVENT, SUM_MODE_KEY, type SumMode } from "../../lib/sum-mode";

export function currentSumMode(): SumMode {
  return document.documentElement.dataset.sume === "ajustat" ? "ajustat" : "nominal";
}

/** Switches every aggregated sum on the page; the page dissolves into its other picture (page-transition.css). */
export function setSumMode(next: SumMode): void {
  const root = document.documentElement;
  if (currentSumMode() === next) return;
  const swap = () => {
    if (next === "ajustat") root.dataset.sume = "ajustat";
    else delete root.dataset.sume;
    try {
      if (next === "ajustat") localStorage.setItem(SUM_MODE_KEY, next);
      else localStorage.removeItem(SUM_MODE_KEY);
    } catch { /* the mark on <html> still holds for this page */ }
    window.dispatchEvent(new CustomEvent(SUM_MODE_EVENT, { detail: next }));
  };
  // One dissolve of the page, as for the theme (page-transition.css): every sum changes at once, none blinks.
  const start = (document as Document & { startViewTransition?: (update: () => void) => { finished: Promise<void> } }).startViewTransition;
  if (!start || window.matchMedia("(prefers-reduced-motion: reduce)").matches) { swap(); return; }
  root.dataset.vt = "theme";
  start.call(document, swap).finished.finally(() => { delete root.dataset.vt; });
}

/** The mode for a client component that draws its own figures (a chart's tip, a sorted list). Nominal until mounted. */
export function useSumMode(): SumMode {
  const [mode, setMode] = useState<SumMode>("nominal");
  useEffect(() => {
    setMode(currentSumMode());
    const onMode = (event: Event) => setMode((event as CustomEvent<SumMode>).detail);
    window.addEventListener(SUM_MODE_EVENT, onMode);
    return () => window.removeEventListener(SUM_MODE_EVENT, onMode);
  }, []);
  return mode;
}
