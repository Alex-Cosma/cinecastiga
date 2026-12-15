"use client";

import { arrive } from "../../../../components/motion/outline";
import { DoneCheck, useFlag } from "../../../../components/motion/Done";
import Link from "next/link";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useSumMode } from "@/components/sums/sum-engine";
import { StillSum } from "@/components/still/Still";
import { useSearchParams } from "next/navigation";
import EvidenceDrawer from "@/app/intreaba/EvidenceDrawer";
import ClipButton from "@/components/ClipButton";
import Term from "@/components/Term";
import HowNote from "@/components/HowNote";
import EntityName from "@/components/EntityName";
import EntityPager from "../Pager";
import EntityCrumb from "../EntityCrumb";
import { copyShortLink, prepareShortLink } from "@/lib/short-link-client";
import { G, Ghost, rankWidth } from "@/components/ghost/Ghost";
import { FloatStatus } from "@/components/ghost/client";
import PeriodPicker, { EMPTY_RANGE, periodRangeError, type PeriodRangeValue } from "@/app/intreaba/builder/PeriodPicker";
import Popover from "@/app/intreaba/builder/pickers/Popover";
import "@/app/intreaba/builder/filters-kit.css";
import { countWords } from "@/lib/ask/answer-text";
import { cleanName, countyLabel, formatRon } from "@/lib/format";
import { titleName } from "../../../../lib/tidy-name";
import { sumDecimalStrings } from "@/lib/ask/evidence";
import Lei from "@/components/Lei";
import { leiRounded } from "@/lib/lei";
import type { Dataset } from "@/lib/ask/spec";
import { connectionOwn, sharedOnceText, type ConnectionEntity, type ConnectionPartner, type ConnectionRole, type ConnectionUnionResult, type ConnectionsResponse } from "@/lib/connections-shared";
import { ESTIMATED_SHARES, ESTIMATED_SHARES_TIP, WITH_OTHERS, WITH_OTHERS_TIP } from "@/lib/consortium";
import { connectionEvidenceSpec, type ConnectionEvidenceSelection, type ConnectionEvidencePair } from "@/lib/connection-evidence-shared";

/*
 * "Cum sunt legate?" (owner, 6 November 2026, "Fluxul banilor"): the money drawn as flow, from the entity to its
 * partners and from the chosen partner to that partner's other partners, each band as wide as its value; the dock
 * under it holds the chosen path, its records and its saving; the complete lists, with search and pages, sit under
 * the stage (and are the page on a phone). The data, the pinned identities and the copied-link restore are unchanged.
 *
 * Two kinds of column and list (owner, 15 December 2026; `Kind`). An institution's firms are the parts of its money:
 * a contract with several winners is split equally between them, so the parts add up, with percentages and the rest
 * as one band, and a firm whose part includes such a share says „estimat”. A firm's institutions are the firm's own
 * numbers: what it won at each alone plus the whole value of what it won there with other winners, largest first,
 * the second part drawn lighter inside an outline, and no percentage. The chosen pair is stated as its records are
 * listed: whole contracts, „singură” and „cu alți câștigători”.
 */

type Scope = { dataset: Dataset; yearFrom?: number; yearTo?: number };
type Picked = { root: ConnectionEntity; partner: ConnectionPartner; checkpointId: string };
type Sources = { selection: ConnectionEvidenceSelection; title: string };
const number = (value: number) => value.toLocaleString("ro-RO");
/** A name as the page shows it (lib/tidy-name.ts); `sourceName` keeps the source's spelling for a selection's stored title. */
const name = (entity: ConnectionEntity) => titleName(entity.name);
const sourceName = (entity: ConnectionEntity) => cleanName(entity.name);
const records = (item: ConnectionPartner) => item.daRows + item.contractRows;
const recordLabel = (n: number) => countWords(n, "înregistrare", "înregistrări").replace(/ /g, "\u00a0"); // the count never parts from its noun
const sourceLabel = (n: number) => n === 1 ? "Vezi sursa" : `Vezi cele ${countWords(n, "sursă", "surse")}`;
const date = (value: string | null) => value ? value.slice(0, 10).split("-").reverse().join(".") : "dată necunoscută";
const year = (value: string | null) => value ? value.slice(0, 4) : null;
const profileUrl = (entity: Pick<ConnectionEntity, "id" | "role">) => `/entitati/${entity.id}?rol=${entity.role === "authority" ? "autoritate" : "furnizor"}`;
const DATASETS: { value: Dataset; label: string }[] = [{ value: "all", label: "Toate" }, { value: "da", label: "Directe" }, { value: "contracts", label: "Proceduri" }];
const FIRST_YEAR = 2018;

/** A value for the drawing's labels, written as on the entity page („2,3 mld. lei”, „182,2 mil. lei”; polish L6); the
 *  exact sums stay in the dock and sources. */
const short = (value: number): string => formatRon(value);
/** A share with one decimal, a whole one without its „,0” („100%”, not „100,0%”: polish L6). */
const pct = (share: number) => share >= 0.001 ? `${(share * 100).toLocaleString("ro-RO", { minimumFractionDigits: 0, maximumFractionDigits: 1 })}%` : "sub 0,1%";
const amount = (item: { totalExact: string }) => Number(item.totalExact);
/** What a column's or a list's rows are: parts of an institution's money, or a firm's own numbers. */
type Kind = "parts" | "own";
type Sums = { totalExact: string; jointPartExact?: string; jointFullExact?: string };
/** A row's value in its list: its part of the institution's money, or the firm's own number there. */
const valueIn = (item: Sums, kind: Kind) => (kind === "own" ? connectionOwn(item).total : amount(item));
/** How much of a firm's own number was won with other winners (0..1): the part of its band and bar drawn lighter. */
const jointIn = (item: Sums, kind: Kind) => { if (kind !== "own") return 0; const own = connectionOwn(item); return own.total > 0 ? own.joint / own.total : 0; };
/** A part of an institution's money that includes equal shares of contracts with several winners: an estimate. */
const isEstimated = (item: Sums) => Number(item.jointPartExact ?? 0) > 0;
/** The two parts of a firm's own number, named once beside what is drawn in them. */
const OwnKey = () => <span className="cx-key"><span><i className="cx-sw" aria-hidden="true" />singură</span><span><i className="cx-sw joint" aria-hidden="true" />{WITH_OTHERS}</span></span>;

function pair(a: ConnectionEntity, b: ConnectionEntity): ConnectionEvidencePair {
  const authority = a.role === "authority" ? a : b, supplier = a.role === "supplier" ? a : b;
  return { authority: { id: authority.id, identity: authority.identity }, supplier: { id: supplier.id, identity: supplier.identity } };
}
function query(values: Record<string, string | number | undefined>) {
  return new URLSearchParams(Object.entries(values).filter(([, value]) => value !== undefined && value !== "").map(([key, value]) => [key, String(value)])).toString();
}
function useDebounced(value: string) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => { const timer = setTimeout(() => setDebounced(value), 250); return () => clearTimeout(timer); }, [value]);
  return debounced;
}
function useConnections(parameters: string | null) {
  const [state, setState] = useState<{ key: string; data: ConnectionsResponse | null; error: string; status: number }>({ key: "", data: null, error: "", status: 0 });
  const [retry, setRetry] = useState(0);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!parameters) return;
    const controller = new AbortController();
    setPending(true);
    void (async () => {
      try {
        const response = await fetch(`/api/connections?${parameters}`, { signal: controller.signal });
        const body = await response.json();
        if (!controller.signal.aborted) setState({ key: parameters, data: response.ok ? body as ConnectionsResponse : null,
          error: response.ok ? "" : body.error ?? "Legăturile nu au putut fi încărcate.", status: response.status });
      } catch {
        if (!controller.signal.aborted) setState({ key: parameters, data: null, error: "Conexiunea a fost întreruptă. Reîncearcă încărcarea.", status: 0 });
      } finally { if (!controller.signal.aborted) setPending(false); }
    })();
    return () => controller.abort();
  }, [parameters, retry]);
  const busy = !!parameters && (pending || state.key !== parameters);
  return { data: parameters && state.key === parameters ? state.data : null, busy,
    error: parameters && state.key === parameters ? state.error : "", status: state.status, retry: () => setRetry(value => value + 1) };
}
/**
 * Two firms at one institution read together (owner, 15 December 2026): the records won there by at least one of
 * them, each contract once at its whole value, in both readings of the sums. Their own numbers do not add up to it:
 * a contract both won is whole in each.
 */
function useUnion(parameters: string | null) {
  const [state, setState] = useState<{ key: string; data: ConnectionUnionResult | null }>({ key: "", data: null });
  useEffect(() => {
    if (!parameters) return;
    const controller = new AbortController();
    void (async () => {
      let data: ConnectionUnionResult | null = null;
      try {
        const response = await fetch(`/api/connections/union?${parameters}`, { signal: controller.signal });
        if (response.ok) data = await response.json() as ConnectionUnionResult;
      } catch { /* the line then states no sum */ }
      if (!controller.signal.aborted) setState({ key: parameters, data });
    })();
    return () => controller.abort();
  }, [parameters]);
  const answered = !!parameters && state.key === parameters;
  return { waiting: !!parameters && !answered, data: answered ? state.data : null };
}
/**
 * The last answer of one family (the same entity or partner, role and scope): while another page or search of that
 * list loads, it stays on screen (dimmed by the caller), so nothing collapses. A new family starts empty: a ghost.
 */
function useKept<T>(value: T | null, family: string | null): T | null {
  const kept = useRef<{ family: string; value: T } | null>(null);
  if (value !== null && family !== null) kept.current = { family, value };
  return value ?? (family !== null && kept.current?.family === family ? kept.current.value : null);
}

/* ---------------- the flow ---------------- */

/** Bands drawn per column: the largest four and the chosen one, then one band for the rest. */
const DRAWN = 4, DRAWN_RIGHT = 5;
const H = 440, GAP = 12;
const X_ROOT = 12, X_MID = 470, X_MID_W = 8, X_RIGHT = 800, X_RIGHT_W = 6;

/** `joint`: the part of a firm's own number won with other winners (0..1); `est`: a part that includes estimated shares. */
type Raw<T> = { key: string; item: T | null; value: number; label: string; rest?: number; joint?: number; est?: boolean };
type Node<T> = Raw<T> & { share: number; y: number; h: number };

/** Stacks nodes top to bottom with a gap, every node at least 3 units tall, the column filling H. */
function stack<T>(nodes: Raw<T>[], total: number): Node<T>[] {
  const space = H - GAP * Math.max(0, nodes.length - 1);
  const raw = nodes.map((n) => Math.max(3, (n.value / Math.max(1, total)) * space));
  const scale = space / raw.reduce((a, b) => a + b, 0);
  let y = 0;
  return nodes.map((n, i) => { const h = raw[i]! * scale; const node = { ...n, share: n.value / Math.max(1, total), y, h }; y += h + GAP; return node; });
}
/**
 * Label tops: at their node's middle, pushed down so that two never overlap, then up from the stage's foot, never above
 * its top (UX audit, 16 November 2026: a large first node's label was shifted over the column's title and lost its name).
 */
