import path from "node:path";
import { createCanvas, GlobalFonts, PDFDocument, type PDFMetadata } from "@napi-rs/canvas";

/*
 * A small page engine for the site's PDF exports (owner, 6 December 2026). @napi-rs/canvas writes vector PDF through
 * the canvas API with the site's own fonts, so the text stays text (selectable, sharp at any zoom) and no browser is
 * started for a visitor's request. Skia writes pages in order and cannot go back, and „pagina 2 din 7” needs the
 * count: a document is first laid out as lists of drawing steps, one list per page, then drawn.
 *
 * Units are PDF points (A4: 595 × 842). Colours are the site's light theme: paper is printed and shared.
 */

export type Ctx = ReturnType<PDFDocument["beginPage"]>;
export type Draw = (ctx: Ctx) => void;

export const PAGE = { w: 595.28, h: 841.89, left: 42, right: 42, top: 78, bottom: 66 } as const;
export const INK = {
  ink: "#243a30", ink2: "#3f5043", muted: "#6c746b", faint: "#929d89", line: "#dfe3d8", line2: "#cbd4c3",
  accent: "#204c3c", slate: "#789669", orange: "#c7522d", sunk: "#edf0e5", amberSoft: "#fbefd6", amberInk: "#6e5427",
} as const;

export interface Font { family: "text" | "display"; size: number; weight: number }
export const font = (family: Font["family"], size: number, weight = 400): Font => ({ family, size, weight });

/*
 * The site's fonts come as two files each, basic Latin and extended Latin (ă, ș, ț). Registered under one name the
 * library reads only one of them, so each file has its own name and the pair is a fallback list.
 */
const FAMILIES = { text: '"CC Text", "CC Text Ext"', display: '"CC Display", "CC Display Ext"' } as const;
const FILES: readonly [string, string][] = [
  ["red-hat-text-300-700-normal-latin.woff2", "CC Text"], ["red-hat-text-300-700-normal-latin-ext.woff2", "CC Text Ext"],
  ["bitter-100-900-normal-latin.woff2", "CC Display"], ["bitter-100-900-normal-latin-ext.woff2", "CC Display Ext"],
];
let registered = false;
/**
 * Registers the site's fonts once per process; without them a document would be drawn in a font without diacritics.
 * The files are read from `public/fonts`, which the production image copies on its own (infra/prod/Dockerfile.web).
 * The build must not follow these paths: it cannot tell which files they name and would copy the whole project,
 * tests included, into the server's output (the first deploy of the export failed in CI for this, 6 December 2026).
 */
export function registerExportFonts(dir: string = path.join(/* turbopackIgnore: true */ process.cwd(), "public", "fonts")): void {
  if (registered) return;
  for (const [file, name] of FILES) {
    const at = path.join(/* turbopackIgnore: true */ dir, file);
    if (!GlobalFonts.has(name) && !GlobalFonts.registerFromPath(at, name)) throw new Error(`export font missing: ${file}`);
  }
  registered = true;
}

export function setFont(ctx: Ctx, f: Font): void {
  ctx.font = `${f.size}px ${FAMILIES[f.family]}`;
  // The files are variable fonts: the weight is an axis, not a separate face.
  ctx.fontVariationSettings = `'wght' ${f.weight}`;
}

let scratch: Ctx | null = null;
const measuring = (): Ctx => scratch ??= createCanvas(8, 8).getContext("2d") as unknown as Ctx;
export function textWidth(text: string, f: Font): number {
  const ctx = measuring();
  setFont(ctx, f);
  return ctx.measureText(text).width;
}

/** The text, or its beginning and „…”, within `max` points. */
export function fit(text: string, f: Font, max: number): string {
  if (textWidth(text, f) <= max) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (textWidth(`${text.slice(0, mid).trimEnd()}…`, f) <= max) lo = mid; else hi = mid - 1;
  }
  return lo === 0 ? "…" : `${text.slice(0, lo).trimEnd()}…`;
}

/** The text on lines of at most `max` points, broken at spaces; the last allowed line is cut with „…”. */
export function wrap(text: string, f: Font, max: number, maxLines = Infinity): string[] {
  const lines: string[] = [];
  let line = "";
  const words = text.split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const next = line ? `${line} ${words[i]}` : words[i]!;
    if (!line || textWidth(next, f) <= max) { line = next; continue; }
    if (lines.length === maxLines - 1) return [...lines, fit(`${line} ${words.slice(i).join(" ")}`, f, max)];
    lines.push(line);
    line = words[i]!;
  }
  if (line) lines.push(lines.length === maxLines - 1 || textWidth(line, f) > max ? fit(line, f, max) : line);
  return lines;
}

/** A document being laid out: where the next thing goes, and what each page draws. */
export class Layout {
  readonly pages: Draw[][] = [[]];
  y: number = PAGE.top;
  readonly left = PAGE.left;
  readonly width = PAGE.w - PAGE.left - PAGE.right;
  readonly bottom = PAGE.h - PAGE.bottom;

