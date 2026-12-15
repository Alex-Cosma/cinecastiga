"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { defaultDomainYear, domainSourceQuery, normalizeDomainCode, type DomainDataset, type DomainNode } from "@/lib/domains-shared";
import { formatEvidenceAmount } from "@/lib/ask/evidence";
import { countWords } from "@/lib/ask/answer-text";
import { encodeSpec } from "@/lib/ask/permalink";
import { domainContextSpec } from "@/lib/ask/site-links";
import EvidenceDrawer from "../intreaba/EvidenceDrawer";
import Term from "@/components/Term";
import InfoMark from "@/components/InfoMark";
import HowNote from "@/components/HowNote";
import { G, Ghost, rankWidth } from "@/components/ghost/Ghost";
import { FloatStatus } from "@/components/ghost/client";
import DomainAtlas, { atlasUp, type AtlasMemory } from "./DomainAtlas";
import DiscoverNav, { DiscoverNavGhost } from "@/components/discover/DiscoverNav";
import { DOMAIN_ALIASES as aliases } from "@/lib/cpv-aliases";
import { priceFactor, priceYearPending } from "@/lib/price-index";
import { useSumMode } from "@/components/sums/sum-engine";
import BothReadings from "@/components/discover/BothReadings";
import "./domains.css";

const number = new Intl.NumberFormat("ro-RO", { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat("ro-RO", { maximumFractionDigits: 2 });
const compact = (value: number) => value >= 1e9 ? `${decimal.format(value / 1e9)} mld.` : value >= 1e6 ? `${decimal.format(value / 1e6)} mil.` : number.format(value);
const fold = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ţ/g, "t").replace(/ş/g, "s").toLowerCase().trim();
const percentage = (value: number, total: number) => value > 0 && total > 0 && value / total < .001 ? "<0,1" : (total ? value / total * 100 : 0).toLocaleString("ro-RO", { maximumFractionDigits: 1 });
/* Category colours are theme variables (domains.css, light and dark values); the deep fills take the light ink. */
const CATEGORY_CODES = new Set(["45", "33", "34", "90", "09", "71", "79", "50", "other"]);
const DEEP_FILLS = new Set(["var(--dm-c-45)", "var(--dm-p-0)"]);
const colorOf = (code: string, i: number) => CATEGORY_CODES.has(code) ? `var(--dm-c-${code})` : `var(--dm-p-${i % 5})`;
const inkOf = (color: string) => DEEP_FILLS.has(color) ? "var(--dm-ink-on-deep)" : "var(--dm-ink-on-pale)";
const label = (node: DomainNode) => node.nodeKind === "remainder" ? "Celelalte domenii" : aliases[node.code] || node.name;
const paths: Record<string, string> = {
  arrow:"M5 12h14m-5-5 5 5-5 5", up:"M7 17 17 7M7 7h10v10", search:"m21 21-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0", close:"m6 6 12 12M6 18 18 6", chevron:"m9 5 7 7-7 7", back:"m14 6-6 6 6 6", globe:"M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M3 12h18M12 3c4 4 4 14 0 18-4-4-4-14 0-18", calendar:"M8 2v4m8-4v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14H3V6a2 2 0 0 1 2-2", grid:"M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z", building:"M4 21V9l8-6 8 6v12M2 21h20M9 21v-7h6v7M8 9h1m6 0h1", medical:"M9 3h6v6h6v6h-6v6H9v-6H3V9h6V3", truck:"M2 6h12v11H2zM14 10h4l4 4v3h-8M8 17a2 2 0 1 1-4 0m16 0a2 2 0 1 1-4 0", leaf:"M20 3c0 12-3 17-10 17a7 7 0 0 1-7-7C3 6 8 3 20 3M5 19 15 9", bolt:"m13 2-9 12h7l-1 8 10-12h-7l1-8", ruler:"m3 17 14-14 4 4L7 21l-4-4M14 6l3 3m-6 0 3 3m-6 0 3 3", briefcase:"M8 6V3h8v3M3 7h18v14H3V7m0 7c6 3 12 3 18 0M10 12h4", wrench:"M20 4a6 6 0 0 1-8 8l-8 8-3-3 8-8a6 6 0 0 1 8-8l-4 4 3 3 4-4", chart:"M4 3v18h17M8 16v-5m5 5V7m5 9V4", users:"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0m4-4a4 4 0 0 1 0 8m1 4a4 4 0 0 1 4 4v2",
};
function Icon({ name, size = 20 }: { name: string; size?: number }) { return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name] || paths.grid} /></svg>; }
const categoryIcon = (code: string) => ({ "45":"building", "33":"medical", "34":"truck", "90":"leaf", "09":"bolt", "71":"ruler", "79":"briefcase", "50":"wrench" }[code.slice(0, 2)] || "grid");

