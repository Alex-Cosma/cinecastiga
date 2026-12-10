import type { ReactNode } from "react";
import Link from "next/link";
import Term from "./Term";
import CollectionHistory from "./CollectionHistory";
import BothReadings from "./discover/BothReadings";
import { coverageDate, getCoverage, type Dataset, type Observation } from "@/lib/coverage";
import { coverageRealSum, coverageSumsReading, type CoverageSum } from "@/lib/coverage-real";
import { formatExactDecimal, formatInt, formatRon } from "@/lib/format";
import { takesDe } from "@/lib/ro-count";
import {getProcessingFreshness} from '@/lib/processing-freshness';

const LABELS: Record<Dataset, string> = { da: "Achiziții directe", contracts: "Contracte prin proceduri", ted: "Publicații TED" };
const n = (value: string | undefined) => value === undefined ? "necunoscut" : formatInt(Number(value));
/** Audit F10: how each stream's "complet până la" day is established (apps/ingestion normalize/coverage.ts). */
const COMPLETE_RULE: Record<Dataset, string> = {
  da: "ultima zi dintr-un șir neîntrerupt de zile colectate integral de colectarea continuă, fără cereri rămase în așteptare, eșuate sau amânate",
  contracts: "sfârșitul ultimei luni încheiate cu cel puțin 90% din numărul de contracte al aceleiași luni de anul trecut; lunile de după sunt provizorii, pentru că SEAP publică multe contracte la câteva săptămâni sau luni după semnare",
  ted: "data celui mai nou pachet zilnic TED arhivat sau ultima zi a celui mai nou import TED încheiat",
};

/**
 * The footer's „Date” (owner, 19 November 2026: one tidy list instead of a paragraph, a link, a grey line and another
 * link): what the data are and how fresh, label by label, then the two ways further.
 */
function SummaryFrame({ rows, more }: { rows: ReactNode; more?: ReactNode }) {
  return <div className="coverage-summary">
    <dl>
      <div><dt>Surse</dt><dd>e-licitatie.ro (SEAP / SICAP) · TED · bilanțuri MF · registrul ONRC</dd></div>
      <div><dt>Hărți</dt><dd>GADM · ANCPI · INS&nbsp;SIRUTA</dd></div>
      {rows}
    </dl>
    <ul>
      <li><Link href="/metodologie#acoperire">Surse, acoperire și{"\u00a0"}actualizare{"\u00a0"}→</Link></li>
      {more}
    </ul>
  </div>;
}

/** The same list while the dates are on their way. */
export function CoverageSummaryGhost({ line }: { line: ReactNode }) {
  return <SummaryFrame rows={<><div><dt>Date la</dt><dd>{line}</dd></div><div><dt>Semnale la</dt><dd>{line}</dd></div></>} />;
}

export async function CoverageSummary() {
  const coverage = await getCoverage();
  const excluded=coverage?.observations.find(o=>o.dataset==='contracts')?.observation.temporarily_excluded_groups;
  const freshness=await getProcessingFreshness();
  return <SummaryFrame
    rows={<>
      <div><dt>Date la</dt><dd>{coverage?.observations.length
        ? <>{coverageDate(coverage.observations[0]?.calculated_at)} <Term tip title="Completitudine" text="Completitudinea surselor nu este confirmată; vezi acoperirea." /></>
        : "inventarul nu a fost încă recalculat"}</dd></div>
      {freshness?.riskAt && <div><dt>Semnale la</dt><dd>{coverageDate(freshness.riskAt)}</dd></div>}
    </>}
    more={excluded && Number(excluded)>0 ? <li><Link href="/metodologie/excluderi">{Number(excluded) === 1 ? "Un grup exclus" : `${n(excluded)} ${takesDe(Number(excluded)) ? "de " : ""}grupuri excluse`} temporar din{"\u00a0"}totaluri{"\u00a0"}→</Link></li> : null}
  />;
}

