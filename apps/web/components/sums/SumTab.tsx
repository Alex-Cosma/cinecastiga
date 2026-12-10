"use client";

import { DISPLAY_OPEN_EVENT } from "../../lib/sum-mode";

/**
 * The one sign, outside the header, that the sums on screen are adjusted for inflation (owner, 10 December 2026): a tab
 * on the screen's right edge under „Feedback”, and on phones a pill at the bottom, where the condensed header no longer
 * shows „Afișare”. It takes no room in the page, so nothing moves when the adjustment is turned on or off; no block
 * carries a unit of its own. It exists only while the mark is on <html> (lib/sum-mode.ts) and opens „Afișare”.
 */
export default function SumTab() {
  return <button type="button" className="sum-tab" data-sum="ajustat" aria-label="Sumele sunt ajustate la inflație. Deschide „Afișare”."
    onClick={() => window.dispatchEvent(new Event(DISPLAY_OPEN_EVENT))}>
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></svg>
    <span>Ajustat la inflație</span>
  </button>;
}