interface Route { code: string; view: "browse" | "details"; query: string; sort: "value" | "name"; all: boolean; from: string }
interface ReturnScope { route: Route; scrollY: number; year: number }
interface Position { kind: "atlas" | "heading" | "restore" | "none"; canvasTop?: number; scrollY?: number }
const emptyRoute = (): Route => ({ code: "", view: "browse", query: "", sort: "value", all: false, from: "" });
function indexDataset(data: DomainDataset) {
  const nodes = new Map<string, DomainNode>(), parents = new Map<string, string>(), nodeColors = new Map<string, string>();
  function visit(items: DomainNode[], parent = "") { items.forEach((node, i) => { nodes.set(node.code, node); parents.set(node.code, parent); nodeColors.set(node.code, colorOf(node.code, i)); visit(node.children ?? [], node.code); }); }
  visit(data.categories);
  return { nodes, parents, colors: nodeColors, divisions: data.categories.flatMap(node => node.nodeKind === "remainder" ? node.children ?? [] : [node]) };
}
function resolveCode(raw: string, nodes: Map<string, DomainNode>) {
  const code = normalizeDomainCode(raw);
  if (nodes.has(code)) return code;
  const full = /^\d{8}-\d$/.test(raw) ? raw.slice(0, 8) : "";
  return full && nodes.has(full) ? full : "";
}
function normalizeRoute(route: Route, index: ReturnType<typeof indexDataset>): Route {
  const code = resolveCode(route.code, index.nodes), node = index.nodes.get(code);
  return { ...route, code, view: code && (route.view === "details" || node?.isLeaf) ? "details" : "browse", from: resolveCode(route.from, index.nodes) };
}
function readRoute(): Route {
  const params = new URLSearchParams(window.location.search);
  return { code: params.get("code") ?? "", view: params.get("view") === "details" ? "details" : "browse", query: (params.get("q") ?? "").slice(0, 200), sort: params.get("sort") === "name" ? "name" : "value", all: params.get("all") === "1", from: params.get("from") ?? "" };
}
function routeUrl(route: Route, year: number) {
  const url = new URL(window.location.href);
  for (const key of ["code", "view", "q", "sort", "all", "from"]) url.searchParams.delete(key);
  url.searchParams.set("year", String(year));
  if (route.code) url.searchParams.set("code", route.code);
  if (route.code && route.view === "details") { url.searchParams.set("view", "details"); if (route.from) url.searchParams.set("from", route.from); }
  if (route.query) url.searchParams.set("q", route.query);
  if (route.sort === "name") url.searchParams.set("sort", "name");
  if (route.all) url.searchParams.set("all", "1");
  return url;
}
function disjoint(nodes: DomainNode[], parents: Map<string, string>) {
  const codes = new Set(nodes.map(node => node.code));
  return nodes.filter(node => { let parent = parents.get(node.code); while (parent) { if (codes.has(parent)) return false; parent = parents.get(parent); } return true; });
}
function searchNodes(index: ReturnType<typeof indexDataset>, current: DomainNode | undefined, query: string, all: boolean) {
  if (!query.trim()) return current ? [...current.children ?? []] : [...all ? index.divisions : index.divisions.length <= 8 ? index.divisions : [...index.nodes.values()].filter(node => !index.parents.get(node.code))];
  const available: DomainNode[] = [];
  function descend(nodes: DomainNode[]) { for (const node of nodes) { if (node.nodeKind !== "remainder") available.push(node); descend(node.children ?? []); } }
  descend(current?.children ?? index.divisions);
  const term = fold(query), numeric = /^(\d{2,8})(?:-\d)?$/.exec(term);
  if (numeric) {
    const code = numeric[1]!, exact = available.filter(node => node.code === code);
    if (exact.length) return exact;
    const descendants = available.filter(node => node.code.startsWith(code));
    if (descendants.length) return disjoint(descendants, index.parents);
    return available.filter(node => code.startsWith(node.code)).sort((a, b) => b.code.length - a.code.length).slice(0, 1);
  }
  const words = term.split(/\s+/).filter(Boolean);
  const matches = (text: string) => {
    const normalized = fold(text), tokens = new Set(normalized.split(/[^\p{L}\p{N}-]+/u).filter(Boolean));
    return words.every(word => word.length <= 2 ? tokens.has(word) : normalized.includes(word));
  };
  // A broad navigation alias must not hide precise catalogue matches below it.
  // For example, “spații verzi” has its own maintenance and landscaping codes.
  const official = available.filter(node => matches(`${node.name} ${node.officialName} ${node.code}`));
  // Deep numeric groups borrow a catalogue label from a reference code.
  // Prefer that recorded code over an artificial 5–7 digit grouping; retain
  // the four-digit entry groups used to navigate the atlas.
  const catalogue = official.filter(node => node.nodeKind !== "prefix" || node.code.length === 4);
  return disjoint(catalogue.length ? catalogue : official.length ? official : available.filter(node => matches(label(node))), index.parents);
}