export default async function DataCoverage() {
  const data = await getCoverage();
  if (!data?.observations.length) return <p className="note">Inventarul datelor nu a fost încă recalculat. Nu putem confirma perioada sau completitudinea surselor din acest instantaneu.</p>;
  const years = [...new Set(data.years.map(row => row.year))].sort((a, b) => b - a);
  // The inventory's sums in both readings (lib/coverage-real.ts): each as SEAP states it and, where processing stored
  // its twin for the current base year, at that year's prices; without a twin it is written once, as it is.
  // Turning the adjustment must not move the page (owner, 10 December 2026): a row with sums is laid out in both
  // readings, one over the other (BothReadings), so a sum with fewer digits or decimals never changes the row's lines.
  const both = (o: Observation, row: (sum: (key: CoverageSum) => string) => ReactNode) => {
    const stated = (key: CoverageSum) => `${formatExactDecimal(o[key])} lei`;
    if (coverageSumsReading(o) !== "ajustat") return row(stated);
    return <BothReadings nominal={row(stated)} real={row((key) => `${formatExactDecimal(coverageRealSum(o, key))} lei`)} />;
  };
  return <div className="coverage-data">
    <p>Inventarul de mai jos descrie înregistrările disponibile în aplicație. Capetele intervalului arată cele mai vechi și cele mai recente date observate; ele nu confirmă că fiecare zi sau fiecare autoritate este acoperită.</p>
    <p>„Complet până la” este ultima zi pe care o considerăm completă pentru fiecare sursă, recalculată la fiecare actualizare nocturnă. Înregistrările de după ea sunt provizorii. În Întreabă, graficele pe ani și comparațiile dintre ani marchează cu „*” un an cu contracte provizorii.</p>
    <div className="coverage-grid">
      {data.observations.map(({ dataset, observation: o, calculated_at }) => <article key={dataset} className="coverage-source" style={{ position: "relative" }}>
        {/* While sums are adjusted (lib/sum-mode.ts): a card whose sums have no twin it can trust says „neajustat”, in
            its corner and out of the flow, so it adds no line and wraps none. */}
        {coverageSumsReading(o) === "neajustat" && <span className="sum-kept sum-kept-corner" data-sum="ajustat">neajustat</span>}
        <h3>{LABELS[dataset]}</h3>
        <p className="coverage-number">{n(o.available)} <span>{dataset === "ted" ? "publicații" : "înregistrări sursă"}</span></p>
        <dl>
          <div><dt>Interval observat</dt><dd>{coverageDate(o.date_from)} — {coverageDate(o.date_to)}</dd></div>
          {o.complete_until !== undefined && <div><dt>Complet până la</dt><dd>{o.complete_until ? coverageDate(o.complete_until) : "neconfirmat"}</dd></div>}
          {o.included !== undefined && <div><dt>{dataset === "da" ? "Incluse în totaluri" : "Contracte distincte incluse"}</dt><dd>{n(o.included)}</dd></div>}
          {o.allocations !== undefined && <div><dt>Rânduri contract–furnizor</dt><dd>{n(o.allocations)}</dd></div>}
          <div><dt>Fără dată</dt><dd>{n(o.missing_date)}</dd></div>
          {o.implausible_date !== undefined && <div><dt>Dată sursă improbabilă (înainte de 2018), fără an atribuit</dt><dd>{n(o.implausible_date)}</dd></div>}
          {/* Contracts use the CPV of their award notice (audit F38); the contract record's own CPV field is never filled. */}
          {dataset === "contracts"
            ? o.missing_notice_cpv !== undefined && <div><dt>Fără CPV în anunțul de atribuire</dt><dd>{n(o.missing_notice_cpv)}</dd></div>
            : <div><dt>Fără CPV</dt><dd>{n(o.missing_cpv)}</dd></div>}
          {o.missing_raw !== undefined && <div><dt>Fără document brut arhivat</dt><dd>{n(o.missing_raw)}</dd></div>}
          {o.missing_currency !== undefined && <div><dt>Înregistrări sursă fără monedă</dt><dd>{n(o.missing_currency)}</dd></div>}
          {o.non_additive_amendments !== undefined && <div><dt>Publicații de acte adiționale, neadăugate în totaluri</dt><dd>{n(o.non_additive_amendments)}</dd></div>}
          {o.unverified_contract_type !== undefined && <div><dt>Tip contrazis de titlu, în afara totalurilor</dt><dd>{n(o.unverified_contract_type)}</dd></div>}
          {/* Audit F08: how much rests on the legacy title rule, in all and inside the totals.
              The sum covers only the rows with a verifiable value in lei; the others are counted apart. */}
          {o.title_classified !== undefined && <div><dt>Contracte fără tip SEAP arhivat, încadrate după titlu ca contract, subsecventă sau acord-cadru</dt><dd>{both(o, (sum) => <>{n(o.title_classified)}{o.title_classified_valued !== undefined && o.title_classified_value !== undefined && Number(o.title_classified_valued) > 0 ? <>{` · ${n(o.title_classified_valued)} cu sumă verificabilă în lei: `}{sum("title_classified_value")}</> : ""}{o.title_classified_without_ron_value !== undefined && Number(o.title_classified_without_ron_value) > 0 ? ` · ${n(o.title_classified_without_ron_value)} fără sumă verificabilă în lei` : ""}{o.title_classified_included !== undefined && Number(o.title_classified) > 0 ? <>{` · în totaluri: ${n(o.title_classified_included)}`}{o.title_classified_included_value !== undefined && Number(o.title_classified_included) > 0 ? <>{" · "}{sum("title_classified_included_value")}</> : ""}</> : ""}</>)}</dd></div>}
          {o.framework_publications !== undefined && <div><dt>Publicații de plafoane, separate de totaluri</dt><dd>{n(o.framework_publications)}</dd></div>}
          {o.frameworks_without_identified_calloffs !== undefined && <div><dt>Publicații de plafoane fără comenzi identificate pentru același lot</dt><dd>{n(o.frameworks_without_identified_calloffs)}</dd></div>}
          {o.above_value_cap_counted !== undefined && <div><dt>Contracte peste {o.value_cap ? formatRon(Number(o.value_cap)) : "1 mld. lei"} incluse în totaluri</dt><dd>{both(o, (sum) => <>{n(o.above_value_cap_counted)}{o.above_value_cap_counted_value !== undefined && Number(o.above_value_cap_counted) > 0 ? <>{" · "}{sum("above_value_cap_counted_value")}</> : ""}</>)}</dd></div>}
          {o.above_value_cap !== undefined && <div><dt>Contracte peste {o.value_cap ? formatRon(Number(o.value_cap)) : "1 mld. lei"}, altfel eligibile, ținute în afara totalurilor (valoare contrazisă de anunț sau semnalată ca greșită)</dt><dd>{both(o, (sum) => <>{n(o.above_value_cap)}{o.above_value_cap_value !== undefined && Number(o.above_value_cap) > 0 ? <>{" · "}{sum("above_value_cap_value")}</> : ""}</>)}</dd></div>}
          {o.value_held_under_cap !== undefined && Number(o.value_held_under_cap) > 0 && <div><dt>Contracte sub {o.value_cap ? formatRon(Number(o.value_cap)) : "1 mld. lei"} ținute în afara totalurilor ca eroare probabilă a valorii din sursă (rămân în liste, marcate)</dt><dd>{both(o, (sum) => <>{n(o.value_held_under_cap)}{o.value_held_under_cap_value !== undefined ? <>{" · "}{sum("value_held_under_cap_value")}</> : ""}</>)}</dd></div>}
          {o.winner_is_authority !== undefined && <div><dt>Contracte în care singurul câștigător înregistrat este chiar autoritatea, fără furnizor cunoscut, separate de totaluri</dt><dd>{both(o, (sum) => <>{n(o.winner_is_authority)}{o.winner_is_authority_value !== undefined && Number(o.winner_is_authority) > 0 ? <>{" · "}{sum("winner_is_authority_value")}</> : ""}</>)}</dd></div>}
          {o.supplier_is_authority !== undefined && <div><dt>Achiziții directe în care furnizorul înregistrat este chiar autoritatea, incluse doar în totalul autorității</dt><dd>{both(o, (sum) => <>{n(o.supplier_is_authority)}{o.supplier_is_authority_value !== undefined && Number(o.supplier_is_authority) > 0 ? <>{" · "}{sum("supplier_is_authority_value")}</> : ""}</>)}</dd></div>}
          {o.temporarily_excluded_groups !== undefined && <div><dt><Link href="/metodologie/excluderi">Grupuri excluse temporar · motive și surse</Link></dt><dd>{n(o.temporarily_excluded_groups)}</dd></div>}
          {o.temporarily_excluded_financial_groups !== undefined && <div><dt>Dintre acestea, cu sume altfel eligibile</dt><dd>{n(o.temporarily_excluded_financial_groups)}</dd></div>}
          {o.temporarily_excluded_publications !== undefined && <div><dt>Înregistrări sursă din aceste grupuri</dt><dd>{n(o.temporarily_excluded_publications)}</dd></div>}
          {o.results !== undefined && <div><dt>Rezultate de lot</dt><dd>{n(o.results)}</dd></div>}
          {o.unknown_competition !== undefined && <div><dt>Rezultate fără număr de oferte</dt><dd>{n(o.unknown_competition)}</dd></div>}
          {o.unverified !== undefined && <div><dt>Publicații cu interpretare de reverificat</dt><dd>{n(o.unverified)}</dd></div>}
        </dl>
        {o.complete_until !== undefined && <p className="note">Complet până la: {COMPLETE_RULE[dataset]}.</p>}
        {dataset === "contracts" && <p className="note">Pentru căutări, totaluri și gruparea pe domenii folosim CPV-ul anunțului de atribuire. Plafoanele nu sunt comenzi. Lipsa subsecventelor înseamnă acoperire incompletă, nu cheltuieli zero. Numărăm publicațiile sursă; categoriile de excludere se pot suprapune.</p>}
        <p className="note">Inventar recalculat: {coverageDate(calculated_at)}</p>
      </article>)}
    </div>
    <details className="data-context">
      <summary>Verifică distribuția înregistrărilor pe ani</summary>
      <p>Număr de înregistrări sursă, înaintea excluderilor din totaluri. „—” înseamnă că nu avem înregistrări datate pentru acel an, nu că nu au existat achiziții.</p>
      <div className="ask-tablewrap"><table className="rank coverage-years"><thead><tr><th scope="col">An</th>{Object.values(LABELS).map(label => <th key={label} scope="col" className="num">{label}</th>)}</tr></thead><tbody>
        {years.map(year => <tr key={year}><th scope="row">{year}</th>{(Object.keys(LABELS) as Dataset[]).map(src => <td key={src} className="num">{data.years.find(row => row.src === src && row.year === year)?.n ? n(data.years.find(row => row.src === src && row.year === year)!.n) : "—"}</td>)}</tr>)}
      </tbody></table></div>
    </details>
    <details className="data-context">
      <summary>Când au fost colectate și prelucrate datele?</summary>
      <p>O colectare reușită poate acoperi doar o fereastră sau un lot de autorități. Data ei nu dovedește că întregul istoric este complet sau că înregistrările au ajuns deja în totalurile afișate.</p>
      <CollectionHistory collector={data.collector} collections={data.collections} />
      {data.normalized.length > 0 && <details><summary>Jurnalul prelucrării surselor</summary><ul>{data.normalized.map(row => <li key={row.transform}>{row.transform}: {coverageDate(row.updated_at)}</li>)}</ul></details>}
    </details>
    <p className="note">Bilanțurile MF oferă context pe anul raportării. Datele ONRC descriu reprezentanții din registrul importat, fără a reconstrui istoricul conducerii. Un câmp necunoscut rămâne necunoscut; nu este tratat ca zero sau ca absență a unui risc.</p>
  </div>;
}
