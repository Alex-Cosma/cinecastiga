import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ABA_NONE, BUZAU_URBAN, BUZAU_URBAN_STORED, CLUJ_2026, ORADEA_FRAMEWORK, SARAIU_EXCLUDED, TIMISOARA_UNDATED, factSpec,
} from "../../lib/ask/fixtures/fact-check-screen";
import type { FactCheckData } from "../../lib/ask/fact-check-shared";
import type { AskSpec } from "../../lib/ask/spec";
import { answerCsv } from "./answer-csv";
import { AnswerEvidence } from "./AnswerEvidence";
import FactCheckAnswer, { factLead, wholeRelationSpec } from "./FactCheckAnswer";

/*
 * fact_check-2 as markup (plan §4.10, final fact_check §4–§5): the three
 * verdicts with their lines, the identity, the weight, the profile and its
 * sources, "De reținut", the list, the edge answers, and the shown CSV; the
 * firm's own total with its two parts, the estimate mark on the buyer's side
 * and a record's other winners (owner, 15 December 2026). The
 * clicks that open the drawer, the person's firms and the phone layout are
 * checked in the browser (par-f6a/factcheck/flow.mjs).
 */

/** The visible words: the (?) tips' definitions (also the ones written in lines) and marks left out. */
const text = (markup: string) => markup.replace(/<span class="tip-(?:li|p)">[^<]*<\/span>/g, "").replace(/<span[^>]*role="tooltip"[^>]*>.*?<\/span>(<\/span>)?/g, " ").replace(/<span class="term-mark"[^>]*>\?<\/span>/g, " ")
  .replace(/<span class="d-sr-only">[^<]*<\/span>/g, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").replace(/ ([:,])/g, "$1").trim();
const open = vi.fn();
const render = (fact: FactCheckData, spec?: AskSpec, onWider?: (next: AskSpec) => void): string => {
  const block = createElement(FactCheckAnswer, { fact, spec: spec ?? factSpec(fact), onWider: onWider ?? (() => undefined) });
  return renderToStaticMarkup(createElement(AnswerEvidence.Provider, { value: { open } }, block as ReactNode));
};
afterEach(() => vi.clearAllMocks());

describe("the verification's answer", () => {
  it("says „Da” with the records, the value, the months and the last day, then the two entities by CUI and county", () => {
    const shown = text(render(BUZAU_URBAN));
    // The total is the firm's own at this buyer, its two parts said once under it; then the months and the last day.
    expect(shown).toMatch(/^Da .*58 de înregistrări · 98 mil\. lei valoare înregistrată singură 18,3 mil\. lei cu alți câștigători 79,6 mil\. lei → iul\. 2018 – iun\. 2026 · ultima: 11\.06\.2026 Municipiul Buzău/);
    // The records open from the answer's own "Vezi cele 58 de înregistrări" (AskPanel): no second button with the same words.
    expect(shown).not.toContain("Vezi cele");
    // The verdict's (?) opens over the whole row, not over the 86 px box.
    expect(render(BUZAU_URBAN)).toContain('class="fc-verdict-row qb-tipwrap"');
    expect(shown).toContain("Municipiul Buzău · CUI 4233874 · Buzău");
    expect(shown).toContain("Urban Scope · CUI 35752863 · București");
    // The firm's side compares its own totals; the buyer's side divides the buyer's money between firms: an estimate, marked.
    expect(shown).toContain("Pentru Urban Scope: al 4-lea client din 73 (9%)");
    expect(shown).toContain("Pentru Municipiul Buzău: al 7-lea furnizor din 286 (3%) estimat");
    expect(render(BUZAU_URBAN)).toMatch(/class="[^"]*fc-est[^"]*"/);
    // Without a share of a contract with several winners in the buyer's sums, no mark.
    const exact = { ...BUZAU_URBAN, share: { ...BUZAU_URBAN.share!, ofAuthority: { rank: 7, of: 286, share: 0.0325 } } };
    expect(text(render(exact))).not.toContain("estimat");
  });

  it("says the total's two parts once, never a share: nothing when the firm won every contract alone, one part when none", () => {
    const shown = text(render(BUZAU_URBAN));
    expect(shown.match(/cu alți câștigători/g)).toHaveLength(1);
    expect(shown).not.toMatch(/asociere|partea firmei|socotim|consorțiu|cot[ăe] /);
    expect(render(BUZAU_URBAN)).not.toContain("De reținut");
    const alone = { ...BUZAU_URBAN, value: 18_316_674, joint: { count: 0, value: 0 }, consortium: null };
    expect(text(render(alone))).toMatch(/18,3 mil\. lei valoare înregistrată iul\. 2018/);
    expect(render(alone)).not.toContain("fc-parts");
    const allJoint = { ...BUZAU_URBAN, count: 6, value: 79_637_402.94 };
    expect(text(render(allJoint))).toMatch(/6 înregistrări · 79,6 mil\. lei valoare înregistrată toate cu alți câștigători → iul\. 2018/);
    expect(text(render({ ...allJoint, count: 1, joint: { count: 1, value: 79_637_402.94 } }))).toMatch(/valoare înregistrată cu alți câștigători → iul\. 2018/);
  });

  it("an answer stored with shares in its sums says they are an estimate, in the same place, and shows its records whole", () => {
    const shown = text(render(BUZAU_URBAN_STORED));
    expect(shown).toMatch(/58 de înregistrări · 51,1 mil\. lei valoare înregistrată 6 contracte cu alți câștigători → estimat iul\. 2018/);
    expect(shown).toContain("Pentru Municipiul Buzău: al 7-lea furnizor din 282 (3%) estimat");
    expect(shown).not.toMatch(/asociere|partea firmei|socotim|singură \d/);
    // A record is the contract: its whole value, and how many other winners when their names were not kept.
    expect(shown).toMatch(/Diverse utilaje cu utilizare specială cu încă un câștigător licitație deschisă 33\.358\.073 lei/);
    expect(shown).toMatch(/Echipament de monitorizare a traficului cu încă 2 câștigători licitație deschisă 1 ofertă 18\.379\.470 lei/);
  });

  it("draws the profile: years as bars with the incomplete year marked, the channels, three domains and the rest, the competition", () => {
    const markup = render(BUZAU_URBAN);
    const shown = text(markup);
    expect(markup.match(/class="fc-yb[^"]*"/g)).toHaveLength(9);
    expect(markup.match(/class="fc-yb is-partial"/g)).toHaveLength(1);
    expect(shown).toContain("* 2026 e incomplet.");
    expect(shown).toMatch(/Cum 38 de achiziții directe 6,9 mil\. → 20 de contracte din proceduri 91,1 mil\. →/);
    expect(shown).toMatch(/Ce Echipamente industriale 1 · 33,5 mil\. → Construcții 2 · 23,3 mil\. → Echipamente de transport 1 · 18,4 mil\. → \+2 domenii 54 · 22,8 mil\./);
    expect(shown).toContain("7 contracte cu o singură ofertă");
    expect(shown).toContain("(TED) · 13 nu știm");
    // The list: the largest contract first, at its whole value, the other winners named as records name them (each a link
    // to its page, one explanation); the most recent last, with its badge; "ofertă", never "ofertant".
    expect(shown).toMatch(/Cele mai mari 5 și cea mai recentă/);
    expect(shown).toMatch(/30\.12\.2024 Diverse utilaje cu utilizare specială cu Iridex-Group-Plastic licitație deschisă 33\.507\.819 lei/);
    expect(shown).toMatch(/14\.09\.2021 Echipament de monitorizare a traficului cu Swarco Traffic România și SWARCO Traffic Systems GmbH licitație deschisă 1 ofertă 18\.379\.470 lei/);
    expect(markup).toContain('href="/entitati/2126148');
    expect(markup).toContain("Contract cu 3 câștigători");
    expect(markup).toContain("SEAP nu publică partea fiecăruia; valoarea e a contractului întreg.");
    expect(shown).toContain("cea mai recentă");
    expect(shown).not.toMatch(/ofertant|în asociere/);
    // More than two others: the first by name and how many more.
    const five = { ...BUZAU_URBAN.samples[0]!, nWinners: 5, coWinners: ["CONCELEX", "Concelex Engineering S.R.L", "HELLIMED", "TERRA GAZ CONSTRUCT"].map((name, i) => ({ id: String(i + 1), name })) };
    expect(text(render({ ...BUZAU_URBAN, samples: [five] }))).toMatch(/cu Concelex și încă 3 licitație deschisă/);
  });

  it("opens each figure's records: a year, a channel (the drawer's filter), a domain, the rest, the single offers, the contracts with other winners", async () => {
    const markup = render(BUZAU_URBAN);
    expect(markup).toContain('aria-label="Vezi 11 înregistrări din 2024 · 8,8 mil. lei"');
    // The handlers are drawn by React on the client; here the scopes they send are the shared ones (evidence.ts).
    const { validateEvidenceScope } = await import("../../lib/ask/evidence");
    for (const scope of [{ years: [2024] }, { cpvPrefixes: ["42"] }, { excludeCpvPrefixes: ["42", "45", "34"] }, { singleBid: true }, { consortium: true }])
      expect(validateEvidenceScope(scope)).toEqual(scope);
  });

  it("restricted to a year: says how much of the relation it is, with „Arată toată relația” dropping period, domain, channel and old conditions", () => {
    const fact = { ...BUZAU_URBAN, count: 11, restricted: true, relation: { count: 58, value: 97_954_076.94, joint: 79_637_402.94, yearFirst: 2018, yearLast: 2026, frameworks: 0, excluded: 0 } };
    const spec = factSpec(fact, { dataset: "da", filters: { ...factSpec(fact).filters, yearFrom: 2024, yearTo: 2024, cpvTerm: "71", county: "Buzău" }, minimumRecords: { role: "supplier", count: 3 } });
    expect(text(render(fact, spec))).toContain("11 din 58 ale relației Arată toată relația");
    expect(wholeRelationSpec(spec)).toEqual({ block: "fact_check", measure: "value", filters: { authorityId: 2144364, authorityName: "MUNICIPIUL BUZAU", supplierId: 2064733, supplierName: "URBAN SCOPE" } });
  });

  it("„Nu” for the choices: the year, the incomplete data, and the whole relation with its ceilings in a band", () => {
    const spec = factSpec(CLUJ_2026, { filters: { ...factSpec(CLUJ_2026).filters, yearFrom: 2026, yearTo: 2026 } });
    const shown = text(render(CLUJ_2026, spec));
    expect(shown).toMatch(/^Nu Nicio înregistrare în 2026\. 2026 e incomplet: date până la 25\.09\.2026\./);
    // UX audit Z3-18: „Arată toată relația” is the head's main action (factLead), not a second button in the band.
    expect(shown).toContain("În toată relația: da · 5 înregistrări · 70,2 mil. lei · 2022–2025 · și 3 acorduri-cadru Municipiul");
    expect(shown).not.toContain("Arată toată relația");
    expect(shown).not.toContain("Vezi cele");
    expect(factLead(CLUJ_2026, spec)).toEqual({ lead: { key: "whole", label: "Arată toată relația", spec: wholeRelationSpec(spec) } });
    // The band stays one line: when the relation's total holds contracts won with other winners, its two parts are in a (?).
    const joint = { ...CLUJ_2026, relation: { ...CLUJ_2026.relation!, joint: 40_000_000 } };
    expect(text(render(joint, spec))).toContain("În toată relația: da · 5 înregistrări · 70,2 mil. lei · 2022–2025 · și 3 acorduri-cadru Municipiul");
    expect(render(joint, spec)).toContain("Singură: 30,2 mil. lei");
    expect(render(CLUJ_2026, spec)).not.toContain("Singură:");
  });

  it("„Nu” with an old link's condition says so, with the same band", () => {
    const fact = { ...CLUJ_2026, reason: "legacy" as const, restricted: false, legacy: true };
    expect(text(render(fact))).toMatch(/^Nu Nicio înregistrare cu condiția din link\. În toată relația: da/);
  });

  it("„Nu” in the whole archive: what the data cover, the entities chosen, a twin with the same name, each side's partners", () => {
    const markup = render(ABA_NONE);
    const shown = text(markup);
    expect(shown).toMatch(/^Nu Nicio înregistrare între ei în datele noastre\. Înregistrări până la 25\.09\.2026/);
    expect(shown).toContain("Ai ales: Administrația Bazinala de Apă Someș Tisa · CUI 42066043 · Cluj Proeuro Construct SRL · CUI 17117170 · Sălaj");
    expect(shown).toContain("Același nume, alt CUI: CUI 18269681 · Cluj are 6 înregistrări cu Proeuro Construct SRL, 2018–2019. Verifică");
    // UX audit Z3-18: the institution's suppliers are the head's main action; the firm's clients stay here.
    expect(shown).not.toContain("Instituția a cumpărat de la 796 de firme");
    expect(shown).toContain("Firma a vândut către 3 instituții");
    expect(factLead(ABA_NONE, factSpec(ABA_NONE))?.lead).toMatchObject({ key: "authority", label: "Instituția a cumpărat de la 796 de firme" });
    expect(factLead(ABA_NONE, factSpec(ABA_NONE))?.lead?.href).toMatch(/^\/intreaba\?spec=/);
    // No partner either side: the records' button still goes (nothing to open), no lead takes its place.
    expect(factLead({ ...ABA_NONE, partners: { authoritySuppliers: 0, supplierAuthorities: 0 } }, factSpec(ABA_NONE))).toEqual({ lead: null });
    // A "Da" keeps its records' button.
    expect(factLead(BUZAU_URBAN, factSpec(BUZAU_URBAN))).toBeNull();
    expect(markup).toContain("/intreaba?spec=");
    expect(shown).not.toContain("În toată relația");
  });

  it("„Acord-cadru” when the pair has only a ceiling: its date and ceiling, no order in the data, the agreement's page", () => {
    const markup = render(ORADEA_FRAMEWORK);
    expect(text(markup)).toMatch(/^Acord-cadru .*Un acord-cadru, 01\.08\.2024 · plafon 28,2 mil\. lei Nicio comandă în date\. Plafonul nu se adună\. Vezi acordul-cadru/);
    expect(markup).toContain('href="/contracte/105426416"');
  });

  it("„Da · nu intră în sume” for a direct acquisition above the filter, with its value, estimate and source", () => {
    const markup = render(SARAIU_EXCLUDED);
    const shown = text(markup);
    expect(shown).toMatch(/^Da .*O achiziție directă, 22\.06\.2023 · Studiu de fezabilitate Nu intră în sume\./);
    expect(shown).toContain("Valoare înregistrată 135.000.000 lei (estimată: 135.000 lei ), peste filtrul de 2 mil. lei");
    expect(markup).toContain('href="https://e-licitatie.ro/pub/direct-acquisition/view/114778035"');
    expect(shown).not.toContain("Vezi cele");
  });

  it("„Da · nu intră în sume” for a contract without a value in lei: said once, with the source's currency", () => {
    const fact: FactCheckData = { ...SARAIU_EXCLUDED, excluded: { count: 1, rows: [{ category: "no_ron_value", src: "contracts", refId: "371779", nid: "107824032", code: "C1",
      date: "2019-04-02", what: "Servicii de transport", value: null, estimated: null, procedure: "Licitatie deschisa", currency: "EUR" }] } };
    const shown = text(render(fact));
    expect(shown).toMatch(/^Da .*Un contract, 02\.04\.2019 · Servicii de transport Nu intră în sume\./);
    expect(shown).toContain("02.04.2019 · fără valoare în lei (EUR)");
    expect(shown).not.toContain("fără valoare,");
    // Beside other records: "+1 contract exclus din sume (02.04.2019 · fără valoare în lei (EUR))".
    const beside = text(render({ ...BUZAU_URBAN, excluded: fact.excluded! }));
    expect(beside).toContain("+1 contract exclus din sume (02.04.2019 · fără valoare în lei (EUR))");
  });

  it("„Acord-cadru” without a ceiling in lei says „plafon necunoscut”, never „plafon 0 lei”", () => {
    const row = { ...ORADEA_FRAMEWORK.frameworks!.rows[0]!, value: null, currency: "EUR" };
    const fact: FactCheckData = { ...ORADEA_FRAMEWORK, frameworks: { ...ORADEA_FRAMEWORK.frameworks!, ceiling: 0, unknown: 1, rows: [row] } };
    expect(text(render(fact))).toMatch(/^Acord-cadru .*Un acord-cadru, 01\.08\.2024 · plafon necunoscut Nicio comandă în date\./);
  });

  it("keeps the unit of a figure under a million beside its label", () => {
    const fact: FactCheckData = { ...BUZAU_URBAN, channels: { da: { count: 2, value: 18_453 }, contracts: { count: 1, value: 107_500_000 } } };
    expect(text(render(fact))).toMatch(/Cum 2 achiziții directe 18\.453 lei → un contract din proceduri 107,5 mil\. →|Cum 2 achiziții directe 18\.453 lei → 1 contract din proceduri 107,5 mil\. →/);
  });

  it("„Da” for a contract without a plausible date: in the sums, without a year", () => {
    expect(text(render(TIMISOARA_UNDATED))).toMatch(/^Da .*Un contract · 41,8 mil\. lei fără dată plauzibilă/);
  });

  it("draws an answer stored before fact_check-2 in its own words", () => {
    const v1 = { verdict: true, authority: { entityId: "1", name: "A" }, supplier: { entityId: "2", name: "B" }, count: 3, value: 900, yearFirst: 2024, yearLast: 2025, samples: [] };
    expect(text(render(v1 as FactCheckData))).toContain("Răspuns dintr-o versiune mai veche a site-ului.");
  });
});

describe("the verification's shown CSV", () => {
  it("lists the records on screen, then the ceilings and the rows outside the sums, each saying whether it is summed", () => {
    const yes = answerCsv({ block: "fact_check", fact: BUZAU_URBAN }, factSpec(BUZAU_URBAN), "A cumpărat").text.split("\r\n");
    expect(yes[0]).toBe("﻿categorie,cod,data,ce,sursa,procedura,castigatori,oferte,in_sume,valoare_lei,alti_castigatori");
    expect(yes).toHaveLength(BUZAU_URBAN.samples.length + 2);
    // A record is the contract: its whole value, with the other winners named in the last column.
    expect(yes[2]).toMatch(/^"cele mai mari","C2","2021-09-14",.*,contract,"Licitatie deschisa",3,1,da,18379470\.29,"SWARCO TRAFFIC ROMANIA; SWARCO Traffic Systems GmbH"$/);
    expect(yes[3]).toMatch(/^"cea mai recentă","DA40578469","2026-06-11",.*,achizitie_directa,.*,da,223000,""$/);
    // An answer stored with the firm's share in `value` exports the whole value too.
    const stored = answerCsv({ block: "fact_check", fact: BUZAU_URBAN_STORED }, factSpec(BUZAU_URBAN_STORED), "A cumpărat").text.split("\r\n");
    expect(stored[1]).toMatch(/,2,,da,33358072\.8,""$/);
    const outside = answerCsv({ block: "fact_check", fact: SARAIU_EXCLUDED }, factSpec(SARAIU_EXCLUDED), "A cumpărat").text.split("\r\n");
    expect(outside[1]).toBe('"exclus: peste filtrul de 2 mil. lei","DA33516874","2023-06-22","Studiu de fezabilitate",achizitie_directa,"",,,nu,135000000,""');
    const framework = answerCsv({ block: "fact_check", fact: ORADEA_FRAMEWORK }, factSpec(ORADEA_FRAMEWORK), "A cumpărat").text.split("\r\n");
    expect(framework[1]).toMatch(/^"acord-cadru",.*,nu,28160000,""$/);
  });
});
