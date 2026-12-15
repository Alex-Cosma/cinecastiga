"use client";

import { useId, useState } from "react";
import { countWords, formatShare } from "../../../lib/ask/answer-text";
import { OFFERS_KNOWN_MIN, type MixResult, type MixRow } from "../../../lib/ask/facet-parts";
import { PROCEDURE_WORDS, PURCHASE_KIND_WORDS, VALUE_RANGES, valueWords, type Procedure, type PurchaseKind } from "../../../lib/ask/purchase";
import type { AskSpec } from "../../../lib/ask/spec";
import { formatRon } from "../../../lib/format";
import HelpTip from "../builder/HelpTip";
import Segmented from "../builder/Segmented";
import type { KitTip } from "../builder/kit-types";
import { useAnswerFact } from "./use-answer-fact";
import { G, Ghost } from "../../../components/ghost/Ghost";
import { useChartMotion } from "./chart-motion";
import { EstimateMark } from "./TotalLine";

/*
 * „Din care” under a total (plan §4.1, final stat §3.7): the same total by the
 * kind of purchase, the procedure (a direct acquisition is one), the size of
 * the whole purchase and, where at least a fifth of the contracts' value has a
 * known number of offers, the offers. Asked once the number is on screen
 * (part `mix`, use-answer-fact.ts). Each row of the first three tabs is a
 * button, „Doar acestea ›”, that asks the total again with that condition
 * (R8: › is another answer); the offers are only read. A tab whose condition
 * is chosen, or with one row, is not drawn.
 */

export type MixTab = "kind" | "procedure" | "size" | "offers";
const TABS: Record<MixTab, string> = { kind: "Tip", procedure: "Procedură", size: "Mărime", offers: "Concurență" };
const TIPS: Record<MixTab, KitTip> = {
  // The glossary's (plan §8): one text with the windows' and the breakdown's (?).
  kind: { id: "tip-achizitie" },
  procedure: { id: "procedura" },
  size: { id: "marimea-achizitiei" },
  offers: { title: "Numărul de oferte", text: "Doar pentru contractele găsite și în TED; achizițiile directe nu au ofertanți. „Nu știm” nu înseamnă fără concurență." },
};
const OFFER_LABELS: Record<string, string> = { one: "O singură ofertă", several: "Mai multe oferte", unknown: "Nu știm" };

/**
 * A row's tone, the same on its segment and its swatch (S4 review: `i % 4` gave „Achiziții directe” and „Alte
 * proceduri” one green): the channels' colours on the procedures (R7: --fk-da, shades of --fk-proc), one hue's ramp
 * on the sizes, the categories on the kinds and offers; what is not known hatched.
 */
const TONES: Record<MixTab, Record<string, string>> = {
  kind: { produse: "c1", servicii: "c2", lucrari: "c3", none: "unknown" },
  procedure: { da: "da", deschisa: "proc", simplificata: "proc2", negociere_fara_publicare: "proc3", altele: "proc4" },
  size: { 0: "size0", 1: "size1", 2: "size2", 3: "size3" },
  offers: { one: "c1", several: "c2", unknown: "unknown" },
};
export const mixTone = (tab: MixTab, value: string): string => TONES[tab][value] ?? "c4";

/** A row's name in its tab. */
export function mixLabel(tab: MixTab, value: string): string {
  if (tab === "kind") return value === "none" ? "Fără cod CPV" : PURCHASE_KIND_WORDS[value as PurchaseKind]?.label ?? value;
  if (tab === "procedure") return value === "da" ? "Achiziții directe" : PROCEDURE_WORDS[value as Procedure]?.label ?? value;
  if (tab === "size") return VALUE_RANGES[Number(value)]?.label ?? value;
  return OFFER_LABELS[value] ?? value;
}

/**
 * The question after „Doar acestea ›” on a row (the same keys the windows write: purchaseKind, the
 * direct acquisitions or a procedure of the contracts, the range of the size), and its words; null
 * for a row that is no condition (records without a code, the offers).
 */
