"use client";

import EntityName, { linkNames } from "../../components/EntityName";
import { tidyName } from "../../lib/tidy-name";
import { formatRon } from "@/lib/format";
import { countWords } from "@/lib/ask/answer-text";
import type { SankeyData } from "@/lib/ask/sankey-shared";
import type { AskSpec } from "@/lib/ask/spec";
import { useAnswerEvidence } from "./AnswerEvidence";
import HelpTip from "./builder/HelpTip";
import RowMenu, { type RowAction } from "./answer/RowMenu";
import { entityRowActions } from "./answer/row-actions";
import { exclusionBlocked } from "@/lib/ask/filters/exclusions";
import type { FilterSpec } from "@/lib/ask/filters/types";
import { flowGeometry, partnerDomainsWords, sankeyView, type FlowNode, type SankeyView } from "./sankey-answer";
import Term from "../../components/Term";
import { ESTIMATED_SHARES, ESTIMATED_SHARES_TIP, WITH_OTHERS_TIP } from "../../lib/consortium";
import { useChartMotion } from "./answer/chart-motion";
import "./relations.css";

/*
 * The flow's answer (plan §4.9 P6–P8; final sankey §3.9–§3.10, §4; kit §6
 * sankey): the partners the question shows and their rest on the left, the
 * five domains and theirs on the right, a band for each flow, each node with
 * its value, share and records and a "⋯" with „Vezi înregistrările →”,
 * „Scoate din calcul −” and „Detaliază ›” (a domain); a partner's name is
 * its page (owner, 2 November 2026). Contracts with several winners (owner,
 * 15 December 2026): around a firm read as its own numbers, a partner's bar
 * has two parts (alone, and the whole value won with other winners, lighter
 * inside an outline), named once under the flow; around an institution a firm
 * whose value holds equal shares says „estimat”, with the firms it shares
 * contracts with. Under 560 px, and in „Tabel”, the partners
 * are a list with their domains in words. No category palette: partners in
 * the accent, domains in slate, rests dotted (final §3.10).
 */

export interface SankeyAnswerProps {
  data: SankeyData;
  spec: AskSpec;
  /** „Vizual | Tabel”: the table is the partners' list (final §4 „Accesibilitate”). */
  layout?: "visual" | "table";
  /** A domain one level down (the same question with that code: a new answer, kept in the thread). */
  deeperHref?: (code: string) => string;
}

