"use client";

import { useCallback, useLayoutEffect, useRef } from "react";
import { useAdjustedReading } from "./reading";

/**
 * A block whose rows differ between the two readings of the sums (a ranking ranked again by the adjusted value, a
 * network packed again) keeps the height of the taller reading it has drawn: turning the adjustment off or on again
 * moves nothing under it, and a shorter adjusted reading never pulls the page up (owner, 10 December 2026: the page
 * must not move). The adjusted reading is asked only when the adjustment is turned on, so a taller one still grows the
 * block the first time. Anything else that changes the block (rows opened, facts arriving, another width or mode)
 * releases the height: it holds only between two readings drawn alike.
 */
export function useHeldHeight<T extends HTMLElement>(): (el: T | null) => void {
  const adjusted = useAdjustedReading();
  const reading = useRef(adjusted), turned = useRef(true);
  const state = useRef<{ observer: ResizeObserver | null; sig: string; heights: { nominal?: number; adjusted?: number } }>({ observer: null, sig: "", heights: {} });
  useLayoutEffect(() => {
    reading.current = adjusted;
    turned.current = true;
    // Two frames: the reading's own layout, then whatever its rows bring in beside them.
    let second = 0;
    const first = requestAnimationFrame(() => { second = requestAnimationFrame(() => { turned.current = false; }); });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [adjusted]);
  return useCallback((el: T | null) => {
    const st = state.current;
    st.observer?.disconnect();
    st.observer = null;
    if (!el || typeof ResizeObserver === "undefined") return;
    st.observer = new ResizeObserver(() => {
      const kept = el.style.minHeight;
      el.style.minHeight = "";
      const h = el.getBoundingClientRect().height;
      el.style.minHeight = kept;
      const sig = `${window.innerWidth}|${document.documentElement.dataset.mode ?? ""}`;
      if (st.sig !== sig) { st.sig = sig; st.heights = {}; el.style.minHeight = ""; }
      const key = reading.current ? "adjusted" : "nominal", other = reading.current ? "nominal" : "adjusted";
      if (turned.current) {
        st.heights[key] = h;
        const held = Math.max(h, st.heights[other] ?? 0);
        // Any difference: a fraction of a pixel (a name with a taller glyph) already rounds the page a pixel shorter.
        el.style.minHeight = held > h ? `${held}px` : "";
        return;
      }
      const before = st.heights[key];
      if (before !== undefined && Math.abs(before - h) <= 0.5) return;
      // The reading on screen changed by itself: the other one's height no longer compares with it.
      st.heights = { [key]: h };
      el.style.minHeight = "";
    });
    st.observer.observe(el);
  }, []);
}