export default function DomainExplorer({ initialData, initialCode = "", initialView = "browse", initialNotice = "" }: { initialData: DomainDataset; initialCode?: string; initialView?: string; initialNotice?: string }) {
  const [data, setData] = useState(initialData);
  const index = useMemo(() => indexDataset(data), [data]);
  const [route, setRoute] = useState<Route>(() => normalizeRoute({ ...emptyRoute(), code: initialCode, view: initialView === "details" ? "details" : "browse" }, indexDataset(initialData)));
  const [requestedYear, setRequestedYear] = useState(initialData.year), [loading, setLoading] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState(initialNotice);
  const [evidence, setEvidence] = useState<(ReturnType<typeof domainSourceQuery> & { title: string }) | null>(null);
  const latest = useRef({ data, route, index }); latest.current = { data, route, index };
  const request = useRef<AbortController | null>(null), lastBrowse = useRef<ReturnScope | null>(null), position = useRef<Position | null>(null);
  const search = useRef<HTMLInputElement>(null), canvas = useRef<HTMLDivElement>(null);
  // The atlas's last drawing, kept while a leaf's details replace it: coming back re-enters quickly, not as a first view.
  const atlasMemory = useRef<AtlasMemory | null>(null);
  const loadRef = useRef<(year: number, restore?: boolean, target?: Route, scrollY?: number) => void>(() => {});
  const failedLoad = useRef<{ year: number; restore: boolean; target: Route; scrollY: number } | null>(null);
  // Sums as in SEAP or adjusted for inflation (lib/sum-mode.ts; owner, 10 December 2026). The atlas holds one year, so
  // every sum of it takes that year's factor (`price`): the shares and the order stay. Turning the adjustment must not
  // move the page: nothing is added, and each figure outside the atlas is laid out in both readings (BothReadings), the
  // adjusted one written to the ban as SEAP's is. A year in progress stays as it is, said only in a figure's tip.
  const adjusted = useSumMode() === "ajustat", price = priceFactor(data.year), factor = adjusted ? price : 1;
  const realSum = (exact: string, value: number) => price === 1 ? formatEvidenceAmount(exact) : formatEvidenceAmount((value * price).toFixed(2));
  const kept = adjusted && priceYearPending(data.year) ? `${data.year} · neajustat` : "";
  const tipSum = (exact: string, value: number) => `${adjusted ? realSum(exact, value) : formatEvidenceAmount(exact)}${kept ? ` · ${kept}` : ""}`;
  const selected = index.nodes.get(route.code), details = route.view === "details" && !!selected, blocked = loading || !!error;
  const nodes = useMemo(() => searchNodes(index, selected, route.query, route.all).sort(route.sort === "name" ? (a, b) => label(a).localeCompare(label(b), "ro") : (a, b) => Number(a.nodeKind === "remainder") - Number(b.nodeKind === "remainder") || b.value - a.value), [index, selected, route.query, route.all, route.sort]);
  const shownTotal = route.query.trim() ? nodes.reduce((sum, node) => sum + node.value, 0) : selected?.value ?? data.total;
  const ancestors: DomainNode[] = [];
  let ancestor = selected;
  while (ancestor && ancestors.length < 16) { ancestors.unshift(ancestor); ancestor = index.nodes.get(index.parents.get(ancestor.code) ?? ""); }
  // Esențial (lib/view-mode.ts) hides the atlas's search, the year and the sort while they are at their default; a link
  // that sets one shows it, so the reader sees the atlas is narrowed and can undo it (owner, 18 November 2026). The
  // search, once shown, stays: clearing the field to type another word does not take the field away.
  const [searchKept, setSearchKept] = useState(false);
  useEffect(() => { if (route.query) setSearchKept(true); }, [route.query]);
  const searchShown = searchKept || !!route.query, defaultYear = defaultDomainYear(data.years);
  const yearShown = requestedYear !== defaultYear || data.year !== defaultYear, sortShown = route.sort !== "value";
  const completUnless = (shown: boolean) => shown ? undefined : "complet";

  function writeHistory(next: Route, year: number, replace = false) {
    // Next copies its own router markers. Passing them ourselves would skip
    // its URL synchronization for native pushState/replaceState navigation.
    if (!replace) window.history.replaceState({ domains: { scrollY: window.scrollY, returnTo: lastBrowse.current } }, "");
    const state = { domains: { scrollY: replace ? window.scrollY : 0, returnTo: lastBrowse.current } };
    window.history[replace ? "replaceState" : "pushState"](state, "", routeUrl(next, year));
  }
  function navigate(patch: Partial<Route>, focus: Position["kind"] = "atlas", restoreY?: number) {
    if (blocked) return;
    const next = normalizeRoute({ ...route, ...patch }, index);
    position.current = { kind: focus, ...(focus === "atlas" && !details && canvas.current ? { canvasTop: canvas.current.getBoundingClientRect().top } : {}), ...(restoreY !== undefined ? { scrollY: restoreY } : {}) };
    setEvidence(null); setNotice(""); writeHistory(next, data.year); setRoute(next);
  }
  function browse(code: string) {
    const node = index.nodes.get(code); if (node?.isLeaf) { openDetails(code); return; }
    // Up the atlas's path (UX audit M-20): the atlas comes back out of the zone it was showing.
    if (!details && route.code && code !== route.code && ancestorsOf(route.code).includes(code)) atlasUp(route.code);
    navigate({ code, view: "browse", query: "", all: false });
  }
  /** The zones above `code`, the atlas's root ("") first. */
  function ancestorsOf(code: string): string[] { const up: string[] = [""]; for (let c = index.parents.get(code); c; c = index.parents.get(c)) up.push(c); return up; }
  function openDetails(code: string) {
    if (blocked || !index.nodes.has(code)) return;
    if (!details) lastBrowse.current = { route: { ...route }, scrollY: window.scrollY, year: data.year };
    else lastBrowse.current = { route: { ...route, view: "browse", query: "" }, scrollY: window.scrollY, year: data.year };
    navigate({ code, view: "details", from: route.code, query: "", all: false }, "heading");
  }
  /** Back from a domain's details to an atlas: where the reader was, when that was this domain's (or no domain is asked). */
  function returnToAtlas(code?: string) {
    const previous = lastBrowse.current;
    if (previous && previous.year === data.year && (code === undefined || previous.route.code === code)) navigate({ ...previous.route, view: "browse" }, "restore", previous.scrollY);
    else browse(code ?? (route.from || index.parents.get(route.code) || ""));
  }
  function updateSearch(query: string) {
    const next = { ...route, query: query.slice(0, 200) }; setRoute(next); writeHistory(next, data.year, true);
  }
  function quickSearch(query: string) {
    const next = { ...emptyRoute(), query, sort: route.sort }; setRoute(next); writeHistory(next, data.year, true); search.current?.focus({ preventScroll: true });
  }
  function sources(node?: DomainNode) { if (!blocked) setEvidence({ ...domainSourceQuery(data.year, node), title: `${node ? label(node) : "Toate domeniile"} · ${data.year}` }); }
  function viewSources() {
    if (blocked) return;
    if (!route.query.trim()) { sources(selected); return; }
    if (nodes.length > 100) return;
    const source = domainSourceQuery(data.year);
    setEvidence({ ...source, scope: { cpvPrefixes: nodes.map(node => node.code) }, title: `Rezultate pentru „${route.query}” · ${data.year}` });
  }

  async function loadYear(year: number, restore = false, target = latest.current.route, scrollY = 0) {
    request.current?.abort(); failedLoad.current = null; setEvidence(null); setRequestedYear(year); setError(""); setNotice("");
    if (year === latest.current.data.year) {
      setLoading(false); const next = normalizeRoute(target, latest.current.index);
      if (restore) {
        position.current = { kind: "restore", scrollY };
        window.history.replaceState({ domains: { scrollY, returnTo: lastBrowse.current } }, "", routeUrl(next, year));
        setRoute(next);
      }
      return;
    }
    const controller = new AbortController(); request.current = controller; setLoading(true);
    try {
      const response = await fetch(`/api/domains?year=${year}`, { signal: controller.signal });
      const result = await response.json() as DomainDataset & { error?: string };
      if (!response.ok || result.error || !Array.isArray(result.categories) || result.year !== year) throw new Error(result.error || "Nu am putut încărca domeniile pentru anul ales.");
      if (controller.signal.aborted) return;
      const nextIndex = indexDataset(result), next = normalizeRoute(target, nextIndex);
      if (target.code && !next.code) setNotice(`Domeniul ales nu are înregistrări în ${year}. Sunt afișate toate domeniile acestui an.`);
      position.current = restore ? { kind: "restore", scrollY } : { kind: "atlas", ...(canvas.current ? { canvasTop: canvas.current.getBoundingClientRect().top } : {}) };
      if (!restore) writeHistory(next, year);
      else window.history.replaceState({ domains: { scrollY, returnTo: lastBrowse.current } }, "", routeUrl(next, year));
      setData(result); setRoute(next); setLoading(false);
    } catch (e) { if (!controller.signal.aborted) { failedLoad.current = { year, restore, target, scrollY }; setError(e instanceof Error ? e.message : "Datele nu sunt disponibile momentan."); setLoading(false); } }
  }
  loadRef.current = (year, restore, target, scrollY) => { void loadYear(year, restore, target, scrollY); };
  useEffect(() => {
    const previousScroll = window.history.scrollRestoration; window.history.scrollRestoration = "manual";
    const restore = () => {
      const current = latest.current, params = new URLSearchParams(window.location.search), candidate = Number(params.get("year"));
      const year = current.data.years.includes(candidate) ? candidate : current.data.year;
      const saved = window.history.state?.domains;
      lastBrowse.current = saved?.returnTo ?? null;
      loadRef.current(year, true, readRoute(), typeof saved?.scrollY === "number" ? saved.scrollY : 0);
    };
    const saved = window.history.state?.domains;
    lastBrowse.current = saved?.returnTo ?? null;
    const rawRoute = readRoute(), requested = Number(new URLSearchParams(window.location.search).get("year"));
    const year = latest.current.data.years.includes(requested) ? requested : initialData.year;
    const scrollY = typeof saved?.scrollY === "number" ? saved.scrollY : window.scrollY;
    // Cached server props can belong to a previous year on browser Back.
    // Keep the raw code until the requested year's hierarchy is available.
    loadRef.current(year, true, rawRoute, scrollY);
    // A year without data opened the default one: its note stays on screen (the load above clears notes).
    if (initialNotice) setNotice(initialNotice);
    window.addEventListener("popstate", restore);
    return () => { window.removeEventListener("popstate", restore); window.history.scrollRestoration = previousScroll; request.current?.abort(); };
  }, []);
  useLayoutEffect(() => {
    const pending = position.current; if (!pending) return; position.current = null;
    if (pending.kind === "restore") window.scrollTo({ top: pending.scrollY ?? 0, behavior: "instant" });
    else if (pending.kind === "heading") { document.getElementById("domain-detail-title")?.focus({ preventScroll: true }); window.scrollTo({ top: 0, behavior: "instant" }); }
    else if (pending.kind === "atlas") {
      // On a phone the atlas is a screen tall: after a tap the page goes to the crumb, the chosen domain's name and sum (Z6-12).
      const scope = document.querySelector<HTMLElement>(".dm-atlas-scope");
      if (route.code && scope && window.matchMedia("(max-width: 700px)").matches) {
        // The header is whole again after a scroll up (SiteNav): measure it whole, with what it folds away.
        const header = document.querySelector<HTMLElement>(".site-header");
        const whole = header ? header.getBoundingClientRect().bottom + (parseFloat(header.style.getPropertyValue("--site-header-fold")) || 0) : 0;
        window.scrollBy({ top: scope.getBoundingClientRect().top - Math.max(0, whole) - 8, behavior: "instant" });
      } else if (pending.canvasTop !== undefined && canvas.current) window.scrollBy({ top: canvas.current.getBoundingClientRect().top - pending.canvasTop, behavior: "instant" });
      else canvas.current?.scrollIntoView({ block: "center", behavior: "instant" });
      document.getElementById("domain-atlas-heading")?.focus({ preventScroll: true });
    }
  }, [route, data]);

  const currentYear = Number(new Intl.DateTimeFormat("en", { year: "numeric", timeZone: "Europe/Bucharest" }).format(new Date()));
  const methodText = <><span className="how-n">{data.scopeNote}</span><span className="how-n">{data.hierarchyNote}</span><span className="how-n">Denumirile scurte sunt etichete de navigare; denumirile CPV din catalog apar în informațiile fiecărei zone și în detalii. Valorile reprezintă înregistrări, nu plăți confirmate.</span>{data.year === currentYear && <span className="how-n">Anul {data.year} este în curs. Datele acoperă înregistrările disponibile, nu un an calendaristic încheiat.</span>}<span className="how-n">Agregare generată la {new Date(data.generatedAt).toLocaleString("ro-RO", { timeZone: "Europe/Bucharest" })}, ora României.</span><span className="how-n"><Link href="/metodologie">Citește metodologia <Icon name="arrow" size={13} /></Link></span></>;
  const scopeChips = <div className="dm-scope-chips" data-only={completUnless(yearShown)}><span className="dm-scope-static"><Icon name="globe" size={15} />Toată România</span><label className="dm-scope-chip"><Icon name="calendar" size={15} /><span className="dm-sr-only">Anul achizițiilor</span><select value={requestedYear} onChange={event => { void loadYear(Number(event.target.value)); }} aria-label="Anul achizițiilor">{data.years.map(year => <option key={year} value={year}>{year}{year === currentYear ? " · în curs" : ""}</option>)}</select></label></div>;
  const atlasNodes = useMemo(() => nodes.map(node => {
    const tile = { ...node, name: label(node), color: index.colors.get(node.code)!, ink: inkOf(index.colors.get(node.code)!), isOther: node.nodeKind === "remainder" };
    if (factor === 1) return kept ? { ...tile, valueNote: kept } : tile;
    // Adjusted: the tile's sum by the year's factor, and no exact SEAP sum to show for it.
    const { valueExact: _seap, ...rest } = tile;
    return { ...rest, value: node.value * factor };
  }), [nodes, index.colors, factor, kept]);
  const selectedParent = selected ? index.nodes.get(index.parents.get(selected.code) ?? "") : undefined;
  const contextual = selected?.code.length === 2 && selected.nodeKind !== "remainder" ? (block: "table" | "timeseries", dim?: "supplier" | "authority") =>
    `/intreaba?spec=${encodeURIComponent(encodeSpec(domainContextSpec(block, selected.code, data.year, dim)))}` : null;

  return <div className="domains-page">
    <span className="dm-sr-only" role="status">{loading ? "" : `${selected ? label(selected) : "Toate domeniile"}, ${data.year}. ${countWords(nodes.length, "categorie", "categorii")} în această vedere.`}</span>
    {loading && <FloatStatus>Pregătim atlasul pentru {requestedYear}…</FloatStatus>}
    <DiscoverNav current="domenii" />
    {details && selected ? <>
      <nav className="dm-breadcrumbs" aria-label="Poziția în domenii">{/* One way back (UX audit Z6-12): the crumb; its last step, the domain itself, opens its atlas where it was left (a leaf has none). */}<button type="button" onClick={() => browse("")} disabled={blocked}>Toate domeniile</button>{ancestors.map((node, i) => <span className="dm-crumb" key={node.code}><Icon name="chevron" size={10} />{i === ancestors.length - 1 && node.isLeaf ? <span aria-current="page">{label(node)}</span> : <button type="button" disabled={blocked} aria-current={i === ancestors.length - 1 ? "page" : undefined} onClick={() => i === ancestors.length - 1 ? returnToAtlas(node.code) : browse(node.code)}>{label(node)}</button>}</span>)}</nav>
      <section className="dm-detail-hero"><div><div className="dm-detail-title-line"><span className="dm-detail-icon" style={{ "--category-color": index.colors.get(selected.code), "--category-ink": inkOf(index.colors.get(selected.code) ?? "") } as CSSProperties}><Icon name={categoryIcon(selected.code)} size={29} /></span><div><p className="dm-eyebrow">{selected.nodeKind === "remainder" ? "DOMENII GRUPATE" : `CPV ${selected.cpvFullCode || selected.code}`} · {data.year}</p><h1 id="domain-detail-title" tabIndex={-1}>{label(selected)}</h1></div></div><p className="dm-official-name">{selected.nodeKind === "remainder" ? `${selected.children?.length ?? 0} diviziuni CPV, păstrate integral în total.` : selected.officialName}</p></div><div className="dm-detail-actions"><button type="button" className="dm-button" disabled={blocked} onClick={() => sources(selected)}>Vezi înregistrările <Icon name="arrow" size={15} /></button></div></section>
      <div className="dm-detail-period" data-only={completUnless(yearShown)}>{scopeChips}</div>
      <div className={`dm-stats-row${loading ? " g-stale" : ""}`}><div className="dm-stat"><span className="dm-stat-label">Valoare înregistrată</span><strong className="dm-stat-value" title={tipSum(selected.valueExact, selected.value)}><BothReadings inline nominal={`${compact(selected.value)} lei`} real={`${compact(selected.value * price)} lei`} /></strong><span className="dm-stat-foot"><BothReadings nominal={formatEvidenceAmount(selected.valueExact)} real={realSum(selected.valueExact, selected.value)} /></span></div><div className="dm-stat"><span className="dm-stat-label">Înregistrări în selecție <InfoMark title="Ce se numără" text="Înregistrările cu cod CPV: achiziții directe și contracte atribuite, fiecare o singură dată." /></span><strong className="dm-stat-value">{number.format(selected.count)}</strong></div><div className="dm-stat dm-stat-share" data-only="complet"><span className="dm-stat-label">Pondere în {selectedParent ? label(selectedParent).toLocaleLowerCase("ro") : "totalul național"}</span><strong className="dm-stat-value">{percentage(selected.value, selectedParent?.value ?? data.total)}%</strong></div></div>
    </> : <>
      <section className="dm-hero"><div>{/* where the page is: said by the local row above (Z6-08), no eyebrow repeating it */}<h1>Ce cumpără <br /><em>instituțiile publice?</em></h1></div><aside className={`dm-hero-context${loading ? " g-stale" : ""}`}><p className="dm-eyebrow">VALOARE ÎNREGISTRATĂ · {data.year}</p><div className="dm-national-value" title={tipSum(data.totalExact, data.total)}><BothReadings inline nominal={<>{compact(data.total)} <span>lei</span></>} real={<>{compact(data.total * price)} <span>lei</span></>} /></div><p className="dm-context-note"><strong>{countWords(data.count, "înregistrare", "înregistrări")}</strong> <InfoMark title="Ce se numără" text="Înregistrările cu cod CPV: achiziții directe și contracte atribuite, fiecare o singură dată." /></p><button type="button" className="dm-tiny-link" disabled={blocked} onClick={() => sources()}>Vezi înregistrările <Icon name="arrow" size={12} /></button></aside></section>
      <div className="dm-search-row" data-only={completUnless(searchShown || yearShown)}><label className="dm-search-box" data-only={completUnless(searchShown)}><Icon name="search" /><input ref={search} type="search" value={route.query} disabled={blocked} maxLength={200} placeholder={selected ? `Caută în ${label(selected)}…` : "Caută un domeniu sau un cod CPV…"} aria-label="Caută un domeniu sau cod CPV" autoComplete="off" onChange={event => updateSearch(event.target.value)} />{route.query && <button type="button" className="dm-clear-search" aria-label="Șterge căutarea" disabled={blocked} onClick={() => { updateSearch(""); search.current?.focus(); }}><Icon name="close" size={15} /></button>}</label>{scopeChips}</div>
      <div className="dm-quick-search" data-only="complet"><span>Încearcă</span>{["Construcții", "Medical", "Servicii IT", "Spații verzi"].map(query => <button key={query} type="button" disabled={blocked} onClick={() => quickSearch(query)}>{query}</button>)}</div>
    </>}
    {notice && <p className="dm-notice" role="status">{notice}</p>}
    <section className={`dm-listing${loading ? " g-stale" : ""}`} aria-label="Atlasul domeniilor" aria-busy={loading || undefined}>
      <div className="dm-atlas-scope"><div className="dm-atlas-path">{!details && (selected || route.query) && <nav aria-label="Traseul din atlas"><button type="button" disabled={blocked} onClick={() => browse("")}>Toate domeniile</button>{ancestors.map((node, i) => <span className="dm-crumb" key={node.code}><Icon name="chevron" size={11} />{i === ancestors.length - 1 ? <span aria-current="page">{label(node)}</span> : <button type="button" disabled={blocked} onClick={() => browse(node.code)}>{label(node)}</button>}</span>)}</nav>}</div>{!details && <div className="dm-atlas-summary"><div><h2 id="domain-atlas-heading" tabIndex={-1}>{route.query ? `Rezultate pentru „${route.query}”` : selected ? label(selected) : "Toate domeniile"}</h2>{(selected || route.query) && (() => {
        const records = countWords(route.query ? nodes.reduce((sum, node) => sum + node.count, 0) : selected?.count ?? data.count, "înregistrare", "înregistrări");
        return <BothReadings as="div" part="div" nominal={<p>{compact(shownTotal)} lei <span>·</span>{records}</p>} real={<p>{compact(shownTotal * price)} lei <span>·</span>{records}</p>} />;
      })()}</div>{route.query.trim() && nodes.length > 100 ? <span className="dm-source-hint">Surse pe fiecare categorie: alege-o și deschide-i detaliile.</span> : selected && !details && !route.query.trim() ? <button type="button" className="dm-button dm-secondary" disabled={blocked} onClick={() => openDetails(selected.code)}>Detalii despre domeniu <Icon name="arrow" size={15} /></button> : (selected || route.query.trim()) && <button type="button" className="dm-text-link" disabled={blocked} onClick={viewSources}>Vezi înregistrările <Icon name="arrow" size={14} /></button>}</div>}</div>
      <div className="dm-section-heading" data-only={completUnless(details || sortShown)}><div className="dm-section-title" data-only={completUnless(details)}><h2>{route.query ? "Categorii fără suprapunere" : selected ? selected.isLeaf ? "Ultimul nivel al clasificării" : "Intră într-un subdomeniu" : "Domenii"}</h2><span className="dm-count" data-only="complet">{nodes.length}</span></div>{!selected?.isLeaf && <label className="dm-sort-control" data-only={completUnless(sortShown)}><span>Ordonează</span><select aria-label="Ordonează domeniile" disabled={blocked} value={route.sort} onChange={event => { const next = { ...route, sort: event.target.value as Route["sort"] }; setRoute(next); writeHistory(next, data.year, true); }}><option value="value">După valoare</option><option value="name">Alfabetic</option></select></label>}</div>
      <div className="dm-content-frame">
        <div className={`dm-frame-content${error ? " dm-frame-off" : ""}`} inert={blocked} aria-hidden={error ? true : undefined}>
          {selected?.isLeaf && details ? <div className="dm-leaf-note"><button type="button" className="dm-button dm-secondary" onClick={() => sources(selected)}>Deschide sursele <Icon name="arrow" size={15} /></button></div> : <div className="dm-atlas-layout" ref={canvas}>{nodes.length > 0 && <SharesBar nodes={nodes} total={shownTotal} color={(code) => index.colors.get(code) ?? "var(--line2)"} />}<div className="dm-atlas-stage"><DomainAtlas nodes={atlasNodes} onExplore={browse} onDetails={openDetails} shareLabel={route.query ? "din rezultatele căutării" : "din selecție"}
            scope={`${route.code}|${route.all ? "all" : ""}|${route.query.trim() ? "search" : ""}`} memory={atlasMemory} />{!nodes.length && <div className="dm-empty"><h3>Niciun domeniu găsit</h3><p>Încearcă un cuvânt mai simplu sau un cod CPV.</p>{route.query && <button type="button" className="dm-button dm-secondary" onClick={() => updateSearch("")}>Resetează căutarea</button>}</div>}</div><aside className="dm-atlas-side"><p className="dm-eyebrow dm-side-head">DOMENIILE DIN ACEASTĂ VEDERE<Term id="atlas-navigare" tip /></p><div className="dm-atlas-list">{nodes.map((node, i) => <div className="dm-atlas-list-row" key={node.code} data-only={i >= 10 && !sortShown ? "complet" : undefined}><button type="button" onClick={() => browse(node.code)} aria-label={`${node.isLeaf ? "Vezi detaliile" : "Explorează subdomeniile"}: ${label(node)}`}><i style={{ background: index.colors.get(node.code) }} /><span className="dm-list-name">{label(node)}</span><span className="dm-list-percent">{percentage(node.value, shownTotal)}%</span><span className="dm-list-go" aria-hidden="true">›</span></button></div>)}</div></aside></div>}
        </div>
        {error && <div className="dm-error-cover" role="alert"><Icon name="search" size={28} /><h3>Datele pentru {requestedYear} nu au putut fi încărcate.</h3><p>{error}</p><button type="button" className="dm-button" onClick={() => { const retry = failedLoad.current; if (retry) void loadYear(retry.year, retry.restore, retry.target, retry.scrollY); else void loadYear(requestedYear); }}>Reîncearcă <Icon name="arrow" size={15} /></button><button type="button" className="dm-text-link" onClick={() => { request.current?.abort(); setError(""); setRequestedYear(data.year); writeHistory(route, data.year, true); }}>Revino la {data.year}</button></div>}
      </div>
      {!selected?.isLeaf && <div className="dm-caption" data-only="complet">{/* The method note behind an "i" (owner, 17 November 2026; before: a sentence under the map). */}<span>{route.query ? <InfoMark title="Cum se numără" text="Ponderi calculate între rezultatele căutării. Un domeniu și subdomeniile lui nu sunt numărate împreună." /> : selected ? <InfoMark title="Cum se numără" text="Codurile generale au înregistrările lor, separate de subdomenii. Fiecare rând este numărat o singură dată." /> : !route.all && data.categoryCount > 8 ? <InfoMark title="Cum se numără" text={`Primele 8 domenii, celelalte ${data.categoryCount - 8} grupate. Fiecare înregistrare e numărată o singură dată.`} /> : null}</span>{!selected && !route.all && !route.query && data.categoryCount > 8 ? <button type="button" disabled={blocked} onClick={() => navigate({ all: true }, "atlas")}>Toate cele {data.categoryCount} <Icon name="arrow" size={11} /></button> : <Term tip hold="line" className="dm-about" title={METHOD_TITLE} text={methodText}>Despre date</Term>}</div>}
    </section>
    {details && contextual && <section className="dm-question-strip"><p><strong>Următoarea întrebare:</strong></p><Link href={contextual("table", "supplier")}><Icon name="users" size={17} />Cine câștigă? <Icon name="arrow" size={14} /></Link><Link href={contextual("table", "authority")} data-only="complet"><Icon name="building" size={17} />Cine cumpără? <Icon name="arrow" size={14} /></Link><Link href={contextual("timeseries")} data-only="complet"><Icon name="chart" size={17} />Valoarea în timp <Icon name="arrow" size={14} /></Link></section>}
    {!(details && contextual) && <p className="dm-next-step"><Link href={contextual ? contextual("table", "supplier") : "/intreaba"}>Construiește o întrebare <Icon name="arrow" size={18} /></Link></p>}
    {/* The method note floats over the page (owner, 20 November 2026; before: a fold that pushed it down); „Despre date” by the map opens the same box. */}
    <HowNote title={METHOD_TITLE} only="complet" className="dm-method">{methodText}</HowNote>
    {evidence && <EvidenceDrawer key={JSON.stringify({ spec: evidence.spec, scope: evidence.scope })} spec={evidence.spec} scope={evidence.scope} title={evidence.title} onClose={() => setEvidence(null)} />}
  </div>;
}