function spread(nodes: { y: number; h: number }[], min = 44): number[] {
  const last = H - 30;
  const gap = nodes.length > 1 ? Math.min(min, last / (nodes.length - 1)) : min;
  const out: number[] = [];
  for (const n of nodes) { const want = n.y + n.h / 2 - 15; out.push(Math.max(want, (out[out.length - 1] ?? -Infinity) + gap)); }
  for (let i = out.length - 1; i >= 0; i--) out[i] = Math.min(out[i]!, i === out.length - 1 ? last : out[i + 1]! - gap);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(out[i]!, i === 0 ? 0 : out[i - 1]! + gap);
  return out;
}
const band = (x1: number, a0: number, a1: number, x2: number, b0: number, b1: number) => {
  const m = (x1 + x2) / 2;
  return `M${x1} ${a0}C${m} ${a0} ${m} ${b0} ${x2} ${b0}L${x2} ${b1}C${m} ${b1} ${m} ${a1} ${x1} ${a1}Z`;
};
const SHADES = ["c0", "c1", "c2", "c3", "c4", "c4", "c4"];
/** A firm's own numbers keep to the darker shades: the lighter part of a band is a tint of its shade inside an outline. */
const OWN_SHADES = ["c0", "c1", "c2", "c1", "c2", "c1", "c2"];
/**
 * A band or a node in one piece or, for a firm's own number, in two: what it won alone, then the whole value of what
 * it won with other winners (`joint`, 0..1 of it), from `a` to `b` on each side.
 */
function pieces(joint: number | undefined, a0: number, a1: number, b0: number, b1: number): { part: "" | " joint"; a0: number; a1: number; b0: number; b1: number }[] {
  const j = Math.max(0, Math.min(1, joint ?? 0));
  if (j <= 0) return [{ part: "", a0, a1, b0, b1 }];
  const am = a0 + (a1 - a0) * (1 - j), bm = b0 + (b1 - b0) * (1 - j);
  return [...(j < 1 ? [{ part: "" as const, a0, a1: am, b0, b1: bm }] : []), { part: " joint" as const, a0: am, a1, b0: bm, b1 }];
}
/** What a label says under its name: the value, and among the parts of an institution's money its percentage. */
const facts = (n: { value: number; share: number }, kind: Kind) => kind === "own" ? short(n.value) : `${short(n.value)} · ${pct(n.share)}`;
/** A column of parts with an estimated one says so once, in its head: its labels have no room for the word (the lists below say it on each row). */
const EstimatedHead = () => <span className="cx-head-est"> · părți estimate</span>;
/** How many partners a column names: `n`, or every one when only one more would be left as „alte 1” (UX audit bug, 16 November 2026). */
const namedCount = (count: number, n: number) => (count === n + 1 ? n + 1 : n);
/** The largest few, and the chosen one when it ranks lower, in value order. */
function drawnOf(items: ConnectionPartner[], n: number, chosen: ConnectionPartner | null): ConnectionPartner[] {
  const top = items.slice(0, n);
  return chosen && !top.some((i) => i.entity.id === chosen.entity.id) ? [...top, chosen] : top;
}

/*
 * Charts in motion (owner, 6 November 2026). The first drawing: the root's bar is there, the bands are revealed from left
 * to right as one group (the money flows from the entity to its partners), the partners' nodes and names come after.
 * Choosing a partner fans its own partners out of its node (.cx-band2). Another period or kind of purchases redraws the
 * flow with a short fade: ribbons interpolated between two answers would read as chaos.
 */
function Flow({ root, rootRole, items, total, joint, count, picked, second, secondTotal, secondJoint, peer, waiting, onPick, onPeer, onRest, onSecondRest, enter }: {
  root: ConnectionEntity; rootRole: ConnectionRole; items: ConnectionPartner[]; total: number; count: number;
  /** Of `total` and of `secondTotal`, when they are a firm's own numbers: the part won with other winners. */
  joint: number; secondJoint: number;
  picked: ConnectionPartner | null; second: ConnectionsResponse | null; secondTotal: number; peer: ConnectionPartner | null;
  /** the chosen partner's own partners are loading (or the partner is being chosen): the right column is a ghost */
  waiting: boolean;
  onPick: (item: ConnectionPartner) => void; onPeer: (item: ConnectionPartner) => void; onRest: () => void; onSecondRest: () => void;
  /** the page's first flow, or one redrawn for another scope; fixed when the flow mounts */
  enter: "first" | "update";
}) {
  const isAuthority = rootRole === "authority";
  // The entity's partners: an institution's firms are parts of its money, a firm's institutions its own numbers; the
  // chosen partner's own partners are the other kind.
  const midKind: Kind = isAuthority ? "parts" : "own", rightKind: Kind = isAuthority ? "own" : "parts";
  const shades = midKind === "own" ? OWN_SHADES : SHADES;
  const [hover, setHover] = useState<string | null>(null);
  const [first] = useState(enter === "first");
  // One partner (UX audit Z5-37, 16 November 2026): the flow starts from it, without the step of 100% before it, and its
  // own partners take the stage.
  const one = count === 1 && items.length === 1;
  const xMid = one ? 0 : X_MID, xMidW = one ? X_ROOT : X_MID_W;
  const drawn = drawnOf(items, namedCount(count, DRAWN), picked);
  const restValue = Math.max(0, total - drawn.reduce((a, i) => a + valueIn(i, midKind), 0));
  // What the other institutions' band holds of the part won with other winners: the firm's, less the drawn ones'.
  const restJoint = midKind === "own" && restValue > 0 ? Math.max(0, Math.min(1, (joint - drawn.reduce((a, i) => a + connectionOwn(i).joint, 0)) / restValue)) : 0;
  const mid = stack<ConnectionPartner>([
    ...drawn.map((i) => ({ key: i.entity.id, item: i, value: valueIn(i, midKind), label: name(i.entity), joint: jointIn(i, midKind), est: midKind === "parts" && isEstimated(i) })),
    ...(count > drawn.length ? [{ key: "rest", item: null, value: restValue, joint: restJoint, label: `alte ${countWords(count - drawn.length, isAuthority ? "furnizor" : "instituție", isAuthority ? "furnizori" : "instituții")}`, rest: count - drawn.length }] : []),
  ], total);
  // At the root the bands lie together, without gaps; they open out towards the partners.
  const rootAt0: number[] = [];
  mid.reduce((y, n) => { rootAt0.push(y); return y + n.share * H; }, 0);
  const midLabels = spread(mid);
  const sel = picked ? mid.find((n) => n.item?.entity.id === picked.entity.id) ?? null : null;

  // The chosen partner's other partners, the root placed among them by value (it is left out of the second list).
  const rootValue = picked ? valueIn(picked, rightKind) : 0;
  const secondCount = second?.pagination.totalPartners ?? 0;
  const others = (second?.items ?? []).slice(0, namedCount(secondCount, DRAWN_RIGHT));
  const rightRaw: Raw<ConnectionPartner>[] =
    others.map((i) => ({ key: i.entity.id, item: i, value: valueIn(i, rightKind), label: name(i.entity), joint: jointIn(i, rightKind), est: rightKind === "parts" && isEstimated(i) }));
  const rootAt = rightRaw.findIndex((r) => r.value < rootValue);
  if (picked) rightRaw.splice(rootAt < 0 ? rightRaw.length : rootAt, 0, { key: "root", item: null, value: rootValue, label: name(root), joint: jointIn(picked, rightKind), est: rightKind === "parts" && isEstimated(picked) });
  const shownOthers = others.length;
  if (second && secondCount > shownOthers) {
    const value = Math.max(0, secondTotal - rootValue - others.reduce((a, i) => a + valueIn(i, rightKind), 0));
    const part = rightKind === "own" && value > 0 && picked ? Math.max(0, Math.min(1, (secondJoint - connectionOwn(picked).joint - others.reduce((a, i) => a + connectionOwn(i).joint, 0)) / value)) : 0;
    rightRaw.push({ key: "rest", item: null, value, joint: part, label: `alte ${countWords(secondCount - shownOthers, isAuthority ? "instituție" : "firmă", isAuthority ? "instituții" : "firme")}`, rest: secondCount - shownOthers });
  }
  const right = second && picked ? stack<ConnectionPartner>(rightRaw, secondTotal) : [];
  const rightLabels = spread(right, 62);
  let fan = sel?.y ?? 0;
  const heads = { root: isAuthority ? "Instituția" : "Firma", mid: one ? (isAuthority ? "Furnizorul" : "Clientul") : isAuthority ? "De la cine cumpără" : "Cine cumpără de la ea",
    right: picked ? (isAuthority ? `Cui mai vinde ${name(picked.entity)}` : `Cine mai vinde la ${name(picked.entity)}`) : "" };

  return (
    <div className="cx-flow" role="group" aria-label="Fluxul banilor" data-chart="">
      <div className="cx-flow-heads" aria-hidden="true" style={{ gridTemplateColumns: one ? `${X_RIGHT / 10}% 1fr` : `${X_MID / 10}% ${(X_RIGHT - X_MID) / 10}% 1fr` }}>
        {!one && <span>{heads.root}</span>}<span>{heads.mid}{midKind === "own" ? joint > 0 && <> <OwnKey /></> : mid.some((n) => n.est) && <EstimatedHead />}</span><span className="r">{heads.right ? <>{heads.right}{right.some((n) => n.est) && <EstimatedHead />}</> : (waiting && <><G.Line w="92%" /><G.Line w="56%" /></>)}</span>
      </div>
      <div className={first ? "cx-flow-stage" : "cx-flow-stage cm-in"}>
        <svg viewBox={`0 0 1000 ${H}`} preserveAspectRatio="none" aria-hidden="true">
          {!one && <rect className="cx-root-bar" x="0" y="0" width={X_ROOT} height={H} rx="2" />}
          {!one && <g className={first ? "cm-x" : undefined}>{mid.flatMap((n, i) => pieces(n.joint, rootAt0[i]!, rootAt0[i]! + n.share * H, n.y, n.y + n.h).map((p) => (
            <path key={`${n.key}${p.part}`} className={`cx-band ${n.item ? shades[i] : "rest"}${p.part}${sel && n === sel ? " on" : ""}${sel && n !== sel ? " dim" : ""}${hover === n.key ? " hov" : ""}`}
              d={band(X_ROOT, p.a0, p.a1, X_MID, p.b0, p.b1)}
              onMouseEnter={() => setHover(n.key)} onMouseLeave={() => setHover(null)}
              onClick={() => (n.item ? onPick(n.item) : onRest())} />
          )))}</g>}
          <g className={first ? "cm-fade cx-after" : undefined}>{mid.flatMap((n, i) => pieces(n.joint, n.y, n.y + n.h, 0, 0).map((p) => <rect key={`${n.key}${p.part}`} className={`cx-node ${n.item ? shades[i] : "rest"}${p.part}${sel && n === sel ? " on" : ""}`} x={xMid} y={p.a0} width={xMidW} height={p.a1 - p.a0} />))}</g>
          {sel && right.flatMap((n) => {
            const slice = sel.h * n.share, a0 = fan; fan += slice;
            return pieces(n.joint, a0, a0 + slice, n.y, n.y + n.h).map((p) => <path key={`${picked!.entity.id}:${n.key}${p.part}`} className={`cx-band2${n.key === "root" ? " root" : n.item ? "" : " rest"}${p.part}${peer && n.item?.entity.id === peer.entity.id ? " on" : ""}${peer && n.item?.entity.id !== peer.entity.id ? " dim" : ""}${hover === `r:${n.key}` ? " hov" : ""}`}
              d={band(xMid + xMidW, p.a0, p.a1, X_RIGHT, p.b0, p.b1)} onMouseEnter={() => setHover(`r:${n.key}`)} onMouseLeave={() => setHover(null)}
              onClick={() => (n.item ? onPeer(n.item) : n.rest ? onSecondRest() : undefined)} />);
          })}
          {sel && right.flatMap((n) => pieces(n.joint, n.y, n.y + n.h, 0, 0).map((p) => <rect key={`${n.key}${p.part}`} className={`cx-node2${n.key === "root" ? " root" : n.item ? "" : " rest"}${p.part}`} x={X_RIGHT} y={p.a0} width={X_RIGHT_W} height={p.a1 - p.a0} />))}
        </svg>
        <div className={first ? "cx-flow-labels cm-fade cx-after" : "cx-flow-labels"}>{mid.map((n, i) => (
          <button key={n.key} type="button" className={`cx-label${n.item ? "" : " rest"}${sel && n === sel ? " on" : ""}${hover === n.key ? " hov" : ""}`} style={{ left: `calc(${(xMid + xMidW) / 10}% + 10px)`, top: `${(midLabels[i]! / H) * 100}%` }}
            onMouseEnter={() => setHover(n.key)} onMouseLeave={() => setHover(null)}
            aria-pressed={n.item ? !!sel && n === sel : undefined} onClick={() => (n.item ? onPick(n.item) : onRest())}>
            <b>{n.label}</b><span>{facts(n, midKind)}</span>
          </button>
        ))}</div>
        {sel && second && right.map((n, i) => n.key === "root"
          ? <p key={n.key} className="cx-label right root" style={{ left: `calc(${(X_RIGHT + X_RIGHT_W) / 10}% + 10px)`, top: `${(rightLabels[i]! / H) * 100}%` }}>
              <b>{n.label}</b><span>{facts(n, rightKind)}</span></p>
          : <button key={n.key} type="button" className={`cx-label right${n.item ? "" : " rest"}${peer && n.item?.entity.id === peer.entity.id ? " on" : ""}${hover === `r:${n.key}` ? " hov" : ""}`} style={{ left: `calc(${(X_RIGHT + X_RIGHT_W) / 10}% + 10px)`, top: `${(rightLabels[i]! / H) * 100}%` }}
              onMouseEnter={() => setHover(`r:${n.key}`)} onMouseLeave={() => setHover(null)}
              aria-pressed={n.item ? peer?.entity.id === n.item.entity.id : undefined} onClick={() => (n.item ? onPeer(n.item) : onSecondRest())}>
              <b>{n.label}</b><span>{facts(n, rightKind)}</span></button>)}
        {waiting ? <FlowSide label={isAuthority ? "Se încarcă clienții furnizorului…" : "Se încarcă ceilalți furnizori…"} />
          : !picked && <p className="cx-flow-wait" style={{ left: `${X_RIGHT / 10}%` }}>Alege {isAuthority ? "un furnizor" : "o instituție"} ca să vezi {isAuthority ? "cui mai vinde" : "cine mai vinde acolo"}.</p>}
      </div>
    </div>
  );
}