export function mixOnly(spec: AskSpec, tab: MixTab, value: string): { spec: AskSpec; words: string } | null {
  const filters = { ...spec.filters };
  if (tab === "kind") {
    if (value === "none" || !PURCHASE_KIND_WORDS[value as PurchaseKind]) return null;
    filters.purchaseKind = value as PurchaseKind;
    return { spec: { ...spec, filters }, words: `Doar ${PURCHASE_KIND_WORDS[value as PurchaseKind].noun}` };
  }
  if (tab === "procedure") {
    if (value === "da") return { spec: { ...spec, dataset: "da", filters }, words: "Doar achizițiile directe" };
    if (!PROCEDURE_WORDS[value as Procedure]) return null;
    filters.procedure = value as Procedure;
    return { spec: { ...spec, dataset: "contracts", filters }, words: `Doar ${PROCEDURE_WORDS[value as Procedure].the}` };
  }
  if (tab === "size") {
    const range = VALUE_RANGES[Number(value)];
    if (!range) return null;
    delete filters.purchaseValueMin; delete filters.purchaseValueMax;
    if (range.purchaseValueMin !== undefined) filters.purchaseValueMin = range.purchaseValueMin;
    if (range.purchaseValueMax !== undefined) filters.purchaseValueMax = range.purchaseValueMax;
    return { spec: { ...spec, filters }, words: `Doar cele ${valueWords(range)}` };
  }
  return null;
}

/** The tabs drawn for this question and composition (final stat §3.7 „Se ascunde când”). */
export function mixTabs(spec: AskSpec, mix: Pick<MixResult, "kind" | "procedure" | "size" | "offers">): MixTab[] {
  const f = spec.filters, da = spec.dataset === "da";
  const tabs: MixTab[] = [];
  if (!f.purchaseKind && mix.kind.filter((r) => r.value !== "none").length > 1) tabs.push("kind");
  if (!f.procedure && !da && mix.procedure.length > 1) tabs.push("procedure");
  if (f.purchaseValueMin === undefined && f.purchaseValueMax === undefined && mix.size.length > 1) tabs.push("size");
  if (!da && mix.offers && mix.offers.known >= OFFERS_KNOWN_MIN) tabs.push("offers");
  return tabs;
}

/**
 * „Din care” while its composition is asked (owner, 6 November 2026: ghost loading): the head, the tabs' place, the bar
 * and the four rows of the first tab (the kinds and "Fără cod CPV"), in the real classes, so the box keeps its height when the rows arrive. The tabs and
 * the (?) are quiet replicas (inert). Also the stat answer's ghost (AskPanel StatGhost).
 */
export function MixGhost() {
  return <Ghost as="section" className="qb qb-mix" name="ask-mix" wait="client">
    <div className="qb-mix-top qb-tipwrap g-quiet" inert>
      <span className="qb-mix-head">Din care</span>
      <HelpTip tip={TIPS.kind} />
      <Segmented label="Din care" mode="tabs" size="sm" value="kind" options={(["kind", "procedure", "size"] as const).map((t) => ({ value: t, label: TABS[t] }))} />
    </div>
    <div className="qb-mix-bar g-block" aria-hidden="true" />
    <ul className="qb-mix-rows" aria-hidden="true">
      {["34%", "26%", "20%", "28%"].map((w, i) => <li key={i}><div className="qb-mix-row is-read">
        <span className="qb-mix-l"><i className="qb-mix-sw g-block" /><G.Line inline w={`calc(${w} - 18px)`} /></span>
        <span className="qb-mix-n"><G.Line inline w="24ch" /></span>
      </div></li>)}
    </ul>
  </Ghost>;
}

/**
 * `adjusted`: the total above is shown at the base year's prices (lib/sum-mode.ts); the composition follows it where it has that reading.
 * `estimated`: the selection keeps records by something of the firm (its seat or size, a person's firms): the rows
 * divide the kept firms' equal shares of the contracts with several winners, so they are marked as an estimate
 * (lib/ask/caveat-kinds.ts). One firm's own total and its rows hold its contracts whole: no mark.
 */
