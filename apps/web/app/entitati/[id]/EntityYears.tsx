"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { ENTITY_YEAR_EVENT, tipLeft, yearWords, type YearsModel } from "./entity-top";
import InfoMark from "../../../components/InfoMark";
import Sum from "../../../components/sums/Sum";
import { useSumMode } from "../../../components/sums/sum-engine";
import { priceYearPending } from "../../../lib/price-index";

/**
 * When the turnover line's left-to-right reveal reaches `x` (0–1 of the plot's width), as a share of the reveal's
 * duration. The reveal follows the site's --ease, cubic-bezier(.2,.7,.2,1), so a dot fades in as the line passes it.
 */
function lineReach(x: number): number {
  const bx = (s: number) => 0.6 * s * (1 - s) ** 2 + 0.6 * s * s * (1 - s) + s ** 3;
  const by = (s: number) => 2.1 * s * (1 - s) ** 2 + 3 * s * s * (1 - s) + s ** 3;
  let lo = 0, hi = 1;
  for (let k = 0; k < 24; k++) { const m = (lo + hi) / 2; if (by(m) < x) lo = m; else hi = m; }
  return bx((lo + hi) / 2);
}

/**
 * The entity's value per year (owner, 2 November 2026): bars per channel, a firm's turnover as a dashed line, the axis
 * at 0, half and the top. The ledger beside it is its legend. Bars are HTML in percent of the plot, so the words keep
 * their size at every width; the turnover line is an SVG stretched over the same plot.
 *
 * A year leads to its records (critique of the same day: the chart was a dead end): a click or Enter filters the
 * records table to that year and scrolls to it; a tap first shows the year's tip, whose link does the same. The tip opens
 * under the plot, centred on its year, never over a bar. The years are one tab stop; the arrows, Home and End move between them.
 *
 * In motion (owner, 6 November 2026), when the chart first comes into view: each year's column grows from 0 as one
 * piece, in chronological order; then the turnover line is drawn left to right and its dots appear as it passes them.
 * The axis, the grid and the years are there from the start.
 *
 * `real` is the same chart at the base year's prices (lib/sum-mode.ts; owner, 10 December 2026). Both readings are in
 * the page: the bars carry both heights and the mark on <html> picks one, so the switch is a glide of the same bars on
 * the adjusted axis. The year in progress has no annual index yet and stays as it is, which a short line says.
 *
 * A firm that won contracts with other winners (owner, 15 December 2026; YearBar.own): each bar is what it won alone
 * with, above it, the whole value of the contracts won with others, a lighter tint of the same colour inside an
 * outline, so it reads as part of the same sum and not as another category. The ledger's two rows are its legend.
 */
