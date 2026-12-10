"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { authClient } from "@/lib/auth-client";
import { TOUR_CLOSED_EVENT, TOUR_SEEN_KEY } from "@/lib/tour";
import { REAL_UNIT } from "@/lib/price-index";
import { DISPLAY_OPEN_EVENT, DISPLAY_SPOT_EVENT } from "@/lib/sum-mode";
import { VIEW_MODE_EVENT, VIEW_MODE_LABEL, VIEW_MODE_SIGNED_KEY, type ViewMode } from "@/lib/view-mode";
import { currentViewMode, setViewMode, storedViewMode } from "@/components/mode/mode-engine";
import { setSumMode, useSumMode } from "@/components/sums/sum-engine";

type Theme = "light" | "dark";

const tourSeen = () => { try { return localStorage.getItem(TOUR_SEEN_KEY) !== null; } catch { return true; } };
const tourOpen = () => document.querySelector(".tr, .tr-invite") !== null;
const shownTheme = (): Theme => {
  const set = document.documentElement.dataset.theme;
  return set === "dark" || set === "light" ? set : window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
};

/**
 * „Afișare”, in the header (owner, 10 December 2026): one button that says what is on, and a small panel with the three
 * choices that used to be, or would have been, separate controls: how much of the site is shown (Esențial/Complet,
 * lib/view-mode.ts), whether sums are adjusted for inflation (lib/sum-mode.ts), and the theme. The button's words
 * follow the marks on <html>, so they are right before React wakes up.
 *
 * The first visit's question about the mode and the move to Complet at the first sign-in are the old header switch's,
 * unchanged (owner, 18 November 2026).
 */