/** Under a phone's bar of shares, its four largest parts with their names (UX audit Z5-33): the same action as the part. */
type LegendRow = { key: string; label: string; value: number; shade: string; on?: boolean; root?: boolean; est?: boolean; act?: () => void };
function StripLegend({ rows, of, rest, onList, kind }: { rows: LegendRow[]; of: number; rest: { label: string; value: number } | null; onList: () => void; kind: Kind }) {
  return <ul className="cx-legend">
    {rows.map((r) => {
      // A firm's own number has no percentage; a part of an institution's money has, and says when it is an estimate.
      const inner = <><i className={`sw ${r.shade}`} aria-hidden="true" /><span className="nm">{r.label}</span><span className="v">{short(r.value)}{kind === "parts" && <em>{pct(r.value / Math.max(1, of))}{r.est ? ` · ${ESTIMATED_SHARES}` : ""}</em>}</span></>;
      return <li key={r.key} className={`${r.on ? "on" : ""}${r.root ? " root" : ""}`}>
        {r.act ? <button type="button" aria-pressed={!!r.on} onClick={r.act}>{inner}</button> : <span className="cx-legend-row">{inner}</span>}
      </li>;
    })}
    {rest && <li className="rest"><span>{rest.label} · {kind === "own" ? short(rest.value) : pct(rest.value / Math.max(1, of))}</span>
      <a href="#cx-lists" onClick={(e) => { e.preventDefault(); onList(); }}>în listă <span aria-hidden="true">↓</span></a></li>}
  </ul>;
}

/**
 * The flow on a phone: each column as one bar of shares, the largest first, the rest as one grey part; a part opens
 * what its band opens. The chosen partner's bar marks the root in orange. Under each bar, its four largest parts are
 * named (UX audit Z5-33, 16 November 2026), the list below starting from the fifth.
 */
function Strips({ root, rootRole, items, total, joint, count, picked, second, secondTotal, peer, waiting, onPick, onPeer, onList }: {
  root: ConnectionEntity; rootRole: ConnectionRole; items: ConnectionPartner[]; total: number; count: number;
  /** Of `total`, when it is a firm's own number: the part won with other winners. */
  joint: number;
  picked: ConnectionPartner | null; second: ConnectionsResponse | null; secondTotal: number; peer: ConnectionPartner | null;
  waiting: boolean;
  onPick: (item: ConnectionPartner) => void; onPeer: (item: ConnectionPartner) => void; onList: (which: "root" | "second") => void;
}) {
  const isAuthority = rootRole === "authority";
  const midKind: Kind = isAuthority ? "parts" : "own", rightKind: Kind = isAuthority ? "own" : "parts";
  const shades = midKind === "own" ? OWN_SHADES : SHADES;
  // One partner (UX audit Z5-37): no bar of a single 100% part; the partner's own bar is the strip.
  const one = count === 1 && items.length === 1;
  const drawn = drawnOf(items, namedCount(count, DRAWN), picked);
  const rest = Math.max(0, total - drawn.reduce((a, i) => a + valueIn(i, midKind), 0));
  const secondCount = second?.pagination.totalPartners ?? 0;
  const others = (second?.items ?? []).slice(0, namedCount(secondCount, DRAWN_RIGHT));
  const rootValue = picked ? valueIn(picked, rightKind) : 0;
  const rest2 = Math.max(0, secondTotal - rootValue - others.reduce((a, i) => a + valueIn(i, rightKind), 0));
  // A part of a strip. A firm's own number (`part`: how much of it was won with other winners, 0..1) is one part in
  // two tones: solid, then the lighter tint inside the part's outline; it has no percentage.
  const seg = (key: string, value: number, of: number, cls: string, label: string, on: boolean, kind: Kind, part = 0, act?: () => void) => {
    const own = kind === "own", said = own ? short(value) : `${short(value)}, ${pct(value / Math.max(1, of))}`;
    const style = { flexGrow: Math.max(value / Math.max(1, of), 0.012), ...(own && part > 0 ? { "--a": `${Math.round((1 - part) * 1000) / 10}%` } : {}) } as CSSProperties;
    const tone = own && part > 0 ? " own" : "";
    return act ? <button key={key} type="button" className={`cx-strip-seg cm-tw ${cls}${tone}${on ? " on" : ""}`} style={style} aria-pressed={on} aria-label={`${label}: ${said}`} onClick={act} />
      : <span key={key} className={`cx-strip-seg cm-tw ${cls}${tone}`} style={style} aria-label={`${label}: ${own ? short(value) : pct(value / Math.max(1, of))}`} role="img" />;
  };
  // Each strip grows as one, left to right, when it first appears (the chosen partner's when its answer arrives); a pick
  // then tweens the parts that stay (.cm-tw on flex-grow).
  const top4 = items.slice(0, 4);
  const rest4 = total - top4.reduce((a, i) => a + valueIn(i, midKind), 0);
  const secondParts = [...others.map((i) => ({ key: i.entity.id, i, v: valueIn(i, rightKind) })), { key: "root", i: null, v: rootValue }].sort((a, b) => b.v - a.v);
  const second4 = secondParts.slice(0, 4);
  const secondRest4 = secondTotal - second4.reduce((a, p) => a + p.v, 0);
  return <div className="cx-strips" data-chart="">
    {!one && <>
      <p className="cx-strip-h">{isAuthority ? "De la cine cumpără" : "Cine cumpără de la ea"}{midKind === "own" && joint > 0 && <> <OwnKey /></>}</p>
      <div className="cx-strip cm-x">{drawn.map((i, k) => seg(i.entity.id, valueIn(i, midKind), total, shades[k]!, name(i.entity), picked?.entity.id === i.entity.id, midKind, jointIn(i, midKind), () => onPick(i)))}
        {count > drawn.length && seg("rest", rest, total, "rest", `alte ${count - drawn.length}`, false, midKind)}</div>
      <StripLegend of={total} onList={() => onList("root")} kind={midKind}
        rows={top4.map((i, k) => ({ key: i.entity.id, label: name(i.entity), value: valueIn(i, midKind), shade: shades[k]!, on: picked?.entity.id === i.entity.id, est: isEstimated(i), act: () => onPick(i) }))}
        rest={count > top4.length ? { label: `alte ${countWords(count - top4.length, isAuthority ? "furnizor" : "instituție", isAuthority ? "furnizori" : "instituții")}`, value: rest4 } : null} />
    </>}
    {picked && second && <>
      <p className="cx-strip-h">{isAuthority ? `Cui mai vinde ${name(picked.entity)}` : `Cine mai vinde la ${name(picked.entity)}`}</p>
      <div className="cx-strip cm-x">{secondParts
        .map(({ key, i, v }) => i ? seg(key, v, secondTotal, "c2", name(i.entity), peer?.entity.id === i.entity.id, rightKind, jointIn(i, rightKind), () => onPeer(i)) : seg(key, v, secondTotal, "root", name(root), false, rightKind, jointIn(picked, rightKind)))}
        {secondCount > others.length && seg("rest", rest2, secondTotal, "rest", "ceilalți", false, rightKind)}</div>
      <StripLegend of={secondTotal} onList={() => onList("second")} kind={rightKind}
        rows={second4.map(({ key, i, v }) => i
          ? { key, label: name(i.entity), value: v, shade: "c2", on: peer?.entity.id === i.entity.id, est: isEstimated(i), act: () => onPeer(i) }
          : { key, label: name(root), value: v, shade: "root", root: true, est: isEstimated(picked) })}
        rest={secondCount + 1 > second4.length ? { label: "ceilalți", value: secondRest4 } : null} />
    </>}
    {waiting && <>
      <p className="cx-strip-h">{picked ? (isAuthority ? `Cui mai vinde ${name(picked.entity)}` : `Cine mai vinde la ${name(picked.entity)}`) : <><G.Line w="92%" /><G.Line w="48%" /></>}</p>
      <StripGhost name="cx-strip-side" profile={GHOST_RIGHT} />
    </>}
  </div>;
}

/* ---------------- the ghosts (owner, 6 November 2026: "ghost data loading") ---------------- */

/** A fixed decorative profile of the flow, never data: four partners and the rest; on the right, the partner's own. */
const GHOST_MID = [0.31, 0.17, 0.12, 0.08, 0.32];
const GHOST_RIGHT = [0.11, 0.07, 0.05, 0.04, 0.03, 0.1, 0.6];
const GHOST_NAME: readonly string[] = ["22ch", "17ch", "25ch", "14ch", "12ch", "19ch", "11ch"];
/** The lists' page size (lib/connections.ts, CONNECTION_PAGE_SIZE). */
const LIST_PAGE = 10;