export default function EntityYears({ model, real = null, title }: { model: YearsModel; real?: YearsModel | null; title: string }) {
  const n = model.bars.length;
  // What the tips and the years' names say: the reading on screen.
  const adjusted = useSumMode() === "ajustat" && real !== null;
  const shown = adjusted ? real! : model;
  // The years with something to show; the silent ones after them are drawn empty, named, and lead nowhere (UX audit Z5-15).
  const live = model.bars.filter((b) => !b.silent).length;
  const silent = n - live;
  const [active, setActive] = useState<number | null>(null);
  const [focusable, setFocusable] = useState(live - 1);
  const [left, setLeft] = useState(0);
  const area = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const cols = useRef<(HTMLButtonElement | null)[]>([]);
  const pointer = useRef<string>("");
  // Whether this year's tip was open when the tap began: a tap's own hover and focus open it before its click.
  const opened = useRef(false);
  const titleId = useId();
  const center = (i: number) => ((i + 0.5) / n) * 100;

  // The tip under its year, inside the plot's width.
  useLayoutEffect(() => {
    if (active === null || !area.current || !tip.current) return;
    setLeft(tipLeft(active, n, area.current.clientWidth, tip.current.offsetWidth));
  }, [active, n]);
  // A tap elsewhere or Escape closes it.
  useEffect(() => {
    if (active === null) return;
    const close = (e: Event) => { if (!area.current?.contains(e.target as Node)) setActive(null); };
    const escape = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") setActive(null); };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", escape); };
  }, [active]);

  /** The records table filtered to the year, then shown. */
  const records = (i: number) => {
    window.dispatchEvent(new CustomEvent(ENTITY_YEAR_EVENT, { detail: String(model.bars[i]!.year) }));
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById("achizitii")?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    setActive(null);
  };
  const move = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const to = e.key === "ArrowRight" ? Math.min(live - 1, i + 1) : e.key === "ArrowLeft" ? Math.max(0, i - 1)
      : e.key === "Home" ? 0 : e.key === "End" ? live - 1 : null;
    if (to === null) return;
    e.preventDefault();
    setFocusable(to);
    cols.current[to]?.focus();
  };

  const wordsOf = (i: number) => {
    const w = yearWords(shown.bars[i]!);
    return adjusted && priceYearPending(shown.bars[i]!.year) ? { ...w, head: `${w.head} · neajustat` } : w;
  };
  const words = active === null ? null : wordsOf(active);
  // A firm's turnover line and its dots, once per reading.
  const turnoverLayer = (m: YearsModel, mark: "nominal" | "ajustat" | undefined) => {
    const line = m.bars.flatMap((b, i) => (b.turnoverPct === null ? [] : [`${center(i)},${100 - b.turnoverPct}`])).join(" ");
    return <span key={mark ?? "one"} data-sum={mark} style={{ display: "contents" }}>
      {/* Revealed with a clip (the line is dashed and keeps its stroke width, so a dash-offset draw would not work). */}
      <svg className="ent-years-turnover cm-draw" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <polyline points={line} vectorEffect="non-scaling-stroke" />
      </svg>
      {m.bars.map((b, i) => b.turnoverPct === null ? null
        : <i key={b.year} className="ent-years-dot cm-fade" aria-hidden="true" style={{ left: `${center(i)}%`, bottom: `${b.turnoverPct}%`,
            "--cm-d": `calc(var(--years-draw) + var(--chart-in) * ${lineReach(center(i) / 100).toFixed(3)})` } as CSSProperties} />)}
    </span>;
  };
  return (
    // Complet's (owner, 18 November 2026): a distribution in time; its year filters the table, whose band shows it.
    <figure className="ent-years" aria-labelledby={titleId} data-chart data-many={n >= 8 ? "" : undefined} data-only="complet">
      <figcaption id={titleId} className="ent-years-title">{title}</figcaption>
      {/* Leaving the whole plot (bars, years, the tip under them) closes the tip, so the mouse can reach its link. */}
      <div className="ent-years-plot" onMouseLeave={() => setActive(null)}>
        <div className="ent-years-y" aria-hidden="true">
          {model.ticks.map((t, k) => <span key={t.pct} style={{ bottom: `${t.pct}%` }}>{real ? <Sum nominal={t.label} real={real.ticks[k]?.label ?? t.label} /> : t.label}</span>)}
        </div>
        <div className="ent-years-area" ref={area}>
          {model.ticks.map((t) => <i key={t.pct} className="ent-years-grid" style={{ bottom: `${t.pct}%` }} aria-hidden="true" />)}
          <div className="ent-years-cols">
            {model.bars.map((b, i) => {
              if (b.silent) return <span key={b.year} className="ent-years-col is-silent" aria-hidden="true" />;
              const w = wordsOf(i), rb = real?.bars[i];
              return (
                <button
                  key={b.year}
                  ref={(el) => { cols.current[i] = el; }}
                  type="button"
                  tabIndex={i === focusable ? 0 : -1}
                  className={`ent-years-col${b.partial ? " is-partial" : ""}${active === i ? " is-active" : ""}`}
                  aria-label={`${[w.head, ...w.lines.map((l) => l.text)].join("; ")}. Vezi înregistrările anului.`}
                  onPointerDown={(e) => { pointer.current = e.pointerType; opened.current = active === i; }}
                  onMouseEnter={() => setActive(i)}
                  onFocus={() => { setFocusable(i); setActive(i); }}
                  onBlur={(e) => { if (!area.current?.contains(e.relatedTarget as Node | null)) setActive(null); }}
                  onKeyDown={(e) => move(e, i)}
                  onClick={() => {
                    // A tap shows the tip first (its link opens the records); a click or Enter opens them.
                    if (pointer.current === "touch" && !opened.current) setActive(i);
                    else records(i);
                    pointer.current = "";
                  }}
                >
                  <span className={`ent-years-bar cm-y${rb ? " is-dual" : ""}`} style={{ "--i": i } as CSSProperties} aria-hidden="true">
                    {/* The upper part first: the whole value of the contracts won with others over what the firm won
                        alone, or the contracts over the direct acquisitions. */}
                    {(b.own
                      ? [["ent-years-joint", b.own.jointPct, rb?.own?.jointPct], ["ent-years-alone", b.own.alonePct, rb?.own?.alonePct]] as const
                      : [["ent-years-ct", b.ctPct, rb?.ctPct], ["ent-years-da", b.daPct, rb?.daPct]] as const
                    ).map(([part, nominal, adjustedPct]) => rb
                      ? <i key={part} className={part} style={{ "--hn": `${nominal}%`, "--hr": `${adjustedPct ?? nominal}%` } as CSSProperties} />
                      : <i key={part} className={part} style={{ height: `${nominal}%` }} />)}
                  </span>
                </button>
              );
            })}
          </div>
          {real && (model.turnover || real.turnover)
            ? <>{model.turnover && turnoverLayer(model, "nominal")}{real.turnover && turnoverLayer(real, "ajustat")}</>
            : model.turnover && turnoverLayer(model, undefined)}
          {silent > 0 && (
            <div className="ent-years-silence" style={{ left: `${(live / n) * 100}%`, width: `${(silent / n) * 100}%` }}>
              {/* One year is too narrow for the words: its dashed baseline says it, the words are for screen readers. */}
              <span className={silent === 1 ? "sr-only" : undefined}>nicio înregistrare<span className="sr-only"> în {silent === 1 ? model.bars[live]!.year : `${model.bars[live]!.year}–${model.bars[n - 1]!.year}`}</span></span>
            </div>
          )}
          {words && active !== null && (
            <div ref={tip} className="ent-years-tip tipcard" style={{ left }} aria-hidden="true">
              <b className="tipcard-t">{words.head}</b>
              {words.lines.map((l) => <span key={l.key}><i className={`ent-sw ent-sw-${l.key}`} />{l.text}</span>)}
              <button type="button" tabIndex={-1} className="ent-years-tip-go" onPointerDown={(e) => e.preventDefault()} onClick={() => records(active)}>
                Vezi înregistrările din {model.bars[active]!.year} →
              </button>
            </div>
          )}
        </div>
        <div className="ent-years-x" aria-hidden="true">
          {model.bars.map((b) => (
            <span key={b.year} className={b.partial ? "is-partial" : undefined}>
              <span className="ent-years-long">{b.year}</span><span className="ent-years-short">’{String(b.year).slice(2)}</span>
            </span>
          ))}
        </div>
      </div>
      {/* Three words and an "i" (owner, 17 November 2026; before: the whole sentence under the chart). */}
      {model.turnoverApart && <p className="ent-years-apart" data-sum={real ? "nominal" : undefined}>cifra de afaceri: altă scară <InfoMark title="Altă scară" text={model.turnoverApart} /></p>}
      {real?.turnoverApart && <p className="ent-years-apart" data-sum="ajustat">cifra de afaceri: altă scară <InfoMark title="Altă scară" text={real.turnoverApart} /></p>}
    </figure>
  );
}