/**
 * On a phone, in place of the atlas (UX audit Z6-32): one bar of the shares, the five largest domains in their colours
 * (the list's dots) and the rest in one grey piece; the list under it is the control. A picture, its shares in words.
 */
function SharesBar({ nodes, total, color }: { nodes: readonly DomainNode[]; total: number; color: (code: string) => string }) {
  // „Celelalte domenii” (the grouped remainder) is part of the grey piece, as the rest.
  const sorted = [...nodes].sort((a, b) => b.value - a.value), named = sorted.filter((n) => n.nodeKind !== "remainder");
  const top = named.slice(0, 5), rest = sorted.filter((n) => !top.includes(n)).reduce((sum, n) => sum + n.value, 0);
  const whole = total > 0 ? total : sorted.reduce((sum, n) => sum + n.value, 0) || 1;
  const words = [...top.map((n) => `${label(n)} ${percentage(n.value, whole)}%`), ...(rest > 0 ? [`celelalte ${percentage(rest, whole)}%`] : [])].join(", ");
  return <figure className="dm-sharebar">
    <div className="dm-sharebar-bar" role="img" aria-label={`Ponderea domeniilor: ${words}`}>
      {top.map((n) => <i key={n.code} style={{ flexGrow: n.value, background: color(n.code) }} />)}{rest > 0 && <i className="rest" style={{ flexGrow: rest }} />}
    </div>
  </figure>;
}

