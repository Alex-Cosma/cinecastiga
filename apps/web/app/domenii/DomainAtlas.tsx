"use client";

import { useEffect, useEffectEvent, useId, useRef } from "react";
import { squarify } from "@/lib/treemap";
import { formatEvidenceAmount } from "@/lib/ask/evidence";
import { chartPace } from "@/components/motion/pace";
import "./domain-atlas.css";

export interface AtlasNode {
  code: string;
  name: string;
  officialName?: string;
  value: number;
  valueExact?: string;
  /** A short note after the sum in the tile's tip (a year in progress, whose sums are not adjusted for inflation). */
  valueNote?: string;
  count?: number;
  children?: readonly unknown[];
  isLeaf?: boolean;
  /** A CSS colour for the tile, normally a theme variable (`var(--dm-c-45)`, domains.css), so dark mode has its own. */
  color?: string;
  /** The text colour on that fill (≥ 4.5:1 in both themes), also a theme variable. */
  ink?: string;
  isOther?: boolean;
}

export interface DomainAtlasProps {
  nodes: AtlasNode[];
  onExplore: (code: string) => void;
  onDetails: (code: string) => void;
  shareLabel?: string;
  /** What the atlas shows (the domain drilled into, a search or not, all divisions). Another scope re-enters; the same
   *  scope with other numbers or another order (a year, a sort, a refined search) fades in only the tiles that changed. */
  scope?: string;
  /** Kept by the page across remounts of the atlas, so the first entrance plays once per page view. */
  memory?: { current: AtlasMemory | null };
}

/** The last drawing: its scope, each tile's place and value by code, and whether its entrance has played. */
export interface AtlasMemory { scope: string; tiles: ReadonlyMap<string, string>; played: boolean }

type RenderedNode = AtlasNode & { color: string; ink: string };
interface AtlasItem {
  group: SVGGElement;
  body: SVGGElement;
  outline: SVGRectElement;
  node: RenderedNode;
  share: number;
  arrow: SVGGElement | null;
  arrowFace: SVGRectElement | null;
}

/** The parent owns navigation; this component only renders and activates tiles. */
export function DomainAtlas({ nodes, onExplore, onDetails, shareLabel = "din selecție", scope = "", memory }: DomainAtlasProps) {
  const container = useRef<HTMLDivElement>(null);
  const own = useRef<AtlasMemory | null>(null);
  const tooltipId = useId();
  const explore = useEffectEvent(onExplore);
  const details = useEffectEvent(onDetails);
  const motion = useEffectEvent(() => ({ scope, memory: memory ?? own }));
  useEffect(() => {
    if (!container.current) return;
    const { scope: shown, memory: kept } = motion();
    return mountAtlas(container.current, nodes, explore, details, shareLabel, tooltipId, shown, kept);
  }, [nodes, shareLabel, tooltipId]);
  // data-chart: Reveal holds the first entrance (cm-wait) until the atlas is scrolled into view.
  return <div ref={container} className="domain-atlas" data-domain-atlas="" data-chart="" />;
}

