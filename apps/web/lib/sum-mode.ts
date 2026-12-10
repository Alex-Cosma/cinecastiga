/**
 * How aggregated sums are shown (owner, 9–10 December 2026): as SEAP states them, or adjusted for inflation to the
 * prices of the base year (lib/price-index.ts). Like Esențial/Complet (lib/view-mode.ts), the choice is a mark on
 * <html> (data-sume="ajustat") kept in this browser; the server always sends both figures and CSS shows one, so a
 * shared link, the cache and a crawler see one page. Without the mark the sums are the source's.
 *
 * Marking, in any component:
 *   data-sum="nominal"   shown while the adjustment is off
 *   data-sum="ajustat"   shown while it is on
 *
 * Only sums of several records switch. One record keeps its SEAP value; thresholds, signals, scores and stored texts
 * are never adjusted.
 */
export type SumMode = "nominal" | "ajustat";

export const SUM_MODE_KEY = "cc-sume";
export const SUM_MODE_EVENT = "cc:sume";
/** Asks the header's „Afișare” to open (the tab that says the sums are adjusted: components/sums/SumTab.tsx). */
export const DISPLAY_OPEN_EVENT = "cc:afisare";
/** The welcome tour ended on its choice: „Afișare” shows itself for a moment (components/tour/Tour.tsx). */
export const DISPLAY_SPOT_EVENT = "cc:afisare-arata";

/** Runs before the first paint (layout.tsx). */
export const sumModeScript = `try{if(localStorage.getItem(${JSON.stringify(SUM_MODE_KEY)})==="ajustat")document.documentElement.setAttribute("data-sume","ajustat")}catch(e){}`;
