import Link from "next/link";
import type { CSSProperties } from "react";
import Term from "@/components/Term";
import { StillStack, StillSum } from "@/components/still/Still";
import type { EntitySummary, Segment, SummaryBar } from "@/lib/entity-summary";
import { ESTIMATED_SHARES, ESTIMATED_SHARES_TIP } from "@/lib/consortium";

/*
 * Under the top strip (owner, 2 November 2026, after the Impeccable critique): its notes (what its figures leave
 * out), then the domains — „Ce a atribuit” / „Ce a câștigat”, the one list the strip does not already say. The
 * totals, the largest partner and the partners' list were repeated: the strip, the ledger and „Furnizori” say them.
 */

/** A sentence's pieces: words, a (?) on a term, a link. */
function renderSegment(s: Segment, i: number) {
  if (typeof s === "string") return <span key={i}>{s}</span>;
  if (s.tip) return <Term key={i} tip hold="line" id={s.tip}>{s.strong ? <strong>{s.text}</strong> : s.text}</Term>;
  // A place further down this page ("#achizitii") is a plain anchor.
  if (s.href?.startsWith("#")) return <a key={i} href={s.href}>{s.text}</a>;
  if (s.href) return <Link key={i} href={s.href}>{s.text}</Link>;
  return s.strong ? <strong key={i}>{s.text}</strong> : <span key={i}>{s.text}</span>;
}

/** In motion (owner, 6 November 2026): when the list first comes into view, each share grows from 0, top to bottom. */
function Bars({ bars }: { bars: SummaryBar[] }) {
  if (bars.length === 0) return null;
  return (
    <div className="ent-brief-list" data-chart>
      <ul className="ent-tip-col">
        {bars.map((b, i) => (
          <li key={b.key}>
            <div className="ent-brief-label">
              {/* The full name stays in the text (screen readers, wrapping on phones); the title shows it where it is clipped. */}
              {b.href ? <Link href={b.href} title={b.label}>{b.label}</Link> : <span title={b.label}>{b.label}</span>}
              {b.estimated && <Term tip hold="box" title={ESTIMATED_SHARES_TIP.title} text={ESTIMATED_SHARES_TIP.text} className="cons-tag">{ESTIMATED_SHARES}</Term>}
            </div>
            {/* Complet's (owner, 18 November 2026): in Esențial the domains are a list; the bars would be a second chart. */}
            <div className="ent-brief-track" aria-hidden="true" data-only="complet"><i className="cm-x" style={{ width: `${Math.min(100, Math.max(0, b.share * 100))}%`, "--i": i } as CSSProperties} /></div>
            <div className="ent-brief-val"><span>{b.valueLabel}</span> · {b.shareLabel}</div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** `real`: the same list at the base year's prices (lib/sum-mode.ts), ranked by the adjusted value; both are in the page. */
export default function EntityBrief({ summary, real = null }: { summary: EntitySummary; real?: EntitySummary | null }) {
  if (summary.subjects.length === 0) return null;
  if (real && real.subjects.length === summary.subjects.length && real.subjects.length > 1) {
    return (
      <section className="ent-brief" aria-labelledby="ce-a-atribuit">
        <h2 id="ce-a-atribuit" className="ent-tip">{summary.subjectsTitle} <Term tip id="cpv" /></h2>
        {/* Laid out in the same place: the card keeps its height when the adjusted ranking has other names. */}
        <StillStack nominal={<Bars bars={summary.subjects} />} real={<Bars bars={real.subjects} />} />
      </section>
    );
  }
  // One domain is one line, not a card around a bar of 100% (UX audit Z5-14, 16 November 2026).
  if (summary.subjects.length === 1) {
    const b = summary.subjects[0]!;
    // The one domain at the base year's prices, when its sum reads differently (lib/sum-mode.ts).
    const rb = real?.subjects.length === 1 && real.subjects[0]!.key === b.key && real.subjects[0]!.valueLabel !== b.valueLabel ? real.subjects[0]! : null;
    return (
      <p className="ent-brief-line ent-tip">
        {summary.subjectsTitle}: {b.href ? <Link href={b.href}><b>{b.label}</b></Link> : <b>{b.label}</b>}
        {b.estimated && <> <Term tip hold="box" title={ESTIMATED_SHARES_TIP.title} text={ESTIMATED_SHARES_TIP.text} className="cons-tag">{ESTIMATED_SHARES}</Term></>}
        {" · "}{rb ? <StillSum nominal={b.valueLabel} real={rb.valueLabel} /> : b.valueLabel}{" · "}{rb ? <StillSum nominal={b.shareLabel} real={rb.shareLabel} /> : b.shareLabel} <Term tip id="cpv" />
      </p>
    );
  }
  return (
    <section className="ent-brief" aria-labelledby="ce-a-atribuit">
      <h2 id="ce-a-atribuit" className="ent-tip">{summary.subjectsTitle} <Term tip id="cpv" /></h2>
      <Bars bars={summary.subjects} />
    </section>
  );
}

/** The top strip's notes: the contracts its figures leave out, the goods written as packages. */
export function SummaryNotes({ notes, real = null }: { notes: Segment[][]; real?: Segment[][] | null }) {
  if (notes.length === 0) return null;
  // A note whose sum reads differently at the base year's prices is in the page twice (lib/sum-mode.ts); the others once.
  const same = (a: Segment[], b: Segment[] | undefined) => JSON.stringify(a) === JSON.stringify(b);
  const twin = real && real.length === notes.length ? real : null;
  return <div className="ent-top-notes ent-tip-col">{notes.map((s, i) => !twin || same(s, twin[i])
    ? <p key={i} className="ent-tip">{s.map(renderSegment)}</p>
    // Both sentences in the same place: the note keeps its lines whichever reading is shown.
    : <StillStack key={i} nominal={<p className="ent-tip">{s.map(renderSegment)}</p>} real={<p className="ent-tip">{twin[i]!.map(renderSegment)}</p>} />)}</div>;
}