const METHOD_TITLE = "Despre datele și clasificarea din acest atlas";

/* The atlas's ghost: nine tiles of a fixed decorative treemap in the real atlas box (not data), 4 px gutters. */
const ATLAS_GHOST = [[0, 0, 422, 475], [422, 0, 288, 266], [422, 266, 288, 209], [710, 0, 250, 161], [710, 161, 250, 114], [710, 275, 125, 105], [835, 275, 125, 105], [710, 380, 125, 95], [835, 380, 125, 95]] as const;

/**
 * The page's ghost while the dataset is prepared (loading.tsx; prod waits 4–20 s): the loaded browse view's own blocks
 * and classes, the fixed words real, the numbers as lines, the atlas as tiles and its side list with the default nine
 * rows. Nothing in it can be focused or clicked (inert); its one status is the ghost's.
 */
export function DomainsGhost() {
  return <Ghost className="domains-page" name="domenii" label="Se încarcă domeniile de achiziții…" wait="suspense">
    <div inert>
      <DiscoverNavGhost current="domenii" />
      <section className="dm-hero"><div><h1>Ce cumpără <br /><em>instituțiile publice?</em></h1></div>
        <aside className="dm-hero-context"><p className="dm-eyebrow">VALOARE ÎNREGISTRATĂ · <G.Line inline w="4ch" /></p><div className="dm-national-value"><G.Line inline w="5.6em" />{"\u200b"}</div><p className="dm-context-note"><G.Line inline w="11em" />{"\u200b"}</p><button type="button" className="dm-tiny-link">Vezi înregistrările <Icon name="arrow" size={12} /></button></aside></section>
      <div className="dm-search-row" data-only="complet"><label className="dm-search-box"><Icon name="search" /><input type="search" placeholder="Caută un domeniu sau un cod CPV…" aria-label="Caută un domeniu sau cod CPV" readOnly /></label>
        <div className="dm-scope-chips"><span className="dm-scope-static"><Icon name="globe" size={15} />Toată România</span><span className="dm-scope-chip"><Icon name="calendar" size={15} /><G.Line inline w="96px" /></span></div></div>
      <div className="dm-quick-search" data-only="complet"><span>Încearcă</span>{["Construcții", "Medical", "Servicii IT", "Spații verzi"].map(query => <button key={query} type="button">{query}</button>)}</div>
      <section className="dm-listing">
        <div className="dm-atlas-scope"><div className="dm-atlas-path" />
          <div className="dm-atlas-summary"><div><h2>Toate domeniile</h2></div></div></div>
        <div className="dm-section-heading" data-only="complet"><div className="dm-section-title"><h2>Domenii</h2><span className="dm-count"><G.Line inline w="1.2ch" /></span></div><label className="dm-sort-control"><span>Ordonează</span><select aria-label="Ordonează domeniile" defaultValue="value"><option value="value">După valoare</option><option value="name">Alfabetic</option></select></label></div>
        <div className="dm-content-frame"><div className="dm-frame-content"><div className="dm-atlas-layout">
          <figure className="dm-sharebar"><div className="dm-sharebar-bar" /></figure>
          <div className="dm-atlas-stage"><div className="domain-atlas"><svg className="dm-atlas-ghost" viewBox="0 0 960 475" preserveAspectRatio="none" aria-hidden="true">{ATLAS_GHOST.map(([x, y, w, h], i) => <rect key={i} className="g-svg" x={x + 2} y={y + 2} width={w - 4} height={h - 4} rx="5" />)}</svg></div></div>
          <aside className="dm-atlas-side"><p className="dm-eyebrow dm-side-head">DOMENIILE DIN ACEASTĂ VEDERE<Term id="atlas-navigare" tip /></p>
            <div className="dm-atlas-list">{Array.from({ length: 9 }, (_, i) => <div className="dm-atlas-list-row" key={i}><button type="button"><i style={{ background: "var(--line)" }} /><span className="dm-list-name"><G.Line w={rankWidth(i, 86, 6, 44)} /></span><span className="dm-list-percent"><G.Line inline w="3.4ch" /></span><span className="dm-list-go" aria-hidden="true">›</span></button></div>)}</div></aside>
        </div></div></div>
        <div className="dm-caption" data-only="complet"><span>Top 8 + <G.Line inline w="2ch" /> grupate · fiecare înregistrare o singură dată</span><button type="button">Toate cele <G.Line inline w="2ch" /> <Icon name="arrow" size={11} /></button></div>
      </section>
      <p className="dm-next-step"><a>Construiește o întrebare <Icon name="arrow" size={18} /></a></p>
      <p className="how-note dm-method g-quiet" data-only="complet"><span className="how-ghost">{METHOD_TITLE}</span></p>
    </div>
  </Ghost>;
}