function StripGhost({ name, profile }: { name: string; profile: readonly number[] }) {
  return <Ghost as="div" className="cx-strip" name={name} wait="client">
    {profile.map((share, i) => <span key={i} aria-hidden="true" className="g-block cx-strip-g" style={{ flexGrow: share }} />)}
  </Ghost>;
}

/** The right column while the chosen partner's own partners load: its nodes and labels, in the decorative profile. */
function FlowSide({ label }: { label?: string }) {
  const nodes = stack(GHOST_RIGHT.map((value, i) => ({ key: String(i), item: null, value, label: "" })), 1);
  const tops = spread(nodes, 62);
  return <Ghost name="cx-flow-side" wait="client" className="cx-flow-g" label={label}>
    <svg viewBox={`0 0 1000 ${H}`} preserveAspectRatio="none" aria-hidden="true">
      {nodes.map((n) => <rect key={n.key} className="g-svg" x={X_RIGHT} y={n.y} width={X_RIGHT_W} height={n.h} />)}
    </svg>
    {nodes.map((n, i) => <span key={n.key} aria-hidden="true" className="cx-label right" style={{ left: `calc(${(X_RIGHT + X_RIGHT_W) / 10}% + 10px)`, top: `${(tops[i]! / H) * 100}%` }}>
      <b><G.Line w={GHOST_NAME[(i + 2) % GHOST_NAME.length] ?? "16ch"} /></b><span><G.Line w="11ch" /></span></span>)}
  </Ghost>;
}

/** The stage before the first answer: the flow (a phone's strips) and the dock, at their loaded size. */
function StageGhost({ isAuthority }: { isAuthority: boolean }) {
  const mid = stack(GHOST_MID.map((value, i) => ({ key: String(i), item: null, value, label: "" })), 1);
  const labels = spread(mid);
  let at = 0;
  return <Ghost as="section" className="cx-stage" name="cx-stage" wait="client" label="Se încarcă legăturile…">
    <div className="cx-flow">
      <div className="cx-flow-heads" aria-hidden="true" style={{ gridTemplateColumns: `${X_MID / 10}% ${(X_RIGHT - X_MID) / 10}% 1fr` }}>
        <span>{isAuthority ? "Instituția" : "Firma"}</span><span>{isAuthority ? "De la cine cumpără" : "Cine cumpără de la ea"}</span>
        <span className="r"><G.Line w="92%" /><G.Line w="56%" /></span>
      </div>
      <div className="cx-flow-stage">
        <svg viewBox={`0 0 1000 ${H}`} preserveAspectRatio="none" aria-hidden="true">
          <rect className="g-svg" x="0" y="0" width={X_ROOT} height={H} rx="2" />
          <g opacity=".45">{mid.map((n) => { const a0 = at; at += n.share * H; return <path key={n.key} className="g-svg" d={band(X_ROOT, a0, at, X_MID, n.y, n.y + n.h)} />; })}</g>
          {mid.map((n) => <rect key={n.key} className="g-svg" x={X_MID} y={n.y} width={X_MID_W} height={n.h} />)}
        </svg>
        {mid.map((n, i) => <span key={n.key} aria-hidden="true" className="cx-label" style={{ left: `calc(${(X_MID + X_MID_W) / 10}% + 10px)`, top: `${(labels[i]! / H) * 100}%` }}>
          <b><G.Line w={GHOST_NAME[i] ?? "16ch"} /></b><span><G.Line w="14ch" /></span></span>)}
        <FlowSide />
      </div>
    </div>
    <div className="cx-strips" aria-hidden="true">
      <p className="cx-strip-h">{isAuthority ? "De la cine cumpără" : "Cine cumpără de la ea"}</p>
      <StripGhost name="cx-strip" profile={GHOST_MID} />
      <p className="cx-strip-h"><G.Line w="92%" /><G.Line w="48%" /></p>
      <StripGhost name="cx-strip-side" profile={GHOST_RIGHT} />
    </div>
    <div className="cx-dock"><DockGhost /></div>
  </Ghost>;
}

/** The dock's rank line, while the chosen partner's own ranking loads. */
function RankGhost() {
  return <Ghost as="span" className="rank" name="cx-rank" wait="client"><G.Line w="62%" /><G.Line w="92%" only="phone" /><G.Line w="36%" only="phone" /></Ghost>;
}

/** The dock with a chosen partner: the path, its value and records, where the entity ranks, the sources button. */
function DockGhost() {
  return <div className="cx-dock-one" aria-hidden="true">
    <div className="cx-dock-text">
      <div className="cx-dock-path"><G.Line w="64%" /><G.Line w="58%" only="phone" /></div>
      <div className="cx-dock-facts"><span className="amt"><G.Line inline w="15ch" /></span><span><G.Line inline w="25ch" /></span><RankGhost /></div>
    </div>
    <div className="cx-dock-acts"><G.Block w="11em" h="38px" /></div>
  </div>;
}

/** A list's page: its rows (name, facts, value, bar) and its pager. On a phone some names take two lines. */
function ListGhost() {
  return <Ghost name="cx-list" wait="client">
    <ul className="cx-rows">
      <G.Rows n={LIST_PAGE} className="cx-row" cells={(i) => <>
        <span className="t"><b><G.Line w={rankWidth(i, 72, 5, 36)} />{i % 3 === 0 && <G.Line w="38%" only="phone" />}</b><small><G.Line w="54%" /></small></span>
        <span className="v"><G.Line inline w="7ch" /><em><G.Line inline w="4ch" /></em></span>
        <span className="bar"><G.Block w={`${Math.max(4, 70 - i * 6)}%`} h="100%" r="3px" /></span>
      </>} />
    </ul>
    <div className="ent-pager" aria-hidden="true"><G.Block w="7.4em" h="36px" /><span><G.Line inline w="14ch" /></span><G.Block w="7.4em" h="36px" /></div>
  </Ghost>;
}

/* ---------------- the lists ---------------- */

/**
 * A list's rows: the whole row chooses the partner, its name opens the partner's page (owner rule: every name links to
 * its entity). The bars share one scale on every page and search: the largest partner overall is the full bar.
 */
function ListRows({ data, total, largest, pickedId, onPick, label, kind, inLegend = 0 }: { data: ConnectionsResponse; total: number; largest: number; pickedId?: string | undefined; onPick: (item: ConnectionPartner) => void; label: string;
  /** Parts of an institution's money (percentages, „estimat”), or a firm's own numbers (two-tone bars, no percentage). */
  kind: Kind;
  /** The first rows, already named under a phone's bar of shares (UX audit Z5-33): left out there, kept on a desktop. */
  inLegend?: number }) {
  const max = Math.max(1, largest, ...data.items.map((item) => valueIn(item, kind)));
  // The answer the list was first drawn with: its bars grow top to bottom; a later page or search grows its new rows at
  // once, over --fast (charts in motion, owner 6 November 2026).
  const [firstData] = useState(data);
  return <ul className="cx-rows" aria-label={label} data-chart="">
    {data.items.map((item, i) => <ListRow key={item.entity.id} item={item} total={total} max={max} on={pickedId === item.entity.id} onPick={onPick} enter={data === firstData ? i : -1} inLegend={i < inLegend} kind={kind} />)}
  </ul>;
}
function ListRow({ item, total, max, on, onPick, enter, inLegend, kind }: { item: ConnectionPartner; total: number; max: number; on: boolean; onPick: (item: ConnectionPartner) => void; enter: number; inLegend: boolean; kind: Kind }) {
  const [born] = useState(enter);
  const value = valueIn(item, kind), part = jointIn(item, kind);
  return <li className={`cx-row${on ? " on" : ""}${inLegend ? " in-legend" : ""}`}>
    <button type="button" className="cx-row-hit" aria-pressed={on} aria-label={`Alege ${name(item.entity)}`} onClick={() => onPick(item)} />
    <span className="t"><b><EntityName id={item.entity.id} role={item.entity.role}>{name(item.entity)}</EntityName></b><small>{item.entity.cui ? `CUI ${item.entity.cui}` : "CUI nepublicat"}{countyLabel(item.entity.county) ? ` · ${countyLabel(item.entity.county)}` : ""} · {recordLabel(records(item))}</small></span>
    {/* A firm's own number at an institution is no percentage of anything: its two parts are the bar's two tones and
        the chosen pair's words. A firm's part of an institution's money keeps its percentage and says when it is an estimate. */}
    {kind === "own" ? <span className="v">{short(value)}</span>
      : <span className="v">{short(value)} <em>{pct(value / Math.max(1, total))}{isEstimated(item) ? ` · ${ESTIMATED_SHARES}` : ""}</em></span>}
    <span className="bar" aria-hidden="true"><i className={`cm-tw cm-x${part > 0 ? " own" : ""}`} style={{ width: `${(value / max) * 100}%`, ...(part > 0 ? { "--a": `${Math.round((1 - part) * 1000) / 10}%` } : {}), ...(born >= 0 ? { "--i": born } : { "--cm-dur": "var(--fast)" }) } as CSSProperties} /></span>
  </li>;
}
/**
 * A list's pager, the entity pages' one (UX audit Z5-41, 16 November 2026). Another page starts at the list's title
 * when the title is above the screen, so the reader reads the new page from its first row.
 */
function Pager({ data, busy, onPage, head }: { data: ConnectionsResponse; busy: boolean; onPage: (page: number) => void; head: string }) {
  const turn = (n: number) => {
    onPage(n);
    const title = document.getElementById(head);
    if (!title || title.getBoundingClientRect().top >= 0) return;
    title.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };
  return <EntityPager page={data.pagination.page} pages={Math.max(data.pagination.totalPages, data.pagination.hasNext ? data.pagination.page + 1 : data.pagination.page)}
    busy={busy} onPage={turn} label="Paginile listei" />;
}

/**
 * The period as one button (owner, 6 November 2026), opening the site's period picker (Întreabă's component 12):
 * presets that say their years, and the free range of years under them. Applies to the whole path.
 */
function PeriodButton({ scope, onApply }: { scope: Scope; onApply: (years: { yearFrom?: number; yearTo?: number }) => void }) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const now = new Date().getFullYear();
  const asRange = (): PeriodRangeValue => ({ ...EMPTY_RANGE, yearFrom: scope.yearFrom ? String(scope.yearFrom) : "", yearTo: scope.yearTo ? String(scope.yearTo) : "" });
  const [range, setRange] = useState<PeriodRangeValue>(asRange);
  const [error, setError] = useState<string | null>(null);
  const presets = [
    { value: "all", label: "Toți anii", detail: `${FIRST_YEAR}–${now}` },
    { value: "3y", label: "Ultimii trei ani", detail: `${now - 2}–${now}` },
    { value: String(now - 1), label: String(now - 1) },
    { value: String(now), label: String(now), detail: "anul în curs" },
  ];
  const { yearFrom: from, yearTo: to } = scope;
  const current = !from && !to ? "all" : from === now - 2 && to === now ? "3y" : from && from === to && (from === now - 1 || from === now) ? String(from) : null;
  const text = !from && !to ? "Toți anii" : from && to ? (from === to ? String(from) : `${from}–${to}`) : from ? `din ${from}` : `până în ${to}`;
  const years = Array.from({ length: now - FIRST_YEAR + 1 }, (_, i) => String(FIRST_YEAR + i));
  const close = () => { setOpen(false); setCustom(false); setError(null); };
  const pick = (value: string) => {
    onApply(value === "all" ? {} : value === "3y" ? { yearFrom: now - 2, yearTo: now } : { yearFrom: Number(value), yearTo: Number(value) });
    close();
  };
  const use = () => {
    const problem = periodRangeError(range);
    if (problem) { setError(problem); return; }
    onApply({ ...(range.yearFrom ? { yearFrom: Number(range.yearFrom) } : {}), ...(range.yearTo ? { yearTo: Number(range.yearTo) } : {}) });
    close();
  };
  return <>
    <button ref={button} type="button" className="cx-period" aria-expanded={open} aria-haspopup="dialog" onClick={() => { if (open) close(); else { setRange(asRange()); setCustom(current === null); setOpen(true); } }}>
      <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true"><rect x="2.5" y="3.5" width="11" height="10" rx="1.5" /><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" /></svg>
      <span>Perioada</span><b>{text}</b>
      <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
    <Popover open={open} anchor={button.current} onClose={close} title="În ce perioadă?"
      foot={custom ? <><span /><button type="button" className="qb-primary" onClick={use}>Folosește</button></> : undefined}>
      <PeriodPicker label="Perioada" presets={presets} value={custom ? null : current} onPreset={(value, source) => { if (source === "activate") pick(value); }}
        custom={{ open: custom, onOpen: () => setCustom((c) => !c), label: "Alege anii…", value: range, onChange: (next) => { setRange(next); setError(null); }, years, months: false, error }} />
    </Popover>
  </>;
}