export default DomainAtlas;
const NS = "http://www.w3.org/2000/svg";
/* Without a colour from the page, the tiles take the theme's fallback palette (domains.css: light and dark values). */
const palette = [0, 1, 2, 3, 4].map((i) => ({ color: `var(--dm-p-${i})`, ink: i === 0 ? "var(--dm-ink-on-deep)" : "var(--dm-ink-on-pale)" }));
const money = new Intl.NumberFormat("ro-RO", { maximumFractionDigits: 0 });
const exactMoney = new Intl.NumberFormat("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat("ro-RO", { maximumFractionDigits: 1 });

function el<K extends keyof SVGElementTagNameMap>(name: K, attributes: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const node = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
}

/*
 * Going down into a zone (UX audit M-20, owner, 16 November 2026): the chosen part becomes the whole. The zone clicked
 * grows on both axes until it fills the atlas (a copy of the drawing laid over it, its words hidden: they would
 * stretch), then its subdomains appear (opacity, 210 ms); going back up, the atlas comes out of the zone it was in, its
 * neighbours and words coming in during the second part. 260 ms × --chart-pace (1.5), --ease; transform and opacity
 * only. Reduced motion: the new level at once.
 */
const CAMERA_MS = 260, APPEAR_MS = 210;
interface AtlasDrill { dir: "down" | "up"; code: string; until: number; copy: SVGSVGElement | null; timer: number }
let drill: AtlasDrill | null = null;
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const easeOf = (token: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(token).trim() || fallback;
const dropDrill = () => { if (!drill) return; window.clearTimeout(drill.timer); drill.copy?.remove(); drill = null; };

/** The transform (user units, origin 0 0) that makes the box x, y, w, h fill a drawing of width × height. */
export function fillBox(box: { x: number; y: number; w: number; h: number }, width: number, height: number): string {
  const sx = box.w > 0 ? width / box.w : 1, sy = box.h > 0 ? height / box.h : 1;
  return `matrix(${sx.toFixed(4)}, 0, 0, ${sy.toFixed(4)}, ${(-box.x * sx).toFixed(2)}, ${(-box.y * sy).toFixed(2)})`;
}
const tileBox = (group: Element) => {
  const r = group.querySelector("[data-atlas-action] > rect");
  return r ? { x: +r.getAttribute("x")!, y: +r.getAttribute("y")!, w: +r.getAttribute("width")!, h: +r.getAttribute("height")! } : null;
};

function atlasDown(svg: SVGSVGElement, code: string) {
  dropDrill();
  if (reducedMotion()) return;
  const group = svg.querySelector(`[data-atlas-tile="${CSS.escape(code)}"]`), box = group && tileBox(group);
  if (!box) return;
  const width = svg.clientWidth, height = svg.clientHeight, rect = svg.getBoundingClientRect();
  const copy = svg.cloneNode(true) as SVGSVGElement;
  // The page's palette variables live under .domains-page; the copy is laid over it from <body>: its colours, resolved.
  const faces = svg.querySelectorAll<SVGRectElement>("rect");
  copy.querySelectorAll<SVGRectElement>("rect").forEach((r, i) => {
    const style = faces[i] ? getComputedStyle(faces[i]!) : null;
    if (style) { r.style.fill = style.fill; r.style.stroke = style.stroke; }
  });
  // The hover's outline would stretch with the zone: the copy has none.
  copy.querySelectorAll('rect[fill="none"]').forEach((r) => r.setAttribute("opacity", "0"));
  copy.setAttribute("aria-hidden", "true");
  copy.removeAttribute("role");
  copy.style.cssText += `;position:absolute;left:${rect.left + scrollX}px;top:${rect.top + scrollY}px;width:${rect.width}px;height:${rect.height}px;margin:0;z-index:5;pointer-events:none;overflow:hidden`;
  document.body.append(copy);
  const duration = CAMERA_MS * chartPace(), ease = easeOf("--ease", "ease-out"), exit = easeOf("--ease-exit", "ease-in");
  const to = fillBox(box, width, height);
  for (const tile of copy.querySelectorAll<SVGGElement>("[data-atlas-tile]")) {
    tile.animate([{ transform: "none" }, { transform: to }], { duration, easing: ease, fill: "forwards" });
    if (tile.getAttribute("data-atlas-tile") !== code) tile.animate([{ opacity: 1 }, { opacity: 0 }], { duration: duration * 0.6, easing: exit, fill: "forwards" });
  }
  for (const words of copy.querySelectorAll("foreignObject")) words.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 90, easing: exit, fill: "forwards" });
  drill = { dir: "down", code, until: performance.now() + duration, copy, timer: window.setTimeout(dropDrill, 10000) };
}

/** A level up (the atlas's crumbs): the atlas will come out of `code`, the zone it was. */
export function atlasUp(code: string): void {
  dropDrill();
  if (!code || reducedMotion()) return;
  drill = { dir: "up", code, until: performance.now(), copy: null, timer: window.setTimeout(dropDrill, 10000) };
}

