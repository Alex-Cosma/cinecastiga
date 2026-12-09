/**
 * Where a text is cut so that its end stays on one line with the mark after it (owner, 7 December 2026: a last word
 * alone on its line reads as broken). The tail is the last two words when they are short enough to stand on a phone's
 * line beside the mark, else the last word alone; a text of one or two short words is all tail.
 */
export function keepTail(text: string, max = 26): [head: string, tail: string] {
  const last = text.lastIndexOf(" ");
  if (last < 0) return ["", text];
  const before = text.lastIndexOf(" ", last - 1);
  const at = text.length - (before + 1) <= max ? before + 1 : last + 1;
  return [text.slice(0, at), text.slice(at)];
}