/**
 * „Copiază linkul” (UX audit Z5-35, 16 November 2026): the site's short link (/l/…) to this path, which keeps the same
 * pinned version and identities, so the link reopens exactly what is shown; the long address when one cannot be made.
 */
function CopyLink({ path }: { path: string }) {
  // „✓ Copiat” on the button for 1.6 s, read by the live region beside it (DESIGN M-08); a failure stays in words.
  const [copied, raiseCopied] = useFlag();
  const [failed, setFailed] = useState(false);
  return <>
    <button type="button" className="cx-copy" onPointerDown={() => prepareShortLink(path)}
      onClick={() => { copyShortLink(path).then(() => { setFailed(false); raiseCopied(); }, () => setFailed(true)); }}>{copied ? <><DoneCheck />Copiat</> : "Copiază linkul"}</button>
    <span className="cx-copied" role="status">{failed ? "Linkul nu a putut fi copiat" : ""}</span>
    <span className="d-sr-only" role="status">{copied ? "Linkul este în clipboard." : ""}</span>
  </>;
}

/** After a firm's own total in the lede: its two parts, each in both readings of the sums, and the one explanation. */
function OwnLede({ alone, joint }: { alone: React.ReactNode; joint: React.ReactNode }) {
  return <span className="cx-lede-own"> {alone} singură, {joint} <span className="cx-keep">{WITH_OTHERS} <Term tip title={WITH_OTHERS_TIP.title} text={WITH_OTHERS_TIP.text} /></span></span>;
}
/** A pair's two parts, under its sum: what the firm won there alone and the whole value of what it won with other winners. */
function OwnFacts({ own }: { own: { alone: number; joint: number } }) {
  return <span className="cx-own">{own.alone > 0 && <>singură {short(own.alone)} · </>}<span className="cx-keep">{WITH_OTHERS} {short(own.joint)} <Term tip title={WITH_OTHERS_TIP.title} text={WITH_OTHERS_TIP.text} /></span></span>;
}

/* ---------------- the page ---------------- */

/** What the page draws: the live answer, or, while a new period or kind loads, the previous one kept in place. */
type View = { scope: Scope; base: ConnectionsResponse | null; top: ConnectionsResponse | null; picked: Picked | null; peer: ConnectionPartner | null;
  second: ConnectionsResponse | null; secondTop: ConnectionsResponse | null };