export default function DisplayPanel({ sessionHint = false }: { sessionHint?: boolean }) {
  const [mode, setMode] = useState<ViewMode>("esential");
  const [theme, setTheme] = useState<Theme | null>(null);
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState(false);
  // After the welcome tour: the button is lit for a moment and one line says what it holds (owner, 10 December 2026).
  const [spot, setSpot] = useState(false);
  const sum = useSumMode();
  const wrap = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const { data, isPending } = authClient.useSession();
  const signedIn = isPending ? sessionHint : Boolean(data);

  useEffect(() => {
    setMode(currentViewMode());
    setTheme(shownTheme());
    const onMode = (event: Event) => { setMode((event as CustomEvent<ViewMode>).detail); setAsk(false); };
    const onTheme = () => setTheme(shownTheme());
    // The tab that says the sums are adjusted opens the panel (components/sums/SumTab.tsx).
    const onOpen = () => { setAsk(false); setOpen(true); };
    window.addEventListener(VIEW_MODE_EVENT, onMode);
    window.addEventListener("themechange", onTheme);
    const onSpot = () => setSpot(true);
    window.addEventListener(DISPLAY_SPOT_EVENT, onSpot);
    window.addEventListener(DISPLAY_OPEN_EVENT, onOpen);
    return () => { window.removeEventListener(DISPLAY_SPOT_EVENT, onSpot); window.removeEventListener(VIEW_MODE_EVENT, onMode); window.removeEventListener("themechange", onTheme); window.removeEventListener(DISPLAY_OPEN_EVENT, onOpen); };
  }, []);

  // Signed in for the first time on this device: Complet, once. Later the choice is theirs.
  useEffect(() => {
    if (isPending || !data) return;
    try {
      if (localStorage.getItem(VIEW_MODE_SIGNED_KEY)) return;
      localStorage.setItem(VIEW_MODE_SIGNED_KEY, "1");
    } catch { return; }
    setViewMode("complet", { animate: false });
  }, [data, isPending]);

  // The first visit's question, for a reader the tour did not ask: after the tour or its invitation has closed.
  useEffect(() => {
    if (signedIn) { setAsk(false); return; }
    const decide = () => setAsk(storedViewMode() === null && tourSeen() && !tourOpen() && navigator.webdriver !== true);
    const timer = window.setTimeout(decide, 900);
    const onTour = () => window.setTimeout(decide, 700);
    window.addEventListener(TOUR_CLOSED_EVENT, onTour);
    return () => { window.clearTimeout(timer); window.removeEventListener(TOUR_CLOSED_EVENT, onTour); };
  }, [signedIn]);

  // The question's box keeps inside the screen; on phones the panel is a sheet that starts under the button.
  useEffect(() => {
    if (!ask && !open) return;
    const place = () => {
      const box = wrap.current;
      if (!box) return;
      const r = box.getBoundingClientRect(), width = Math.min(318, window.innerWidth - 24);
      const right = Math.max(12, Math.min(window.innerWidth - 12, r.right + width / 2 - r.width / 2));
      box.style.setProperty("--mode-pop-right", `${Math.round(r.right - right)}px`);
      box.style.setProperty("--mode-pop-arrow", `${Math.round(right - r.right + 11)}px`);
      // A phone's condensed header hides the button: the sheet then starts under the header itself.
      const under = r.height > 0 ? r.bottom : document.querySelector(".site-header")?.getBoundingClientRect().bottom ?? 54;
      box.style.setProperty("--display-top", `${Math.round(under + 10)}px`);
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
    // The button changes width with what it says, and the header may re-flow around it.
  }, [ask, open, sum, mode]);

  // The line leaves at the first click or key anywhere, or by itself.
  useEffect(() => {
    if (!spot) return;
    const off = () => setSpot(false);
    const timer = window.setTimeout(off, 9000);
    document.addEventListener("pointerdown", off);
    document.addEventListener("keydown", off);
    return () => { window.clearTimeout(timer); document.removeEventListener("pointerdown", off); document.removeEventListener("keydown", off); };
  }, [spot]);

  const choose = useCallback((next: ViewMode) => { setViewMode(next); }, []);
  useEffect(() => {
    if (!ask && !open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (open) { setOpen(false); trigger.current?.focus(); }
      else choose(currentViewMode());
    };
    const onDown = (event: PointerEvent) => { if (open && !wrap.current?.contains(event.target as Node) && !(event.target as Element).closest?.(".sum-tab")) setOpen(false); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("pointerdown", onDown); };
  }, [ask, open, choose]);

  /**
   * The theme's swap is one dissolve of the page (UX audit M-11, owner, 16 November 2026): the page as it was stays
   * underneath and the page in the new theme fades in over it (page-transition.css). Reduced motion, or a browser
   * without view transitions: at once. The system's theme holds until the first choice here.
   */
  const applyTheme = (next: Theme) => {
    const root = document.documentElement;
    if (shownTheme() === next) return;
    const swap = () => {
      root.setAttribute("data-theme", next);
      try { localStorage.setItem("theme", next); } catch { /* the mark still holds for this page */ }
      window.dispatchEvent(new Event("themechange"));
    };
    const start = (document as Document & { startViewTransition?: (update: () => void) => { finished: Promise<void> } }).startViewTransition;
    if (!start || window.matchMedia("(prefers-reduced-motion: reduce)").matches) { swap(); return; }
    root.dataset.vt = "theme";
    start.call(document, swap).finished.finally(() => { delete root.dataset.vt; });
  };

  const adjusted = sum === "ajustat";
  return <span className="display-wrap" ref={wrap}>
    <button ref={trigger} type="button" className={`display-trigger${spot ? " is-spot" : ""}`} aria-expanded={open} aria-controls={open ? panelId : undefined}
      aria-label={`Afișare: ${VIEW_MODE_LABEL[mode]}${adjusted ? ", sume ajustate la inflație" : ""}. Alege cât vezi, ajustarea la inflație și tema.`}
      onClick={() => { setAsk(false); setOpen((was) => !was); }}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></svg>
      <span className="display-mode" aria-hidden="true"><span data-word="esential">{VIEW_MODE_LABEL.esential}</span><span data-word="complet">{VIEW_MODE_LABEL.complet}</span></span>
      <span className="display-sum" data-sum="ajustat" aria-hidden="true"><span className="display-dot">· ajustat la </span>inflație</span>
      <svg className="display-chev" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg>
    </button>
    {open && <div className="display-panel" id={panelId} role="dialog" aria-label="Afișare">
      <div className="display-group">
        <b>Cât vezi</b>
        <div className="display-seg">
          <button type="button" aria-pressed={mode === "esential"} onClick={() => choose("esential")}>{VIEW_MODE_LABEL.esential}</button>
          <button type="button" aria-pressed={mode === "complet"} onClick={() => choose("complet")}>{VIEW_MODE_LABEL.complet}</button>
        </div>
        <small>{mode === "complet" ? "Tot site-ul: filtre, comparații, scoruri." : "Doar răspunsurile: cine, cât și de la cine."}</small>
      </div>
      <div className="display-group">
        <b>Ajustare la inflație</b>
        <div className="display-seg">
          <button type="button" aria-pressed={!adjusted} onClick={() => setSumMode("nominal")}>Fără</button>
          <button type="button" aria-pressed={adjusted} onClick={() => setSumMode("ajustat")}>În {REAL_UNIT}</button>
        </div>
        <small>{adjusted ? `Totaluri la prețurile din ${REAL_UNIT.slice(4)}.` : "Sumele din SEAP."}</small>
      </div>
      <div className="display-group">
        <b>Temă</b>
        <div className="display-seg">
          <button type="button" aria-pressed={theme === "light"} onClick={() => applyTheme("light")}>Luminoasă</button>
          <button type="button" aria-pressed={theme === "dark"} onClick={() => applyTheme("dark")}>Întunecată</button>
        </div>
      </div>
    </div>}
    {spot && !open && <div className="display-spot" role="status">De aici schimbi: cât vezi, inflația, tema.</div>}
    {ask && !open && !spot && <div className="mode-pop" role="dialog" aria-label="Alege cât vezi">
      <b>Vezi doar esențialul</b>
      <p>Cine, cât și de la cine. Modul Complet adaugă filtre, comparații și scoruri.</p>
      <div><button type="button" className="go" onClick={() => choose("esential")}>Rămân aici</button><button type="button" onClick={() => choose("complet")}>Trec în Complet</button></div>
    </div>}
  </span>;
}