export default function SankeyAnswer({ data, spec, layout = "visual", deeperHref }: SankeyAnswerProps) {
  const evidence = useAnswerEvidence();
  const view = sankeyView(data, spec);
  const menu = (node: FlowNode, side: "partner" | "domain", index: number): RowAction[] => {
    const records = evidence ? () => evidence.open(undefined, node.scope, node.scopeLabel) : undefined;
    if (node.rest) return records ? [{ id: "records", label: "Vezi înregistrările", glyph: "→", onSelect: records }] : [];
    if (side === "partner") return entityRowActions(spec, { id: node.id, name: node.full }, {
      ...(records ? { records } : {}), ...(evidence?.exclude ? { exclude: () => evidence.exclude!({ id: node.id, name: node.full }, index) } : {}),
    });
    // A domain (final §3.9): its records, one level down, or out of the calculation (a labelled CPV exclusion).
    const blocked = exclusionBlocked(spec as unknown as FilterSpec);
    return [
      ...(records ? [{ id: "records", label: "Vezi înregistrările", glyph: "→" as const, onSelect: records }] : []),
      ...(node.deeper && deeperHref ? [{ id: "deeper", label: "Detaliază", glyph: "›" as const, href: deeperHref(node.deeper) }] : []),
      ...(evidence?.exclude ? [{ id: "exclude", label: "Scoate din calcul", glyph: "−" as const, onSelect: () => evidence.exclude!({ id: node.id, name: node.full, field: "cpv" }, index), ...(blocked ? { disabled: blocked } : {}) }] : []),
    ];
  };
  return <div className="qb qb-sankey">
    {layout === "visual" && <FlowChart view={view} menu={menu} />}
    <div className={`qb-flow-list${layout === "table" ? " is-table" : ""}`} role="list" aria-label="Partenerii">
      {view.partners.map((node, i) => {
        const max = Math.max(...view.partners.map((p) => p.value), 1);
        const actions = menu(node, "partner", i);
        return <div key={node.id} className={`qb-arow qb-flow-row${node.rest ? " is-rest" : ""}`} role="listitem" tabIndex={-1} data-qb-arow="">
          <div className="qb-flow-row-main">
            <div className="qb-arow-name">{node.rest ? node.full : <EntityName id={node.id}>{node.full}</EntityName>}</div>
            {node.withOthers && !node.rest
              ? <span className="qb-flow-bar qb-flow-bar--own" style={{ width: `${Math.max(2, node.value / max * 100)}%` }} aria-hidden="true">
                  {node.withOthers < node.value && <i className="is-alone" style={{ flexGrow: node.value - node.withOthers }} />}
                  <i className="is-joint" style={{ flexGrow: node.withOthers }} />
                </span>
              : <span className={`qb-flow-bar${node.rest ? " is-rest" : ""}`} style={{ width: `${Math.max(2, node.value / max * 100)}%` }} aria-hidden="true" />}
            <small className="qb-flow-row-domains">{partnerDomainsWords(view, node.id)}</small>
            {(node.estimated || node.joint) && <small className="qb-flow-row-joint qb-tipwrap">
              {node.estimated && <Estimated />}{node.estimated && node.joint ? " · " : ""}{node.joint && node.jointNames ? linkNames(node.joint, node.jointNames) : node.joint}
            </small>}
          </div>
          <div className="qb-arow-val">
            <span className="qb-num">{formatRon(node.value)}</span>
            <small>{node.share} · {node.facts}</small>
            {evidence && <button type="button" className="qb-rec qb-flow-rec" aria-label={`Înregistrările: ${tidyName(node.full)}`}
              onClick={() => evidence.open(undefined, node.scope, node.scopeLabel)}>{countWords(node.count, "înregistrare", "înregistrări")}<span className="qb-glyph" aria-hidden="true">→</span></button>}
          </div>
          {actions.length > 0 && <RowMenu name={tidyName(node.full)} actions={actions} only="complet" />}
        </div>;
      })}
    </div>
    {/* The two parts of a firm's own bars, named once; the one explanation of the second is on its "?". */}
    {view.joint && <p className="qb-flow-note qb-tipwrap">
      <span className="qb-nowrap"><i className="qb-own-sw is-alone" aria-hidden="true" />singură</span>{" "}
      <span className="qb-nowrap"><i className="qb-own-sw" aria-hidden="true" />{view.joint}<HelpTip tip={WITH_OTHERS_TIP} /></span>
    </p>}
  </div>;
}

/** „estimat”: the value holds equal shares of contracts with several winners; the word is its own explanation's button. */
function Estimated() {
  return <Term tip hold="line" title={ESTIMATED_SHARES_TIP.title} text={ESTIMATED_SHARES_TIP.text}>{ESTIMATED_SHARES}</Term>;
}

/**
 * The flow over 560 px (final §3.10): the bands in an SVG stretched to the width (heights in px, so the HTML
 * labels beside them line up), the partners' labels on the left and the domains' on the right, each with its
 * "⋯". Bands are neutral; a band's title says its two ends and its value.
 */
