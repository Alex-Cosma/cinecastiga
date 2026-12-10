import type { ElementType, ReactNode } from "react";
import "./both-readings.css";

/**
 * A text or a block whose words differ between the two readings of the sums (lib/sum-mode.ts): as SEAP states them and
 * adjusted for inflation. Owner, 10 December 2026: turning the adjustment on or off must not move the page. Both
 * readings are laid out in the same box, one over the other, and the mark on <html> shows one, so the box is as large
 * as the larger of the two in both readings: a longer figure never wraps a sentence onto a line the other reading
 * lacks. Where only a figure's own width changes, inside a cell or a line with room, <Sum> is enough.
 *
 * `inline`: the box sits in a line of text (a figure inside a <strong>), not as a block of its own. `part`: the element
 * of each reading (a `div` when a reading holds blocks). The hidden reading is out of sight, of the keyboard and of a
 * screen reader (`visibility: hidden`).
 */
export default function BothReadings({ nominal, real, as: Tag = "span", part: Part = "span", className, inline = false, title }: {
  nominal: ReactNode; real: ReactNode; as?: ElementType; part?: ElementType; className?: string; inline?: boolean; title?: string | undefined;
}) {
  // One reading: written once (no adjusted reading, or the same words in both).
  if (typeof nominal === "string" && nominal === real) return <Tag className={className} title={title}>{nominal}</Tag>;
  return <Tag className={`both-readings${inline ? " is-inline" : ""}${className ? ` ${className}` : ""}`} title={title}>
    <Part data-reading="nominal">{nominal}</Part><Part data-reading="ajustat">{real}</Part>
  </Tag>;
}