export default function StatMix({ spec, onOnly, adjusted = false, estimated = false }: { spec: AskSpec; onOnly: (next: AskSpec, words: string) => void; adjusted?: boolean; estimated?: boolean }) {
  const fact = useAnswerFact(spec, "mix", undefined, adjusted);
  const base = useId();
  const [chosen, setChosen] = useState<MixTab | null>(null);
  // The bar is revealed as one piece when the composition arrives. Another tab divides the same total again: a segment
  // is its place in the bar, so the same elements stay and their widths tween; one the tab adds grows from nothing.
  const motion = useChartMotion();
  if (fact.status === "loading") return <MixGhost />;
  // Esențial (lib/view-mode.ts): „Din care” is a second-level breakdown with narrower questions (owner, 18 November 2026);
  // its ghost (a Ghost, which takes no mark) goes by esential-intreaba.css.
  if (fact.status === "none") return <section className="qb qb-mix" aria-label="Din care" data-only="complet">
    <p className="qb-mix-head qb-tipwrap">Din care: {fact.precompute ? "nu e calculat pe această selecție" : "nu a putut fi calculat acum"}
      {fact.precompute && <> <HelpTip tip={{ title: "Din care", text: "Pe toată țara, cu un domeniu foarte mare, cu luni, cu sediul firmelor sau cu o plajă scrisă de mână, compoziția cere un calcul pregătit noaptea. Cifra de mai sus e completă." }} /></>}</p>
  </section>;
  const mix = fact.value;
  const tabs = mixTabs(spec, mix);
  if (!tabs.length) return null;
  const tab = chosen && tabs.includes(chosen) ? chosen : tabs[0]!;
  const rows: readonly MixRow[] = tab === "offers" ? mix.offers!.rows : mix[tab];
  const contracts = mix.procedure.filter((r) => r.value !== "da").reduce((t, r) => t + r.value_ron, 0);
  return <section className="qb qb-mix" aria-label="Din care" data-only="complet">
    <div className="qb-mix-top qb-tipwrap">
      <span className="qb-mix-head">Din care</span>
      {tabs.length === 1 && <span className="qb-mix-head">· {TABS[tab]}</span>}
      <HelpTip tip={TIPS[tab]} />
      {estimated && <EstimateMark />}
      {tabs.length > 1 && <Segmented label="Din care" mode="tabs" size="sm" value={tab} onChange={(value) => setChosen(value as MixTab)}
        options={tabs.map((t) => ({ value: t, label: TABS[t], controls: `${base}-p` }))} />}
    </div>
    <div id={`${base}-p`} role="tabpanel" aria-label={TABS[tab]}>
      <div className={`qb-mix-bar ${motion.entering ? "cm-x" : "is-shown"}`} aria-hidden="true" {...motion.root}>
        {rows.map((row, i) => <i key={i} className={`qb-mix-seg qb-mix-seg--${mixTone(tab, row.value)} cm-tw`} style={{ width: `${row.share * 100}%` }} />)}
      </div>
      <ul className="qb-mix-rows">
        {rows.map((row) => {
          const only = tab === "offers" ? null : mixOnly(spec, tab, row.value);
          // Each row's swatch is its segment's (the final's .st-sw): the bar reads row by row.
          const body = <>
            <span className="qb-mix-l"><i className={`qb-mix-sw qb-mix-seg--${mixTone(tab, row.value)}`} aria-hidden="true" />{mixLabel(tab, row.value)}</span>
            <span className="qb-mix-n">{countWords(row.n, "înregistrare", "înregistrări")} · {formatRon(row.value_ron)} · <b className="qb-num">{formatShare(row.share)}</b></span>
          </>;
          // „›” always shows the row is another answer (R8); its words appear on hover or focus (final stat §3.7).
          return <li key={row.value}>
            {only ? <button type="button" className="qb-mix-row" aria-label={`${only.words}: ${mixLabel(tab, row.value)}, ${formatShare(row.share)}`} onClick={() => onOnly(only.spec, only.words)}>
              {body}<span className="qb-mix-only" aria-hidden="true"><span className="qb-mix-only-w">Doar acestea</span><span className="qb-glyph">›</span></span>
            </button> : <div className={`qb-mix-row is-read${row.value === "unknown" ? " is-unknown" : ""}`}>{body}</div>}
          </li>;
        })}
      </ul>
      {/* UX audit Z3-27: said only when some offers are known („0,0%” said nothing). */}
      {tab === "procedure" && !tabs.includes("offers") && mix.offers && contracts > 0 && mix.offers.known > 0 && <p className="qb-mix-foot qb-tipwrap">
        Oferte cunoscute: {formatShare(mix.offers.known)} din valoarea contractelor <HelpTip tip={TIPS.offers} />
      </p>}
    </div>
  </section>;
}