function FlowChart({ view, menu }: { view: SankeyView; menu: (node: FlowNode, side: "partner" | "domain", index: number) => RowAction[] }) {
  // The bands are revealed left to right when the flow first shows, from the partners to the domains; the node bars
  // and the labels are in place. A new answer's bands fade in as a whole (keyed by what they draw): ribbons morphing
  // into other ribbons would draw flows that never were (owner, 6 November 2026).
  const motion = useChartMotion();
  const geo = flowGeometry(view);
  const drawn = geo.bands.map((band) => `${band.link.partner}>${band.link.domain}:${band.link.value}`).join("|");
  const W = 100, BAR = 1.6;
  const path = (y0: number, h0: number, y1: number, h1: number) => {
    const x0 = BAR, x1 = W - BAR, mx = W / 2;
    return `M ${x0} ${y0} C ${mx} ${y0}, ${mx} ${y1}, ${x1} ${y1} L ${x1} ${y1 + h1} C ${mx} ${y1 + h1}, ${mx} ${y0 + h0}, ${x0} ${y0 + h0} Z`;
  };
  const labels = (nodes: readonly FlowNode[], side: "partner" | "domain", at: Map<string, { y: number; h: number }>) => nodes.map((node, i) => {
    const pos = at.get(node.id)!, actions = menu(node, side, i);
    return <div key={node.id} className={`qb-flow-label${node.rest ? " is-rest" : ""}`} role="listitem" style={{ top: pos.y + pos.h / 2 }}>
      <div className="qb-flow-label-text">
        {side === "partner" && !node.rest
          ? <EntityName id={node.id} className="qb-flow-name" title={tidyName(node.full)}>{node.name}</EntityName>
          : <span className="qb-flow-name" title={tidyName(node.full)}>{node.name}</span>}
        <span className="qb-flow-fig">{formatRon(node.value)} · {node.share}{side === "partner" && node.estimated && <> · <Estimated /></>}</span>
        <span className="qb-flow-facts">{node.single ?? node.facts}</span>
      </div>
      {actions.length > 0 && <RowMenu name={tidyName(node.full)} actions={actions} only="complet" />}
    </div>;
  });
  return <div className="qb-flow" style={{ height: geo.height }} {...motion.root}>
    <div className="qb-flow-side qb-flow-left" role="list" aria-label="Partenerii">{labels(view.partners, "partner", geo.left)}</div>
    <svg className="qb-flow-svg" style={{ height: geo.height }} viewBox={`0 0 ${W} ${geo.height}`} preserveAspectRatio="none" role="img" aria-label="Partenerii și domeniile, după valoare">
      <g key={drawn} ref={motion.join} className={motion.enter("cm-x")}>
        {/* A band is its partner → domain flow, not its place in the list. */}
        {geo.bands.map((band) => <path key={`${band.link.partner}→${band.link.domain}`} className="qb-flow-band" d={path(band.y0, band.h0, band.y1, band.h1)}>
          <title>{`${band.link.label}\n${formatRon(band.link.value)}`}</title>
        </path>)}
      </g>
      {view.partners.map((node) => {
        const p = geo.left.get(node.id)!;
        // A firm's own numbers: the node is what it won alone, then, lighter inside its outline, what it won with other winners.
        const joint = node.withOthers && !node.rest && node.value > 0 ? p.h * node.withOthers / node.value : 0;
        return <g key={node.id}>
          {p.h - joint > 0 && <rect x={0} y={p.y} width={BAR} height={p.h - joint} className={`qb-flow-node qb-flow-node--p${node.rest ? " is-rest" : ""}`} />}
          {joint > 0 && <rect x={0} y={p.y + p.h - joint} width={BAR} height={joint} className="qb-flow-node qb-flow-node--p is-joint" />}
        </g>;
      })}
      {view.domains.map((node) => { const p = geo.right.get(node.id)!; return <rect key={node.id} x={W - BAR} y={p.y} width={BAR} height={p.h} className={`qb-flow-node qb-flow-node--d${node.rest ? " is-rest" : ""}`} />; })}
    </svg>
    <div className="qb-flow-side qb-flow-right" role="list" aria-label="Domeniile">{labels(view.domains, "domain", geo.right)}</div>
  </div>;
}