/** The new level is drawn (no frame painted yet): it appears after the camera, or the camera runs back out of it. */
function atlasArrive(svg: SVGSVGElement, isAncestor: (code: string, of: string) => boolean) {
  const d = drill;
  if (!d) return false;
  drill = null; window.clearTimeout(d.timer);
  const duration = CAMERA_MS * chartPace(), ease = easeOf("--ease", "ease-out");
  if (d.dir === "down") {
    const wait = Math.max(0, d.until - performance.now()), copy = d.copy;
    svg.animate([{ opacity: 0 }, { opacity: 1 }], { duration: APPEAR_MS, delay: wait, easing: ease, fill: "backwards" });
    copy?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: APPEAR_MS, delay: wait, easing: ease, fill: "forwards" }).addEventListener("finish", () => copy.remove());
    return true;
  }
  const tiles = [...svg.querySelectorAll<SVGGElement>("[data-atlas-tile]")];
  const home = tiles.find((t) => { const c = t.getAttribute("data-atlas-tile")!; return c === d.code || isAncestor(c, d.code); });
  const box = home && tileBox(home);
  if (!home || !box) { svg.animate([{ opacity: 0 }, { opacity: 1 }], { duration: APPEAR_MS, easing: ease }); return true; }
  const from = fillBox(box, svg.clientWidth, svg.clientHeight);
  for (const tile of tiles) {
    tile.animate([{ transform: from }, { transform: "none" }], { duration, easing: ease, fill: "backwards" });
    if (tile !== home) tile.animate([{ opacity: 0 }, { opacity: 1 }], { duration: duration * 0.6, delay: duration * 0.4, easing: ease, fill: "backwards" });
  }
  for (const words of svg.querySelectorAll("foreignObject")) words.animate([{ opacity: 0 }, { opacity: 1 }], { duration: APPEAR_MS, delay: duration, easing: ease, fill: "backwards" });
  return true;
}

function compactMoney(value: number): string {
  if (value >= 1e9) return `${new Intl.NumberFormat("ro-RO", { maximumFractionDigits: 2 }).format(value / 1e9)} mld. lei`;
  if (value >= 1e6) return `${new Intl.NumberFormat("ro-RO", { maximumFractionDigits: 1 }).format(value / 1e6)} mil. lei`;
  return `${money.format(value)} lei`;
}

