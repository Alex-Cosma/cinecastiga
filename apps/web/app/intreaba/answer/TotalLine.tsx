import { Fragment, useEffect, useRef, type ReactNode } from "react";
import { markChanged } from "../../../components/motion/changed";
import InfoMark from "../../../components/InfoMark";
import { GLOSSARY } from "../../../lib/glossary";
import { ESTIMATED_SHARES, ESTIMATED_SHARES_TIP, WITH_OTHERS, WITH_OTHERS_TIP } from "../../../lib/consortium";
import { formatRonFull } from "../../../lib/format";
import HelpTip from "../builder/HelpTip";
import type { KitTip } from "../builder/kit-types";
import { FactTag, type RowFact } from "./RowFacts";

/*
 * Component 21, the total line (G8): the answer's total and what changed it,
 * on every answer where an exclusion ("Scoate din calcul"), a selection row
 * (P3b) or the seat phrase changes the total: "Din 1.550.554.366 lei,
 * câștigați de 412 firme · fără SYSTRA · doar firmele cu sediul în alt județ
 * (i)". Its words are a polite live region, read whole, so the new total is
 * heard after a chip or an exclusion; the (i) stays outside it. The caveat
 * that closed the line („valoare înregistrată, nu plăți”) is in the (i)'s box
 * (owner, 17 November 2026: less small print under the answers). The words of
 * the conditions come from describeConditions(spec).totalLine (F1b); it never
 * asks for a second query.
 */

export const RECORDED_VALUE = { text: "valoare înregistrată, nu plăți", tip: { id: "valoare-inregistrata" } } as const satisfies { text: string; tip: KitTip };

/**
 * The one mark after a total (owner, 17 November 2026): „valoare înregistrată, nu plăți”, which was words on the line,
 * is in its box; `more` adds the answer's own note (the series' „lei ai fiecărui an”).
 *
 * `firms`, after a list of firms (owner, 15 December 2026): "own" where each row is the firm's own total, what it won
 * alone plus the whole value of the contracts won with other winners, so the rows do not add up to the selection's
 * value; "shares" where the rows are still sums of equal shares (an answer from before the rule).
 */
export type FirmRows = "own" | "shares";
export function TotalMark({ firms, more }: { firms?: FirmRows | undefined; more?: { title: string; text: string } }) {
  const extra: { title?: string; text: string }[] = [
    ...(firms === "own" ? [GLOSSARY["in-asociere"]] : firms === "shares" ? [{ text: ESTIMATED_SHARES_TIP.text }] : []),
    ...(more ? [more] : []),
  ];
  return <InfoMark title="Valoare înregistrată" label="Valoare înregistrată, nu plăți"
    text={<>Nu plăți. {GLOSSARY["valoare-inregistrata"].text}{extra.map((part) => <Fragment key={part.text}><br />{part.title && <><b>{part.title}.</b>{" "}</>}{part.text}</Fragment>)}</>} />;
}

/**
 * The mark of a figure that includes equal shares of contracts with several winners (lib/consortium.ts): a breakdown
 * by something of the firm (its size, its seat, its part of a county), where the parts must add up. The kit's tag,
 * which explains itself on a resting mouse, a tap or the keyboard.
 */
export const ESTIMATE_FACT: RowFact = { text: ESTIMATED_SHARES, tip: ESTIMATED_SHARES_TIP };
export function EstimateMark() {
  return <span className="qb cq-est"><FactTag fact={ESTIMATE_FACT} /></span>;
}

/** The two parts of a firm's own total, named once beside the bars that draw them; the second one explains itself. */
export function OwnKey({ className }: { className?: string }) {
  return <p className={`cq-own cq-own-key qb-tipwrap${className ? ` ${className}` : ""}`}>
    <span><i className="cq-sw cq-sw-alone" aria-hidden="true" />singură</span>
    <span><i className="cq-sw cq-sw-joint" aria-hidden="true" />{WITH_OTHERS} <span className="qb"><HelpTip tip={WITH_OTHERS_TIP} /></span></span>
  </p>;
}

/**
 * One firm's total in its two parts, on a line under the figure (owner, 15 December 2026): „singură X” and „cu alți
 * câștigători Y”, with the same marks as the bars. Nothing for a firm that always won alone.
 */
export function OwnParts({ parts }: { parts: { alone: number; joint: number } | null }) {
  if (!parts || parts.joint <= 0) return null;
  return <p className="cq-own cq-own-key cq-own-parts qb-tipwrap">
    {parts.alone > 0 && <span><i className="cq-sw cq-sw-alone" aria-hidden="true" />singură {formatRonFull(parts.alone)}</span>}
    <span><i className="cq-sw cq-sw-joint" aria-hidden="true" />{WITH_OTHERS} {formatRonFull(parts.joint)} <span className="qb"><HelpTip tip={WITH_OTHERS_TIP} /></span></span>
  </p>;
}

export interface TotalLineProps {
  /** The lead with the total: "Din <span className="qb-num">…</span>, câștigați de 412 firme". */
  children: ReactNode;
  conditions?: readonly string[];
  /** The closing caveat, in the (i): contract amounts are not payments. */
  note?: boolean;
  /** A list of firms: what the (i) also says of their numbers (TotalMark). */
  firms?: FirmRows | undefined;
  /** The total includes estimated shares (a band of firms against the whole selection): the mark says so. */
  estimated?: boolean;
}

export default function TotalLine({ children, conditions = [], note = true, firms, estimated = false }: TotalLineProps) {
  // One flow of text: a line breaks before a "·", never after it, so the dot goes with its condition.
  const sep = <>{" "}<span className="qb-total-sep" aria-hidden="true">·</span>{" "}</>;
  // The total changed by a filter for the same answer is marked once (M-05); another subject draws a new line.
  const live = useRef<HTMLSpanElement>(null), shown = useRef<string | null>(null);
  useEffect(() => {
    const figure = live.current?.querySelector(".qb-num") ?? null, text = figure?.textContent ?? null;
    if (text !== null && shown.current !== null && text !== shown.current) markChanged(figure);
    if (text !== null) shown.current = text;
  });
  return <p className="qb-total qb-tipwrap">
    <span aria-live="polite" aria-atomic="true" ref={live}>
      {children}
      {conditions.map((condition) => <Fragment key={condition}>{sep}<span className="qb-total-cond">{condition}</span></Fragment>)}
    </span>
    {estimated && <>{" "}<EstimateMark /></>}
    {note && <>{" "}<TotalMark firms={firms} /></>}
  </p>;
}