export default function ConnectionsExplorer({ entityId, entityName, role, bothRoles = false, channels, initial: fromServer }: {
  entityId: string; entityName: string; county?: string | null; role: ConnectionRole;
  /** `?rol=` only for an entity that both buys and sells (owner, 4 November 2026). */
  bothRoles?: boolean;
  /** The entity's records in this role per channel, every year (the profile's ledger): an empty channel is not offered. */
  channels?: { da: number; contracts: number } | undefined;
  initial: Record<string, string>;
}) {
  // The address as the browser has it now (UX audit bug, 16 November 2026): Back to this page restores the server's
  // first answer for it, whose parameters predate the choices written to the address since; the address has them.
  const address = useSearchParams();
  const [initial] = useState<Record<string, string>>(() => {
    const now = address ? Object.fromEntries(address.entries()) : {};
    return Object.keys(now).length > 0 ? now : fromServer;
  });
  const startingScope: Scope = { dataset: (initial.dataset ?? "all") as Dataset,
    ...(initial.yearFrom ? { yearFrom: Number(initial.yearFrom) } : {}), ...(initial.yearTo ? { yearTo: Number(initial.yearTo) } : {}) };
  const [scope, setScope] = useState<Scope>(startingScope);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [peer, setPeer] = useState<ConnectionPartner | null>(null);
  const [peerSearch, setPeerSearch] = useState("");
  const [peerPage, setPeerPage] = useState(1);
  const [sources, setSources] = useState<Sources | null>(null);
  const [linkError, setLinkError] = useState("");
  /** On a phone one list at a time: the entity's partners, or the chosen partner's. */
  const [phoneList, setPhoneList] = useState<"root" | "second">("root");
  /** A copied path is being reopened: its partner is not chosen yet. */
  const [restoring, setRestoring] = useState(Boolean(initial.partner));
  /** A new period or kind loads: the previous answer stays on screen, dimmed (owner, 6 November 2026). */
  const [held, setHeld] = useState<View | null>(null);
  /** The scope was changed on this page: a flow drawn after that is a redrawing (a fade), not the first entrance. */
  const [rescoped, setRescoped] = useState(false);
  /** On a phone, a list shown again draws its bars finished (its entrance played on its first showing). */
  const [listAgain, setListAgain] = useState(false);
  const listsShown = useRef(new Set(["root"]));
  useEffect(() => { if (!listAgain) return; const timer = setTimeout(() => setListAgain(false), 900); return () => clearTimeout(timer); }, [listAgain]);
  function showList(which: "root" | "second") { if (which !== phoneList && listsShown.current.has(which)) setListAgain(true); listsShown.current.add(which); setPhoneList(which); }
  const restored = useRef(false);
  const auto = useRef(false);
  /** The address carried a path: it opens that one, until the scope changes. */
  const fromLink = useRef(Boolean(initial.partner));
  const restoreController = useRef<AbortController | null>(null);
  const dock = useRef<HTMLElement>(null);
  const rootList = useRef<HTMLInputElement>(null);
  const secondList = useRef<HTMLInputElement>(null);
  const rootSearch = useDebounced(search), secondSearch = useDebounced(peerSearch);
  const pinned = useRef({ identity: initial.identity, checkpointId: initial.checkpointId });
  // Sums as SEAP states them or at the base year's prices (lib/sum-mode.ts): the same lists, asked in the reading the
  // header's switch shows; the partners are then ranked by the adjusted value. Not part of the scope or of a saved path.
  const sumMode = useSumMode();
  const sume = sumMode === "ajustat" ? "ajustat" : undefined;
  const baseQuery = useMemo(() => query({ entityId, role, ...scope, sume, page, search: rootSearch, ...pinned.current }), [entityId, role, scope, sume, page, rootSearch]);
  const base = useConnections(baseQuery);
  // The drawing reads the first page, unsearched: the largest partners whatever the list below shows.
  const topQuery = useMemo(() => query({ entityId, role, ...scope, sume, page: 1, ...pinned.current }), [entityId, role, scope, sume]);
  const top = useConnections(topQuery === baseQuery ? null : topQuery);
  if (base.data) pinned.current = { identity: pinned.current.identity ?? base.data.entity.identity, checkpointId: pinned.current.checkpointId ?? base.data.checkpoint.id };
  const secondQuery = picked ? query({ entityId: picked.partner.entity.id, role: picked.partner.entity.role, ...scope, sume,
    page: peerPage, search: secondSearch, identity: picked.partner.entity.identity, checkpointId: picked.checkpointId, excludeEntityId: entityId }) : null;
  const second = useConnections(secondQuery);
  const secondTopQuery = picked ? query({ entityId: picked.partner.entity.id, role: picked.partner.entity.role, ...scope, sume,
    page: 1, identity: picked.partner.entity.identity, checkpointId: picked.checkpointId, excludeEntityId: entityId }) : null;
  const secondTop = useConnections(secondTopQuery === secondQuery ? null : secondTopQuery);
  // Another page or search of a list keeps its family's previous answer on screen (dimmed below) instead of collapsing.
  const scopeKey = query({ ...scope, sume });
  const family = `${entityId}|${role}|${scopeKey}`;
  const secondFamily = picked ? `${picked.partner.entity.id}|${picked.partner.entity.identity}|${picked.checkpointId}|${scopeKey}` : null;
  const baseShown = useKept(base.data, family);
  const topData = useKept(topQuery === baseQuery ? base.data : top.data, family);
  const secondShown = useKept(second.data, secondFamily);
  const secondTopData = useKept(secondTopQuery === secondQuery ? second.data : secondTop.data, secondFamily);
  const live: View = { scope, base: baseShown, top: topData, picked, peer, second: secondShown, secondTop: secondTopData };
  // The switch was turned on this page: the answer on screen stays, dimmed, until every list is read again in the other
  // reading; the chosen path stays chosen and its own sums are read again (they are the pair's, not a list's row).
  const lastLive = useRef<View | null>(null);
  const sumsShown = useRef(sumMode);
  const [pathStale, setPathStale] = useState(false);
  useLayoutEffect(() => {
    if (sumsShown.current === sumMode) return;
    sumsShown.current = sumMode;
    if (!held && lastLive.current?.top) setHeld(lastLive.current);
    const chosen = picked, last = peer;
    if (!chosen) return;
    setPathStale(true);
    const controller = new AbortController();
    const read = async (focal: ConnectionEntity, target: ConnectionEntity) => {
      const response = await fetch(`/api/connections?${query({ entityId: focal.id, role: focal.role, identity: focal.identity, checkpointId: chosen.checkpointId, ...scope, sume, partnerId: target.id, page: 1 })}`, { signal: controller.signal });
      return response.ok ? ((await response.json()) as ConnectionsResponse).items.find((item) => item.entity.id === target.id) ?? null : null;
    };
    void (async () => {
      try {
        const partner = await read(chosen.root, chosen.partner.entity);
        const again = last ? await read(chosen.partner.entity, last.entity) : null;
        if (controller.signal.aborted) return;
        if (partner) setPicked({ ...chosen, partner });
        if (again) setPeer(again);
      } catch { /* the lists carry the new sums; the path keeps its last ones */ }
      finally { if (!controller.signal.aborted) setPathStale(false); }
    })();
    return () => controller.abort();
  }, [sumMode]); // eslint-disable-line react-hooks/exhaustive-deps -- only when the switch turns
  useEffect(() => { if (!held) lastLive.current = live; });
  const v = held ?? live;
  const isAuthority = role === "authority";
  // Two firms at the chosen institution: their records there read together, once per pair of firms and scope (both
  // readings arrive at once, so the switch asks nothing again).
  const union = useUnion(!isAuthority && v.picked && v.peer ? query({ entityId: v.picked.partner.entity.id, identity: v.picked.partner.entity.identity,
    members: [v.picked.root, v.peer.entity].map((firm) => `${firm.id}.${firm.identity}`).join(","), checkpointId: v.picked.checkpointId, ...v.scope }) : null);
  // An institution's firms are parts of its money; a firm's institutions are its own numbers (Kind). The chosen
  // partner's own partners are the other kind, the entity placed among them at its value of that kind.
  const midKind: Kind = isAuthority ? "parts" : "own", rightKind: Kind = isAuthority ? "own" : "parts";
  const entity = v.base?.entity ?? v.top?.entity ?? v.picked?.root;
  const currentName = entity ? name(entity) : titleName(entityName);
  const total = v.top ? valueIn(v.top.summary, midKind) : 0;
  const secondTotal = v.secondTop && v.picked ? valueIn(v.secondTop.summary, rightKind) + valueIn(v.picked.partner, rightKind) : 0;
  // Of those totals, where they are a firm's own numbers: the part won with other winners.
  const joint = v.top && midKind === "own" ? connectionOwn(v.top.summary).joint : 0;
  const secondJoint = v.secondTop && v.picked && rightKind === "own" ? connectionOwn(v.secondTop.summary).joint + connectionOwn(v.picked.partner).joint : 0;

  /** The address of a path: the scope, the pinned version and identities (what a copied link reopens). */
  function addressOf(selection: Picked | null, last: ConnectionPartner | null, applied = scope) {
    const params = query({ rol: bothRoles ? (isAuthority ? "autoritate" : "furnizor") : undefined, ...applied,
      identity: pinned.current.identity, checkpointId: pinned.current.checkpointId,
      partner: selection?.partner.entity.id, partnerIdentity: selection?.partner.entity.identity,
      peer: last?.entity.id, peerIdentity: last?.entity.identity });
    return `/entitati/${entityId}/legaturi?${params}`;
  }
  function remember(selection: Picked | null, last: ConnectionPartner | null, applied = scope) {
    window.history.replaceState(null, "", addressOf(selection, last, applied));
  }
  const narrow = () => window.matchMedia("(max-width: 760px)").matches;
  /** On a wide screen, after a choice in a list below, the dock comes into view under the header (UX audit Z5-34). */
  function showDock() {
    requestAnimationFrame(() => {
      const box = dock.current?.getBoundingClientRect();
      if (!box) return;
      const roof = (document.querySelector(".site-header")?.getBoundingClientRect().bottom ?? 0) + 12;
      if (box.top >= roof && box.bottom <= window.innerHeight) return;
      const by = box.top < roof ? box.top - roof : Math.min(box.top - roof, box.bottom - window.innerHeight + 16);
      window.scrollTo({ top: window.scrollY + by, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    });
  }
  function choose(item: ConnectionPartner, quiet = false) {
    const data = baseShown ?? topData;
    if (!data) return;
    restoreController.current?.abort();
    const next = { root: data.entity, partner: item, checkpointId: data.checkpoint.id };
    setPicked(next); setPeer(null); setPeerSearch(""); setPeerPage(1); setLinkError(""); setRestoring(false); if (!quiet) { listsShown.current.add("second"); setPhoneList("second"); }
    if (!quiet) { remember(next, null); if (narrow()) requestAnimationFrame(() => dock.current?.scrollIntoView({ block: "start" })); else showDock(); land(); }
  }
  /** The partner's box draws its arrival outline once the page has stopped (M-09). */
  const land = () => requestAnimationFrame(() => arrive(dock.current));
  function choosePeer(item: ConnectionPartner) {
    setPeer(item); remember(picked, item);
    if (narrow()) requestAnimationFrame(() => dock.current?.scrollIntoView({ block: "start" })); else showDock();
    land();
  }
  function resetSelection() { restoreController.current?.abort(); setRestoring(false); setPicked(null); setPeer(null); remember(null, null); }
  function applyScope(next: Scope) {
    restoreController.current?.abort();
    if (!held && live.top) setHeld(live);
    setRescoped(true);
    setScope(next); setPicked(null); setPeer(null); setPage(1); setSearch(""); setSources(null); setRestoring(false); auto.current = false; fromLink.current = false; remember(null, null, next);
  }
  // Only when the address pins a version or a path: starting over without them changes something (UX audit bug).
  const pinnedLink = Boolean(fromServer.identity || fromServer.checkpointId || fromServer.partner || initial.identity || initial.checkpointId || initial.partner);
  const restart = pinnedLink ? <a className="cx-button" href={`/entitati/${entityId}/legaturi${bothRoles ? `?rol=${isAuthority ? "autoritate" : "furnizor"}` : ""}`}>Reia explorarea pe datele disponibile</a> : null;

  // A copied URL restores exact partners even when they are beyond the first page.
  useEffect(() => {
    if (restored.current || !base.data || base.busy) return;
    restored.current = true;
    if (!initial.partner) return;
    const controller = new AbortController(), root = base.data.entity, checkpointId = base.data.checkpoint.id;
    restoreController.current = controller;
    void (async () => {
      try {
        if (!initial.partnerIdentity || initial.peer && !initial.peerIdentity) throw new Error("Linkul nu conține identitățile complete. Alege din nou partenerul.");
        async function findPair(id: string, identity: string, target: ConnectionEntity) {
          const response = await fetch(`/api/connections?${query({ entityId: id, role: target.role === "authority" ? "supplier" : "authority", identity, checkpointId, ...scope, sume, partnerId: target.id, page: 1 })}`, { signal: controller.signal });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error ?? "Legătura nu mai este disponibilă.");
          const data = result as ConnectionsResponse;
          const match = data.items.find(item => item.entity.id === target.id && item.entity.identity === target.identity);
          if (!match) throw new Error("Legătura nu a fost găsită în această selecție. Alege din nou partenerul.");
          return { ...match, entity: data.entity };
        }
        const partner = await findPair(initial.partner!, initial.partnerIdentity!, root);
        const selection = { root, partner, checkpointId };
        const last = initial.peer ? await findPair(initial.peer, initial.peerIdentity!, partner.entity) : null;
        if (!controller.signal.aborted) { setPicked(selection); setPeer(last); setRestoring(false); }
      } catch (error) { if (!controller.signal.aborted) { setLinkError(error instanceof Error ? error.message : "Linkul nu poate fi redeschis."); setRestoring(false); } }
    })();
    return () => controller.abort();
  }, [base.data, base.busy]); // eslint-disable-line react-hooks/exhaustive-deps -- once, on the first answer

  // Without a copied path, the largest partner is shown chosen, so the flow opens on its second step (not written to the address).
  useEffect(() => {
    if (auto.current || picked || fromLink.current || !topData?.items[0]) return;
    auto.current = true;
    choose(topData.items[0], true);
  }, [topData, picked]); // eslint-disable-line react-hooks/exhaustive-deps -- once per scope

  // The kept answer gives way once the new one is whole: its flow, its chosen partner and that partner's own partners.
  const settled = !base.busy && (!!base.error || (!!topData && (topData.items.length === 0 || !!linkError || (!!picked && (!!secondTopData || !!second.error)))));
  useEffect(() => { if (held && settled && !pathStale) setHeld(null); }, [held, settled, pathStale]);

  function selectionFor(items: ConnectionEvidencePair[]): ConnectionEvidenceSelection {
    return { version: "connection-evidence-1", checkpointId: v.picked!.checkpointId, ...v.scope, pairs: items };
  }
  const pairs = v.picked ? [pair(v.picked.root, v.picked.partner.entity), ...(v.peer ? [pair(v.picked.partner.entity, v.peer.entity)] : [])] : [];
  const selection = v.picked ? selectionFor(pairs) : null;
  const legTitle = (a: ConnectionEntity, b: ConnectionEntity) => `${sourceName(a)} — ${sourceName(b)}`;
  const title = v.picked ? [sourceName(v.picked.root), sourceName(v.picked.partner.entity), ...(v.peer ? [sourceName(v.peer.entity)] : [])].join(" — ") : "";
  const listPending = base.busy || search !== rootSearch;
  const secondPending = second.busy || peerSearch !== secondSearch;
  // The largest partner is being chosen (one frame) or a copied path reopened: the dock and the second list are ghosts.
  const pickPending = !held && !picked && !linkError && !!topData?.items.length && (restoring || (!fromLink.current && !auto.current));
  const waitingSecond = !!v.picked && !v.secondTop && !second.error;
  const waiting = waitingSecond || pickPending;
  // Same-shape refreshes: the old rows stay, dimmed and inert, and a status floats under the header.
  const rootStale = !held && !!v.base && listPending;
  const secondStale = !held && !!v.second && secondPending;
  const fetching = !!held || (base.busy && !!v.base && v.base !== base.data) || (second.busy && !!v.second && v.second !== second.data);

  // The lede: the total, the partners, the years (the largest four's sum is the flow's to show: owner, 17 November 2026).
  const count = v.top?.pagination.totalPartners ?? 0;
  // One partner (UX audit Z5-37): the lede names it, the flow starts from it, one list (the partner's own).
  const onePartner = count === 1 && v.top?.items.length === 1 ? v.top.items[0]! : null;
  const years = v.top ? [year(v.top.summary.firstDate), year(v.top.summary.lastDate)].filter(Boolean) : [];
  // The lede's sum in both readings, laid out once: the sentence keeps its lines when the adjustment is turned, before
  // the lists are read again (owner, 10 December 2026: the page must not move).
  const bothTotals = v.top?.totals ?? null;
  // The lede's sum in each reading: an institution's total as it is; a firm's own, with its two parts when it won
  // contracts with other winners (connectionOwn over the reading's three sums).
  const ledeOf = (reading: "seap" | "real") => {
    const sums = bothTotals ? { totalExact: bothTotals[`${reading}Exact`], jointPartExact: bothTotals[`${reading}JointPart`], jointFullExact: bothTotals[`${reading}JointFull`] } : v.top?.summary ?? { totalExact: "0" };
    return midKind === "own" ? connectionOwn(sums) : { alone: 0, joint: 0, total: amount(sums) };
  };
  const ledeSeap = ledeOf("seap"), ledeReal = ledeOf("real");
  const ledeSum = (part: "alone" | "joint" | "total") => bothTotals ? <StillSum nominal={short(ledeSeap[part])} real={short(ledeReal[part])} /> : short(ledeSeap[part]);
  // Where the root stands among the chosen partner's partners (the second list leaves the root out). Among a firm's
  // institutions by the firm's own number at each, in words alone; among an institution's firms by their part of its
  // money, with the percentage, an estimate where the firm's part includes equal shares.
  const vp = v.picked;
  const rank = vp && v.secondTop ? 1 + v.secondTop.items.filter((i) => valueIn(i, rightKind) > valueIn(vp.partner, rightKind)).length : null;
  const rankWords = vp && rank !== null && secondTotal > 0 && rank <= v.secondTop!.items.length
    ? `${name(vp.root)} e ${rank === 1 ? "cel mai mare" : `al ${rank}-lea`} ${isAuthority ? "client" : "furnizor"} al ${isAuthority ? "firmei" : "instituției"} ${name(vp.partner.entity)}${rightKind === "own" ? "" : `, cu ${pct(valueIn(vp.partner, rightKind) / secondTotal)}${isEstimated(vp.partner) ? ` (${ESTIMATED_SHARES})` : ""}`}.`
    : null;
  // The chosen pair as its records are listed: each contract at its whole value, so what the firm won there alone and
  // with other winners (the same from either side of the pair).
  const pairOwn = (item: ConnectionPartner) => connectionOwn(item);
  const pairExact = (item: ConnectionPartner) => sumDecimalStrings([item.totalExact, `-${item.jointPartExact ?? "0"}`, item.jointFullExact ?? "0"]);
  /**
   * The two chosen pairs read together, after „Împreună:”. One firm's numbers at two institutions add up: each contract
   * is at one of them. Two firms' numbers at one institution do not, a contract they both won being whole in each:
   * their records are read together, that contract once (owner, 15 December 2026; useUnion), and the "?" says how many
   * such contracts there are. The "?" stays on the sum's line (a phone breaks the line before the sum).
   */
  const together = (first: ConnectionPartner, last: ConnectionPartner) => {
    const added = { records: records(first) + records(last), exact: sumDecimalStrings([pairExact(first), pairExact(last)]) };
    const once = union.data ? sharedOnceText(union.data.sharedContracts) : null;
    const tip = <Term tip title="De știut" text={`${isAuthority ? "Un furnizor comun" : "O instituție comună"} nu dovedește o relație între ${isAuthority ? "instituții" : "firme"}, proprietate comună sau o neregulă.${once ? ` ${once}` : ""}`} />;
    if (isAuthority) return <>{recordLabel(added.records)} · <span className="cx-keep"><Lei value={added.exact} /> {tip}</span></>;
    if (union.data) return <>{recordLabel(union.data.daRows + union.data.contracts)} · <span className="cx-keep"><StillSum nominal={<Lei value={union.data.seapExact} />} real={<Lei value={union.data.realExact} />} /> {tip}</span></>;
    if (!union.waiting) return <>— {tip}</>;
    // Until the answer, its room: it lies between the larger pair and the two added up, so it is about as long as
    // their sum written out (0.45em a character, this text's average).
    const room = (text: string) => `${(text.length * 0.45).toFixed(1)}em`;
    return <><G.Line inline w={room(recordLabel(added.records))} /> · <span className="cx-keep"><G.Line inline w={room(leiRounded(added.exact) ?? "")} /> {tip}</span></>;
  };
  const stale = held ? " g-stale" : "";
  // On a phone the list's page 1 starts at the fifth: the first four are named under the bar of shares (UX audit Z5-33).
  const legendRows = !onePartner && page === 1 && !rootSearch && v.base && v.top && v.base.items.length > 0 ? Math.min(4, v.base.items.length) : 0;
  const secondHead = vp ? (isAuthority ? `Cui mai vinde ${name(vp.partner.entity)}` : `Cine mai vinde la ${name(vp.partner.entity)}`) : "";
  // What each list's percentages are a share of (UX audit Z5-40): the two lists' totals differ.
  // Polish M4 (20 November 2026): the count names what it counts, and the "%" is said in words.
  // Only a list of an institution's firms has percentages; a firm's institutions have its two tones named instead.
  const rootShareWords = isAuthority ? `procentul: partea din ce a cumpărat ${currentName}` : "";
  const secondShareWords = vp && !isAuthority ? `procentul: partea din ce a cumpărat ${name(vp.partner.entity)}` : "";
  /** What stands after a list's count: the percentage in words, or a firm's two tones. */
  const listNote = (kind: Kind, words: string, data: ConnectionsResponse) => kind === "parts" ? ` · ${words}`
    : data.items.some((item) => connectionOwn(item).joint > 0) ? <> · <OwnKey /></> : null;
  /** The line's one explanation, after its words (which may be cut short): the estimate among parts, or a firm's second tone. */
  const listMark = (kind: Kind, data: ConnectionsResponse) => kind === "parts"
    ? data.items.some(isEstimated) && <Term tip title={ESTIMATED_SHARES_TIP.title} text={ESTIMATED_SHARES_TIP.text} />
    : data.items.some((item) => connectionOwn(item).joint > 0) && <Term tip title={WITH_OTHERS_TIP.title} text={WITH_OTHERS_TIP.text} />;
  const partnersWords = (n: number, suppliers: boolean, found: boolean) => suppliers
    ? `${countWords(n, "furnizor", "furnizori")}${found ? (n === 1 ? " găsit" : " găsiți") : ""}`
    : `${countWords(n, "instituție", "instituții")}${found ? (n === 1 ? " găsită" : " găsite") : ""}`;
  // A selection without any record (UX audit Z5-38): one sentence and one way out, instead of four messages and a search.
  const empty = !!v.top && v.top.items.length === 0;
  const emptyWords = `${scope.dataset === "da" ? "Nicio achiziție directă" : scope.dataset === "contracts" ? "Niciun contract prin proceduri" : "Nicio înregistrare"}${scope.yearFrom || scope.yearTo ? " în această perioadă" : ""}.`;
  // The other role of an entity that both buys and sells, its partners under the same channel and years (UX audit Z5-39).
  const otherRole: ConnectionRole = isAuthority ? "supplier" : "authority";
  const other = useConnections(bothRoles ? query({ entityId, role: otherRole, ...scope, page: 1 }) : null);

  return <div className="cx-shell">
    <EntityCrumb id={entityId} name={currentName} role={role} bothRoles={bothRoles} current="Legături" />
    {bothRoles && <nav className="cx-roles" aria-label="Rolul">
      {(["authority", "supplier"] as const).map((r) => {
        const n = r === role ? (v.top ? count : null) : other.data?.pagination.totalPartners ?? null;
        const words = n === null ? "" : countWords(n, r === "authority" ? "furnizor" : "instituție", r === "authority" ? "furnizori" : "instituții");
        const href = `/entitati/${entityId}/legaturi?${query({ rol: r === "authority" ? "autoritate" : "furnizor", ...scope })}`;
        return <Link key={r} href={href} aria-current={r === role ? "page" : undefined}>{r === "authority" ? "Cumpără · autoritate" : "Vinde · furnizor"}<span className="n">{words}</span></Link>;
      })}
    </nav>}
    <header className="cx-head">
      <div>
        <h1>Cum sunt legate?</h1>
        {v.top && empty ? null
          : v.top && onePartner
          ? <p className={`cx-lede${stale}`}>{isAuthority ? "Singurul furnizor" : "Singurul client"}: <b><EntityName id={onePartner.entity.id} role={onePartner.entity.role}>{name(onePartner.entity)}</EntityName></b> · {midKind === "own" ? ledeSum("total") : bothTotals ? <StillSum nominal={<Lei value={bothTotals.seapExact} />} real={<Lei value={bothTotals.realExact} />} /> : <Lei value={onePartner.totalExact} />}{years.length ? `, ${years[0]}${years[1] && years[1] !== years[0] ? `–${years[1]}` : ""}` : ""}.{ledeSeap.joint > 0 && <OwnLede alone={ledeSum("alone")} joint={ledeSum("joint")} />}</p>
          : v.top
          ? <p className={`cx-lede${stale}`}>{ledeSum("total")} {isAuthority ? "către" : "de la"} <b>{countWords(count, isAuthority ? "furnizor" : "instituție", isAuthority ? "furnizori" : "instituții")}</b>{years.length ? `, ${years[0]}${years[1] && years[1] !== years[0] ? `–${years[1]}` : ""}` : ""}.{ledeSeap.joint > 0 && <OwnLede alone={ledeSum("alone")} joint={ledeSum("joint")} />}</p>
          : <Ghost as="p" className={`cx-lede${base.error && !held ? " g-still" : ""}`} name="cx-lede" wait="client"><G.Line w="20em" /><G.Line w="6em" only="phone" /></Ghost>}
      </div>
      <div className="cx-scope" role="group" aria-label="Ce achiziții și ce ani">
        {/* A channel without any record is shown with its 0, not offered (UX audit Z5-38). */}
        <div className="cx-seg">{DATASETS.map((d) => {
          const none = d.value !== "all" && channels !== undefined && channels[d.value === "da" ? "da" : "contracts"] === 0;
          return <button key={d.value} type="button" aria-pressed={scope.dataset === d.value} disabled={none && scope.dataset !== d.value}
            title={none ? (d.value === "da" ? "Nicio achiziție directă înregistrată" : "Niciun contract prin proceduri înregistrat") : undefined}
            onClick={() => applyScope({ ...scope, dataset: d.value })}>{d.label}{none && <span className="cx-seg-n"> · 0</span>}</button>;
        })}</div>
        <PeriodButton scope={scope} onApply={(years) => applyScope({ dataset: scope.dataset, ...years })} />
      </div>
    </header>

    {/* A link that no longer matches the data: a neutral note and one way on (UX audit Z5-35). */}
    {linkError && <div className="cx-note" role="status"><p>Linkul nu se mai potrivește cu datele de acum. Alege din nou partenerul din listă.</p>
      <button type="button" onClick={() => { setLinkError(""); resetSelection(); }}>Alege din listă</button></div>}
    {base.error && !held ? <div className="cx-error" role="alert"><p>{base.error}</p><button type="button" onClick={base.retry}>Reîncearcă</button> {restart}</div> : <>
      {!v.top ? <StageGhost isAuthority={isAuthority} /> : <section className={`cx-stage${stale}`} aria-label="Fluxul banilor" aria-busy={held ? true : undefined} inert={held ? true : undefined}>
        {entity && v.top.items.length > 0
          ? <Flow key={query({ ...v.scope })} enter={rescoped ? "update" : "first"} root={entity} rootRole={role} items={v.top.items} total={total} joint={joint} count={count} picked={v.picked?.partner ?? null}
              second={v.secondTop} secondTotal={secondTotal} secondJoint={secondJoint} peer={v.peer} waiting={waiting}
              onPick={(i) => choose(i)} onPeer={choosePeer}
              onRest={() => rootList.current?.focus()} onSecondRest={() => secondList.current?.focus()} />
          : <div className="cx-empty"><h2>{emptyWords}</h2>
              {(scope.dataset !== "all" || scope.yearFrom || scope.yearTo) && <button type="button" className="cx-primary" onClick={() => applyScope({ dataset: "all" })}>Arată toate achizițiile</button>}</div>}

        {entity && v.top.items.length > 0 && <Strips root={entity} rootRole={role} items={v.top.items} total={total} joint={joint} count={count}
          picked={v.picked?.partner ?? null} second={v.secondTop} secondTotal={secondTotal} peer={v.peer} waiting={waiting} onPick={(i) => choose(i)} onPeer={choosePeer}
          onList={(which) => { showList(which); setTimeout(() => document.getElementById(which === "root" ? "cx-list-1" : "cx-list-2")?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }), 30); }} />}
        {/* The chosen path, its records and its saving. */}
        {!empty && <section className="cx-dock" ref={dock} aria-label="Legătura aleasă" tabIndex={-1}>
          {!vp ? (pickPending ? <DockGhost /> : <p className="cx-dock-hint">Alege {isAuthority ? "un furnizor" : "o instituție"} din flux sau din listă.</p>) : !v.peer ? <div className="cx-dock-one"><div className="cx-dock-text">
            <div className="cx-dock-path"><b>{name(vp.root)}</b><span>{isAuthority ? "a cumpărat de la" : "a vândut către"}</span><b><EntityName id={vp.partner.entity.id} role={vp.partner.entity.role}>{name(vp.partner.entity)}</EntityName></b></div>
            <div className="cx-dock-facts"><span className="amt"><Lei value={pairExact(vp.partner)} /></span>
              <span>{recordLabel(records(vp.partner))} · {vp.partner.firstDate ? `${date(vp.partner.firstDate)} – ${date(vp.partner.lastDate)}` : "fără date"}</span>
              {pairOwn(vp.partner).joint > 0 && <OwnFacts own={pairOwn(vp.partner)} />}
              {rankWords ? <span className="rank">{rankWords}</span> : waitingSecond && <RankGhost />}</div></div>
            <div className="cx-dock-acts"><button type="button" className="cx-primary" onClick={() => setSources({ selection: selection!, title })}>{sourceLabel(records(vp.partner))}</button>
              <ClipButton key={JSON.stringify(selection)} kind="query" spec={connectionEvidenceSpec(selection!)} label={title} snapshot={{ connection: selection }} />
              <CopyLink path={addressOf(vp, null, v.scope)} /></div>
          </div> : <>
            <div className="cx-dock-path"><b>{name(vp.root)}</b><span>și</span><b><EntityName id={v.peer.entity.id} role={v.peer.entity.role}>{name(v.peer.entity)}</EntityName></b>
              <span>{isAuthority ? "cumpără de la" : "vând către"}</span><b><EntityName id={vp.partner.entity.id} role={vp.partner.entity.role}>{name(vp.partner.entity)}</EntityName></b></div>
            <div className="cx-legs">{[{ item: vp.partner, a: vp.root }, { item: v.peer, a: v.peer.entity }].map(({ item, a }, index) => (
              <div className="cx-leg" key={index}><h3>{`${name(a)} — ${name(vp.partner.entity)}`}</h3><p className="amt"><Lei value={pairExact(item)} /></p>
                <p>{recordLabel(records(item))} · {item.firstDate ? `${date(item.firstDate)} – ${date(item.lastDate)}` : "fără date"}</p>
                {pairOwn(item).joint > 0 && <p><OwnFacts own={pairOwn(item)} /></p>}
                <button type="button" onClick={() => setSources({ selection: selectionFor([pairs[index]!]), title: legTitle(a, vp.partner.entity) })}>{sourceLabel(records(item))}</button></div>))}</div>
            {/* The caveat joins the line's (?) (owner, 17 November 2026; before: a sentence before „Împreună”). */}
            <p className="cx-dock-note">Împreună: {together(vp.partner, v.peer)}</p>
            <div className="cx-dock-acts"><button type="button" className="cx-primary" onClick={() => setSources({ selection: selection!, title })}>Sursele ambelor legături</button>
              <ClipButton key={JSON.stringify(selection)} kind="query" spec={connectionEvidenceSpec(selection!)} label={title} snapshot={{ connection: selection }} />
              <CopyLink path={addressOf(vp, v.peer, v.scope)} />
              <button type="button" className="cx-link" onClick={() => { setPeer(null); remember(picked, null); }}>← Doar {name(vp.root)} și {name(vp.partner.entity)}</button></div>
          </>}
        </section>}
      </section>}

      {/* The complete lists: any partner, by name or CUI, page by page (on a phone, the page itself). */}
      {vp || pickPending ? <div className={`cx-list-switch${stale}`} role="tablist" aria-label="Listele" inert={held ? true : undefined}>
        {!onePartner && <button type="button" role="tab" aria-selected={phoneList === "root"} onClick={() => showList("root")}>{isAuthority ? "Furnizorii" : "Instituțiile"} · {number(count)}</button>}
        <button type="button" role="tab" aria-selected={phoneList === "second"} onClick={() => showList("second")}>{isAuthority ? `Cui mai vinde` : "Cine mai vinde acolo"}{v.second ? ` · ${number(v.second.pagination.totalPartners)}` : <> · <Ghost as="span" name="cx-switch-count" wait="client" className={second.error ? "g-still" : undefined}><G.Line inline w="4ch" /></Ghost></>}</button>
      </div> : !v.top && <div className="cx-list-switch" aria-hidden="true" data-ghost="client" data-g="cx-list-switch">
        <span>{isAuthority ? "Furnizorii" : "Instituțiile"} · <G.Line inline w="3ch" /></span><span>{isAuthority ? `Cui mai vinde` : "Cine mai vinde acolo"} · <G.Line inline w="4ch" /></span>
      </div>}
      {!empty && <div id="cx-lists" className={`cx-lists show-${vp ? (onePartner ? "second" : phoneList) : "root"}${onePartner && vp ? " one" : ""}${stale}`} aria-busy={held ? true : undefined} inert={held ? true : undefined} data-motion={listAgain ? "settled" : undefined}>
        {!(onePartner && vp) && <section className="cx-list root" aria-labelledby="cx-list-1">
          <div className="cx-list-head"><h2 id="cx-list-1">{isAuthority ? "Toți furnizorii" : "Toate instituțiile"}</h2><span title={rootShareWords || undefined}>{v.base ? <><span className="cx-head-words">{partnersWords(v.base.pagination.totalPartners, isAuthority, !!rootSearch)}{listNote(midKind, rootShareWords, v.base)}{legendRows > 0 && <span className="cx-from5"> · de la al 5-lea</span>}</span>{listMark(midKind, v.base)}</> : <Ghost as="span" name="cx-count" wait="client"><G.Line w="9em" /></Ghost>}</span></div>
          <input ref={rootList} type="search" className="cx-search" maxLength={150} placeholder="Caută după nume sau CUI" aria-label={isAuthority ? "Caută un furnizor" : "Caută o instituție"} value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          <div aria-busy={listPending} className={rootStale ? "g-stale" : undefined} inert={rootStale || undefined}>
            {!v.base ? <ListGhost />
              : v.base.items.length ? <ListRows data={v.base} kind={midKind} total={total} largest={v.top?.items[0] ? valueIn(v.top.items[0], midKind) : 0} pickedId={vp?.partner.entity.id} onPick={(i) => choose(i)} label={isAuthority ? "Furnizorii" : "Instituțiile"} inLegend={legendRows} />
              : <p className="cx-empty-line">{rootSearch ? "Nicio potrivire. Încearcă o parte din nume sau codul fiscal." : "Nicio legătură în această selecție."}{search && <> <button type="button" className="cx-link" onClick={() => { setSearch(""); setPage(1); }}>Șterge căutarea</button></>}</p>}
          </div>
          {v.base && <Pager data={v.base} busy={listPending} onPage={setPage} head="cx-list-1" />}
        </section>}
        {vp ? <section className="cx-list second" aria-labelledby="cx-list-2">
          <div className="cx-list-head"><h2 id="cx-list-2" title={secondHead}>{secondHead}</h2><span title={secondShareWords || undefined}>{v.second ? (v.second.pagination.totalPartners === 0 && !peerSearch ? (isAuthority ? "nicio altă instituție" : "niciun alt furnizor") : <><span className="cx-head-words">{partnersWords(v.second.pagination.totalPartners, !isAuthority, !!peerSearch)}{listNote(rightKind, secondShareWords, v.second)}</span>{listMark(rightKind, v.second)}</>) : <Ghost as="span" name="cx-count-2" wait="client" className={second.error ? "g-still" : undefined}><G.Line w="9em" /></Ghost>}</span></div>
          {/* no partners and no search: no search box over an empty list (polish M4) */}
          {(v.second?.pagination.totalPartners !== 0 || peerSearch) && <input ref={secondList} type="search" className="cx-search" maxLength={150} placeholder="Caută după nume sau CUI" aria-label={isAuthority ? "Caută între celelalte instituții" : "Caută între ceilalți furnizori"} value={peerSearch} onChange={(e) => { setPeerSearch(e.target.value); setPeerPage(1); }} />}
          {second.error && !held ? <div className="cx-error" role="alert"><p>{second.error}</p><button type="button" onClick={second.retry}>Reîncearcă</button> {restart}</div> : <div aria-busy={secondPending} className={secondStale ? "g-stale" : undefined} inert={secondStale || undefined}>
            {!v.second ? <ListGhost />
              : v.second.items.length ? <ListRows data={v.second} kind={rightKind} total={secondTotal} largest={v.secondTop?.items[0] ? valueIn(v.secondTop.items[0], rightKind) : 0} pickedId={v.peer?.entity.id} onPick={choosePeer} label="Ceilalți parteneri" />
              : <p className="cx-empty-line">{peerSearch ? "Nicio potrivire. Încearcă alt nume sau șterge căutarea." : "Nu apar alți parteneri identificați în selecția aplicată."}</p>}
          </div>}
          {v.second && <Pager data={v.second} busy={secondPending} onPage={setPeerPage} head="cx-list-2" />}
        </section> : (pickPending || !v.top) && <section className="cx-list second" aria-hidden="true">
          <div className="cx-list-head"><h2><Ghost as="span" name="cx-list-2-head" wait="client"><G.Line w="72%" /></Ghost></h2><span><Ghost as="span" name="cx-count-2" wait="client" className={second.error ? "g-still" : undefined}><G.Line w="9em" /></Ghost></span></div>
          <span className="cx-search g-quiet" />
          <ListGhost />
        </section>}
      </div>}
    </>}

    {/* The method note floats over the page (owner, 20 November 2026; before: a fold that pushed it down). */}
    <HowNote title="Ce arată aceste legături și ce date includem" className="cx-method"><span className="how-n">Legăturile descriu achiziții înregistrate între o autoritate și un furnizor. Un partener comun este un punct de pornire pentru documentare; nu dovedește o relație de proprietate sau o neregulă.</span><span className="how-n">Includem achiziții directe cu valoare pozitivă de cel mult 2.000.000 lei și contracte cu valoare pozitivă, conform selecției standard a aplicației. Pragul de 2.000.000 lei este o regulă de filtrare a valorilor suspecte, nu un prag legal. Înregistrările fără valoare eligibilă nu intră în acest ecran.</span><span className="how-n">SEAP nu publică partea fiecărui câștigător al unui contract. La o firmă, un astfel de contract intră cu valoarea lui întreagă, arătată separat: {WITH_OTHERS}. Între firmele unei instituții, valoarea lui e împărțită egal, ca părțile să dea totalul instituției: o estimare. TED completează sursele, fără a adăuga din nou valoarea contractului.</span><span className="how-n">Perioada se aplică datei de finalizare. Fără limite de an includem și înregistrările fără dată; cu limite, acestea nu pot fi încadrate și sunt excluse. În flux, lățimea fiecărei benzi e valoarea ei; procentele sunt din ce a cumpărat {isAuthority ? "instituția" : "instituția aleasă"}.</span>
      {!!v.base?.excluded.rowCount && <span className="how-n">{countWords(v.base.excluded.rowCount, "înregistrare eligibilă", "înregistrări eligibile")}, în valoare de {leiRounded(v.base.excluded.totalExact)}, au un partener neidentificat sau aceeași identitate la ambele capete și nu apar în listă.</span>}
      {!!v.second?.excluded.rowCount && <span className="how-n">Pentru partenerul selectat, încă {countWords(v.second.excluded.rowCount, "înregistrare eligibilă", "înregistrări eligibile")} au un partener neidentificat sau aceeași identitate la ambele capete.</span>}
      <span className="how-n">{v.base?.checkpoint.validatedAt ? `Versiunea consultată a fost verificată tehnic la ${new Date(v.base.checkpoint.validatedAt).toLocaleDateString("ro-RO")}. Aceasta nu este data colectării achizițiilor.` : "Legăturile se încarcă doar dintr-o versiune verificată a datelor."} <Link href="/metodologie#acoperire">Surse, acoperire și limite</Link></span>
    </HowNote>
    {fetching && <FloatStatus>{held ? "Se încarcă legăturile…" : "Se încarcă lista…"}</FloatStatus>}
    {sources && <EvidenceDrawer spec={connectionEvidenceSpec(sources.selection)} connection={sources.selection} title={sources.title} onClose={() => setSources(null)} />}
  </div>;
}