/** DOM ownership is limited to the component's empty mount and its tooltip. */
function mountAtlas(
  container: HTMLDivElement,
  nodes: AtlasNode[],
  onSelect: (code: string) => void,
  onDetails: (code: string) => void,
  shareLabel: string,
  tooltipId: string,
  scope: string,
  memory: { current: AtlasMemory | null },
): () => void {
  const data = nodes.filter((node) => Number.isFinite(Number(node.value)) && Number(node.value) > 0)
    .map((node, index) => {
      const fallback = palette[index % palette.length]!;
      return { ...node, value: Number(node.value), color: node.color || fallback.color, ink: node.color ? node.ink || "var(--dm-ink-on-pale)" : fallback.ink };
    })
    .sort((a, b) => b.value - a.value);
  const total = data.reduce((sum, node) => sum + node.value, 0);
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const containerHeight = () => {
    const style = window.getComputedStyle(container);
    return Math.max(0, container.clientHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0));
  };
  const initialHeight = containerHeight();
  const fallbackHeight = initialHeight || 475;
  const svg = el("svg", {
    role: "group",
    "aria-label": "Domeniile achizițiilor. Suprafața fiecărei zone reprezintă ponderea valorii. Alege o zonă pentru subdomenii sau săgeata pentru detalii.",
    preserveAspectRatio: "none",
  });
  svg.style.cssText = `display:block;width:100%;height:${fallbackHeight}px;overflow:visible;isolation:isolate`;
  svg.classList.add("domain-atlas-svg");
  container.replaceChildren(svg);
  const tooltip = document.createElement("div");
  tooltip.id = tooltipId;
  tooltip.setAttribute("role", "tooltip");
  tooltip.hidden = true;
  tooltip.className = "domain-atlas-tooltip tipcard";
  document.body.append(tooltip);
  let hovered: AtlasItem | null = null;
  let focused: AtlasItem | null = null;
  let dismissed: AtlasItem | null = null;
  let tooltipOwner: Element | null = null;
  let pointer: { x: number; y: number } | null = null;
  let hoveredAction: string | null = null;
  let currentGroups: AtlasItem[] = [];
  const actionFor = (node: AtlasNode) => (node.isLeaf === false || (node.isLeaf !== true && node.children?.length)) ? "Explorează subdomeniile" : "Deschide detaliile";

  function hideTooltip() {
    tooltip.hidden = true;
    tooltipOwner?.removeAttribute("aria-describedby");
    tooltipOwner = null;
  }
  function positionTooltip(item: AtlasItem, usePointer: boolean) {
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft || 0, top = viewport?.offsetTop || 0;
    const width = viewport?.width || window.innerWidth, height = viewport?.height || window.innerHeight;
    tooltip.style.maxWidth = `${Math.max(0, width - 24)}px`;
    tooltip.style.maxHeight = `${Math.max(0, height - 24)}px`;
    const box = item.group.getBoundingClientRect();
    const x = usePointer && pointer ? pointer.x : box.left + box.width / 2;
    const y = usePointer && pointer ? pointer.y : box.top;
    const tip = tooltip.getBoundingClientRect();
    let targetY = y - tip.height - 16;
    if (targetY < top + 12) targetY = (usePointer && pointer ? y : box.bottom) + 16;
    tooltip.style.left = `${Math.max(left + 12, Math.min(x + 16, left + width - tip.width - 12))}px`;
    tooltip.style.top = `${Math.max(top + 12, Math.min(targetY, top + height - tip.height - 12))}px`;
  }
  function refreshInteraction() {
    const active = hovered || focused;
    for (const item of currentGroups) {
      item.group.style.opacity = active && active !== item ? ".42" : "1";
      item.outline.setAttribute("opacity", active === item ? "1" : "0");
      item.arrowFace?.setAttribute("fill-opacity", active === item ? ".18" : ".07");
      item.arrowFace?.setAttribute("stroke-opacity", focused === item && document.activeElement === item.arrow ? "1" : ".14");
    }
    if (!active || dismissed === active) { hideTooltip(); return; }
    const { node, share } = active;
    const owner = focused === active && active.group.contains(document.activeElement) ? document.activeElement! : active.body;
    if (tooltipOwner !== owner) {
      tooltipOwner?.removeAttribute("aria-describedby");
      tooltipOwner = owner;
      owner.setAttribute("aria-describedby", tooltip.id);
    }
    const description = node.isOther ? `${node.children?.length || ""} domenii grupate` : `CPV ${node.code}`;
    const hint = owner === active.arrow || (active === hovered && hoveredAction === "details") ? "Deschide detaliile și contractele" : actionFor(node);
    // Rows by class (domain-atlas.css): the theme's own muted text and line, in light and dark.
    const rows: [string, string][] = [
      [node.name, "dat-name tipcard-t"],
      ...(node.officialName && node.officialName !== node.name ? [[node.officialName, "dat-official"] as [string, string]] : []),
      [description, "dat-code"],
      [`${node.valueExact !== undefined ? formatEvidenceAmount(node.valueExact) : `${exactMoney.format(node.value)} lei`}${node.valueNote ? ` · ${node.valueNote}` : ""}`, "dat-value"],
      [`${percent.format(share)}%`, "dat-share"],
      [`${hint} →`, "dat-hint"],
    ];
    tooltip.replaceChildren(...rows.map(([text, className]) => {
      const row = document.createElement("div"); row.textContent = text; row.className = className; return row;
    }));
    tooltip.hidden = false;
    positionTooltip(active, active === hovered);
  }
  const dismissTooltip = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || tooltip.hidden) return;
    dismissed = hovered || focused;
    hideTooltip();
    event.preventDefault();
    event.stopPropagation();
  };
  const hideOnViewportChange = () => { hovered = null; pointer = null; refreshInteraction(); };
  document.addEventListener("keydown", dismissTooltip, true);
  window.addEventListener("scroll", hideOnViewportChange, true);
  window.visualViewport?.addEventListener("resize", hideOnViewportChange);
  let disposed = false;
  let observer: ResizeObserver | undefined;
  let frame = 0;
  let firstDraw = true;
  /** Whether zone `code` holds the deeper `of` (CPV codes: a parent's digits begin its children's). */
  const isAncestor = (code: string, of: string) => /^\d+$/.test(code) && of.startsWith(code) && of !== code;
  let widthBefore = 0;
  let heightBefore = 0;

  function draw() {
    if (disposed || !svg.isConnected) return;
    const height = containerHeight() || fallbackHeight;
    svg.style.height = `${height}px`;
    const box = svg.getBoundingClientRect();
    const width = box.width || container.clientWidth || 960;
    if (width === widthBefore && height === heightBefore) return;
    widthBefore = width;
    heightBefore = height;
    const focusedCode = document.activeElement?.getAttribute("data-atlas-code");
    const focusedAction = document.activeElement?.getAttribute("data-atlas-action");
    hideTooltip(); hovered = null; focused = null; dismissed = null;
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.replaceChildren();
    const groups: AtlasItem[] = [];
    const tiles = squarify(data.map((node) => ({ value: node.value, node })), 0, 0, width, height);
    currentGroups = groups;
    // Motion (DESIGN.md "Charts in motion", the shared kit's classes): the page's first view fades the tiles in, in
    // layout order (largest first), over --slow with the kit's stagger; Reveal holds it until the atlas is in view.
    // Another scope (a drill, a search begun or cleared, all divisions), or a mostly different set of tiles, re-enters
    // quickly. The same scope with new numbers or order (a year, a sort, a refined search) fades in only the tiles that
    // changed, at once. Tiles never zoom or travel, and their labels never move. A redraw for a new size is instant.
    // Above 300 tiles to fade (a broad search), the drawing fades as one instead.
    const shapes = new Map(tiles.map((tile) => [String(tile.node.code), `${Math.round(tile.x)},${Math.round(tile.y)},${Math.round(tile.w)},${Math.round(tile.h)},${tile.node.value},${tile.node.name}`]));
    const before = memory.current;
    const kept = before ? [...shapes.keys()].filter((code) => before.tiles.has(code)).length : 0;
    const same = !!before && kept === shapes.size && kept === before.tiles.size && [...shapes].every(([code, shape]) => before.tiles.get(code) === shape);
    const mode: "first" | "enter" | "place" | "none" = !before?.played ? "first" : !firstDraw || same ? "none"
      : before.scope !== scope || kept < shapes.size / 2 ? "enter" : "place";
    const changed = (code: string) => mode === "first" || mode === "enter" || (mode === "place" && before?.tiles.get(code) !== shapes.get(code));
    const fading = mode === "none" ? 0 : tiles.filter((tile) => changed(String(tile.node.code))).length;
    // A level reached by going down or up (M-20) appears with its camera, not with an entrance of its own.
    const drilled = firstDraw && drill !== null;
    const entrance = drilled ? "" : mode === "first" ? "cm-fade" : fading ? "cm-in" : "";
    const whole = fading > 300;
    const plain = (target: Element, name: string) => target.addEventListener("animationend", () => target.classList.remove(name), { once: true });
    svg.style.removeProperty("--chart-cap");
    if (mode === "enter") svg.style.setProperty("--chart-cap", "120ms");
    if (whole) { svg.classList.add(entrance); plain(svg, entrance); }
    const record: AtlasMemory = { scope, tiles: shapes, played: drilled || mode !== "first" };
    memory.current = record;
    if (!record.played) svg.addEventListener("animationend", () => { record.played = true; }, { once: true });
    for (const [index, tile] of tiles.entries()) {
      const { node } = tile;
      const share = node.value / total * 100;
      const ink = node.ink;
      // The tile's group only holds its two controls: never a stop of its own in the Tab order (Chrome made it one).
      const group = el("g", { "data-atlas-tile": node.code, tabindex: "-1" });
      group.style.cssText = `transition:${motion.matches ? "none" : "opacity var(--fast) var(--ease)"}`;
      if (entrance && !whole && changed(String(node.code))) {
        group.classList.add(entrance);
        if (mode !== "place") group.style.setProperty("--i", String(mode === "enter" ? index / 2 : index));
        // Once played, the tile is plain again: hover dimming (inline opacity) is never held by a finished animation.
        plain(group, entrance);
      }
      const body = el("g", {
        role: "button", tabindex: "0", "data-atlas-code": node.code, "data-atlas-action": "explore",
        "aria-label": `${node.name}. ${actionFor(node)}.`,
      });
      body.style.cssText = "cursor:pointer;outline:none";
      group.append(body);
      // The invisible hit area follows the exact layout; painted rectangles
      // have a shared four-pixel gutter, without inflating small categories.
      body.append(el("rect", { x: tile.x, y: tile.y, width: tile.w, height: tile.h, fill: "transparent" }));
      const w = Math.max(0, tile.w - 4), h = Math.max(0, tile.h - 4);
      // Fill and ink are theme variables: a style, since SVG presentation attributes do not read var().
      const face = el("rect", { x: tile.x + 2, y: tile.y + 2, width: w, height: h, rx: Math.min(6, w / 2, h / 2) });
      face.style.fill = node.color;
      body.append(face);
      const outline = el("rect", { x: tile.x + 4, y: tile.y + 4, width: Math.max(0, w - 4), height: Math.max(0, h - 4), rx: 4, fill: "none", "stroke-width": 1.6, opacity: 0, "pointer-events": "none" });
      outline.style.stroke = ink;
      outline.style.transition = motion.matches ? "none" : "opacity var(--fast) var(--ease)";
      body.append(outline);
      const roomy = w >= 210 && h >= 150;
      const hasLabel = w >= 108 && h >= 67;
      if (hasLabel) {
        const compact = !roomy && (w < 165 || h < 115);
        const padding = roomy ? 20 : compact ? 8 : 14;
        const nameSize = roomy ? Math.min(23, Math.max(18, w / 18)) : compact ? 12 : 13;
        const nameLines = roomy ? 3 : Math.max(1, Math.min(2, Math.floor((h - 2 * padding) / (nameSize * 1.2))));
        const content = el("foreignObject", { x: tile.x + 2 + padding, y: tile.y + 2 + padding, width: Math.max(0, w - 2 * padding), height: Math.max(0, h - 2 * padding), "pointer-events": "none", "aria-hidden": "true" });
        const label = document.createElement("div");
        label.style.cssText = `display:flex;flex-direction:column;gap:${roomy ? 9 : 5}px;height:100%;overflow:hidden;color:${ink};font-family:inherit;line-height:1.35;text-align:left;box-sizing:border-box`;
        // Labels keep the full ink (no opacity): ≥ 4.5:1 on every fill, in both themes.
        if (roomy) {
          const code = document.createElement("span");
          code.textContent = node.isOther ? `${node.children?.length || ''} domenii grupate` : `CPV ${node.code}`;
          code.style.cssText = "font-size:11px;letter-spacing:1px;text-transform:uppercase;flex:none";
          label.append(code);
        }
        const name = document.createElement("strong");
        name.textContent = node.name;
        name.style.cssText = `font-size:${nameSize}px;line-height:${roomy ? 1.35 : 1.2};font-weight:500;letter-spacing:${roomy ? "-.45px" : "-.1px"};display:-webkit-box;-webkit-line-clamp:${nameLines};-webkit-box-orient:vertical;overflow:hidden;flex-shrink:0`;
        label.append(name);
        if (roomy || h >= 120 || (w >= 170 && h >= 94)) {
          const value = document.createElement("span");
          value.textContent = compactMoney(node.value);
          value.style.cssText = `font-size:${roomy ? 18 : 12}px;font-variant-numeric:tabular-nums;letter-spacing:-.25px;flex:none`;
          label.append(value);
        }
        if (roomy) {
          const foot = document.createElement("span");
          foot.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:auto;padding-top:12px;font-size:12px;flex:none";
          const amount = document.createElement("span");
          amount.textContent = `${percent.format(share)}%`;
          foot.style.paddingRight = "38px";
          foot.append(amount);
          label.append(foot);
        }
        content.append(label);
        body.append(content);
      }
      const item: AtlasItem = { group, body, outline, node, share, arrow: null, arrowFace: null };
      const activate = (event: Event, callback: (code: string) => void) => {
        event.preventDefault(); event.stopPropagation(); hideTooltip();
        if (actionFor(node) === "Explorează subdomeniile") atlasDown(svg, String(node.code));
        callback(String(node.code));
      };
      body.addEventListener("click", (event) => activate(event, onSelect));
      body.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          activate(event, onSelect);
        } else if (["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          const next = event.key === "Home" ? 0 : event.key === "End" ? groups.length - 1 : (index + (["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 1) + groups.length) % groups.length;
          groups[next]?.body.focus();
        }
      });
      // No ↗ on a zone (UX audit Z6-30): the whole zone goes down a level, a leaf opens its details; elsewhere on the
      // site ↗ is a link out, and the zone and its arrow were two targets on top of each other. Details open from
      // „Detalii despre domeniu” once a domain is chosen.
      group.addEventListener("pointerenter", (event) => {
        if (event.pointerType === "touch") return;
        hovered = item; dismissed = null; hoveredAction = (event.target instanceof Element ? event.target.closest("[data-atlas-action]")?.getAttribute("data-atlas-action") : null) ?? null;
        pointer = { x: event.clientX, y: event.clientY }; refreshInteraction();
      });
      group.addEventListener("pointermove", (event) => {
        if (event.pointerType === "touch") return;
        pointer = { x: event.clientX, y: event.clientY };
        const action = (event.target instanceof Element ? event.target.closest("[data-atlas-action]")?.getAttribute("data-atlas-action") : null) ?? null;
        if (hovered !== item || action !== hoveredAction) {
          hovered = item;
          hoveredAction = action;
          // Scrolling clears hover tracking without a pointerleave. Restore it
          // on movement, but retain Escape dismissal until a fresh tile entry.
          refreshInteraction();
        }
        if (!tooltip.hidden && hovered === item) positionTooltip(item, true);
      });
      group.addEventListener("pointerleave", () => { if (hovered === item) hovered = null; refreshInteraction(); });
      group.addEventListener("focusin", () => { focused = item; dismissed = null; refreshInteraction(); });
      group.addEventListener("focusout", (event) => {
        if (event.relatedTarget instanceof Node && group.contains(event.relatedTarget)) return;
        if (focused === item) focused = null;
        refreshInteraction();
      });
      groups.push(item);
      svg.append(group);
    }
    if (focusedCode) {
      const item = groups.find((item) => String(item.node.code) === focusedCode);
      (focusedAction === "details" && item?.arrow ? item.arrow : item?.body)?.focus();
    }
    if (drilled) atlasArrive(svg, isAncestor);
    firstDraw = false;
  }
  const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); };
  if (typeof ResizeObserver !== "undefined") {
    observer = new ResizeObserver(schedule);
    observer.observe(container);
  } else window.addEventListener("resize", schedule);
  draw();
  const cleanup = () => {
    disposed = true;
    cancelAnimationFrame(frame);
    observer?.disconnect();
    document.removeEventListener("keydown", dismissTooltip, true);
    window.removeEventListener("scroll", hideOnViewportChange, true);
    window.visualViewport?.removeEventListener("resize", hideOnViewportChange);
    hideTooltip(); tooltip.remove(); currentGroups = [];
    window.removeEventListener("resize", schedule);
    svg.remove();
  };
  return cleanup;
}