  newPage(): void { this.pages.push([]); this.y = PAGE.top; }
  /** Starts a page when `height` does not fit under what is already on this one. */
  need(height: number): void { if (this.y + height > this.bottom && this.y > PAGE.top) this.newPage(); }
  add(draw: Draw): void { this.pages[this.pages.length - 1]!.push(draw); }
  gap(height: number): void { this.y = Math.min(this.bottom, this.y + height); }

  /** One line of text whose baseline is at `y`. */
  text(text: string, f: Font, color: string, x: number, y: number, align: "left" | "right" | "center" = "left"): void {
    this.add((ctx) => { setFont(ctx, f); ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(text, x, y); ctx.textAlign = "left"; });
  }
  line(x1: number, y1: number, x2: number, y2: number, color: string, width = 0.75): void {
    this.add((ctx) => { ctx.strokeStyle = color; ctx.lineWidth = width; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); });
  }
  rect(x: number, y: number, w: number, h: number, color: string, radius = 0, alpha = 1): void {
    this.add((ctx) => { ctx.globalAlpha = alpha; ctx.fillStyle = color; ctx.beginPath(); ctx.roundRect(x, y, w, h, radius); ctx.fill(); ctx.globalAlpha = 1; });
  }
  /** A paragraph from the current position; moves down by what it took. */
  paragraph(text: string, f: Font, color: string, lineHeight = f.size * 1.45, max = this.width): void {
    for (const part of wrap(text, f, max)) {
      this.need(lineHeight);
      this.text(part, f, color, this.left, this.y + f.size, "left");
      this.y += lineHeight;
    }
  }
}

export interface Column<R> {
  label: string;
  /** Points; the columns of a table add up to the page's width. */
  width: number;
  align?: "left" | "right";
  text: (row: R, index: number) => string;
  /** A second, quieter line under the text. */
  sub?: (row: R) => string | null;
  /** Up to this many lines for the quieter text (default one, cut with „…”). */
  subLines?: number;
  /** Up to this many lines for the text (default one, cut with „…”). */
  lines?: number;
  strong?: boolean;
}

const HEAD = font("text", 7.5, 600), CELL = font("text", 8.5, 400), CELL_STRONG = font("text", 8.5, 600), SUB = font("text", 7.5, 400);
const PAD = 8;

/** A table from the current position; its head is drawn again on every page it continues on. */
export function table<R>(l: Layout, columns: readonly Column<R>[], rows: readonly R[]): void {
  const xs: number[] = [];
  let at: number = l.left;
  for (const c of columns) { xs.push(at); at += c.width; }
  const head = () => {
    columns.forEach((c, i) => {
      const right = c.align === "right";
      l.text(c.label.toUpperCase(), HEAD, INK.muted, right ? xs[i]! + c.width : xs[i]!, l.y + 9, right ? "right" : "left");
    });
    l.y += 14;
    l.line(l.left, l.y, l.left + l.width, l.y, INK.line2);
  };
  l.need(14 + 20);
  head();
  rows.forEach((row, index) => {
    const cells = columns.map((c, i) => {
      const inner = c.width - (i === columns.length - 1 || c.align === "right" ? 0 : PAD);
      const f = c.strong ? CELL_STRONG : CELL;
      const sub = c.sub?.(row) ?? null;
      return { lines: wrap(c.text(row, index), f, inner, c.lines ?? 1), f, sub: sub ? (c.subLines ?? 1) > 1 ? wrap(sub, SUB, inner, c.subLines) : [fit(sub, SUB, inner)] : [] };
    });
    const height = Math.max(...cells.map((c) => 7 + c.lines.length * 11 + c.sub.length * 10));
    if (l.y + height > l.bottom) { l.newPage(); head(); }
    cells.forEach((cell, i) => {
      const c = columns[i]!, right = c.align === "right", x = right ? xs[i]! + c.width : xs[i]!;
      cell.lines.forEach((text, k) => l.text(text, cell.f, INK.ink, x, l.y + 13 + k * 11, right ? "right" : "left"));
      cell.sub.forEach((text, k) => l.text(text, SUB, INK.muted, x, l.y + 13 + cell.lines.length * 11 - 1 + k * 10, right ? "right" : "left"));
    });
    l.y += height;
    l.line(l.left, l.y, l.left + l.width, l.y, INK.line, 0.5);
  });
}

/** Draws the laid-out pages; `chrome` draws what every page carries (the head and the foot), knowing the count. */
export function render(l: Layout, chrome: (ctx: Ctx, page: number, pages: number) => void, meta: PDFMetadata): Buffer {
  const doc = new PDFDocument(meta);
  l.pages.forEach((draws, i) => {
    const ctx = doc.beginPage(PAGE.w, PAGE.h);
    ctx.textBaseline = "alphabetic";
    chrome(ctx, i + 1, l.pages.length);
    for (const draw of draws) draw(ctx);
    doc.endPage();
  });
  return doc.close();
}
