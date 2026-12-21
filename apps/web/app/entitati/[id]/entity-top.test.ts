import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { entityYearsFrom, type EntityYear } from "../../../lib/marts";
import { axisLabel, bucharestYear, contractsOnce, entityTitle, evidenceWithPeriod, ledgerTotals, niceTop, ownFacts, signalNames, tipLeft, turnoverApartWords, yearsModel, yearWords } from "./entity-top";

// The entity page's top (owner, 2 November 2026): the risk on its bands, a ledger per channel, the value per year.
const AGNITA: EntityYear[] = [
  { year: 2018, nDa: 783, valueDa: "869546", nCt: 0, valueCt: "0" },
  { year: 2021, nDa: 497, valueDa: "1484822", nCt: 6, valueCt: "2409624" },
  { year: 2026, nDa: 318, valueDa: "878540", nCt: 0, valueCt: "0" },
];

describe("the entity's years", () => {
  it("folds the rows per channel into years and keeps the undated apart, so both add up to the total", () => {
    const { years, undated } = entityYearsFrom([
      { src: "da", y: "2021", n: 497, v: "1484822.10" },
      { src: "contracts", y: "2021", n: 6, v: "2409624" },
      { src: "da", y: "2018", n: 783, v: "869546" },
      { src: "contracts", y: null, n: 2, v: "1000.5" },
    ]);
    expect(years.map((y) => y.year)).toEqual([2018, 2021]);
    expect(years[1]).toMatchObject({ year: 2021, nDa: 497, valueDa: "1484822.10", nCt: 6, valueCt: "2409624.00" });
    expect(undated).toMatchObject({ nDa: 0, valueDa: "0", nCt: 2, valueCt: "1000.50" });
    expect(ledgerTotals(years, undated)).toMatchObject({ nDa: 1280, valueDa: "2354368.10", nCt: 8, valueCt: "2410624.50" });
    // Rows without the columns of contracts with several winners: every contract row is a contract of one winner.
    expect(ledgerTotals(years, undated)).toMatchObject({ nContracts: 8, nJoint: 0, jointPart: "0.00", jointFull: "0.00" });
  });

  // A firm with contracts won with other winners (owner, 15 December 2026): 2 of its 3 contracts of 2023, where its
  // estimated shares are 300 of a whole 1.000; one contract of 500 alone and 4 direct acquisitions of 100.
  const JOINT = entityYearsFrom([
    { src: "da", y: "2023", n: 4, v: "100" },
    { src: "contracts", y: "2023", n: 3, v: "800", nk: 3, nj: 2, jp: "300", jf: "1000" },
    { src: "contracts", y: "2024", n: 1, v: "250.5", nk: 1, nj: 1, jp: "250.5", jf: "501" },
    { src: "contracts", y: null, n: 1, v: "40", nk: 1, nj: 0, jp: "0", jf: "0" },
  ]);

  it("reads a firm's two facts from the sums: won alone, and the whole value of the contracts won with others", () => {
    const ledger = ledgerTotals(JOINT.years, JOINT.undated);
    expect(ledger).toMatchObject({ nDa: 4, nCt: 5, nJoint: 3, jointPart: "550.50", jointFull: "1501.00" });
    // Alone: 100 + (800 − 300) + 0 + 40 = 640 over 4 + 1 + 1 records; with others: 1.000 + 501; the total is both.
    expect(ownFacts(ledger)).toEqual({ nAlone: 6, alone: 640, nJoint: 3, joint: 1501, total: 2141 });
    // A firm that never won alone has exactly nothing alone, whatever the cents of its shares.
    expect(ownFacts({ nDa: 0, valueDa: "0", nCt: 26, valueCt: "16349939884.56", nJoint: 26, jointPart: "16349939884.56", jointFull: "57358229867.86" }))
      .toEqual({ nAlone: 0, alone: 0, nJoint: 26, joint: 57358229867.86, total: 57358229867.86 });
  });

  it("draws such a firm's year as both facts on one scale, and the bars add up to its total without the undated rest", () => {
    const model = yearsModel(JOINT.years, null, 2024, undefined, true)!;
    expect(model.bars.map((b) => b.total)).toEqual([1600, 501]);
    expect(model.bars[0]!.own).toEqual({ nAlone: 5, alone: 600, alonePct: 30, nJoint: 2, joint: 1000, jointPct: 50 });
    expect(model.bars[1]!.own).toMatchObject({ nAlone: 0, alone: 0, nJoint: 1, joint: 501 });
    expect(model.bars.reduce((sum, b) => sum + b.total, 0) + 40).toBe(ownFacts(ledgerTotals(JOINT.years, JOINT.undated)).total);
    // The same years per channel, as any other chart draws them: the shares, not the whole contracts.
    const channels = yearsModel(JOINT.years, null, 2024)!;
    expect(channels.bars.map((b) => [b.total, b.own])).toEqual([[900, null], [250.5, null]]);
    // Its tip says the two facts; a year with nothing won alone says only the other.
    expect(yearWords(model.bars[0]!)).toEqual({ head: "2023 · 1.600 lei", lines: [
      { key: "alone", text: "singură: 5 înregistrări · 600 lei" }, { key: "joint", text: "cu alți câștigători: 2 contracte · 1.000 lei" }] });
    expect(yearWords(model.bars[1]!).lines).toEqual([{ key: "joint", text: "cu alți câștigători: 1 contract · 501 lei" }]);
    // A turnover drawn apart is not said as a multiple of whole contracts that are not the firm's alone.
    expect(yearsModel(JOINT.years, [{ year: 2023, value: 56_400_000 }], 2024, undefined, true)!.turnoverApart)
      .toBe("Cifra de afaceri (bilanț): 56,4 mil. lei pe an; prea mare ca să încapă pe aceeași axă.");
  });

  it("counts an institution's contract once in its years", () => {
    expect(JOINT.years.map(contractsOnce).map((y) => y.nCt)).toEqual([3, 1]);
    expect(contractsOnce({ nCt: 5336, nContracts: 2727 }).nCt).toBe(2727);
    // Years read without the count keep their rows.
    expect(contractsOnce({ nCt: 6 }).nCt).toBe(6);
  });

  it("draws every year from the first to the last, a gap included, on a scale over the bars and the turnover", () => {
    const model = yearsModel(AGNITA, null, 2026)!;
    expect(model.bars.map((b) => b.year)).toEqual([2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026]);
    expect(model.bars[1]).toMatchObject({ nDa: 0, total: 0, daPct: 0 });
    // 2021: 3,9 mil. on a 4 mil. scale, split per channel.
    expect(model.bars[3]).toMatchObject({ total: 3894446, daPct: 37.1, ctPct: 60.2, partial: false });
    expect(model.bars.at(-1)!.partial).toBe(true);
    expect(model.ticks).toEqual([{ label: "0", pct: 0 }, { label: "2 mil.", pct: 50 }, { label: "4 mil.", pct: 100 }]);
    expect(model.turnover).toBe(false);
    // A firm's turnover sets the scale when it is larger, and only its years with bars are drawn.
    const firm = yearsModel(AGNITA, [{ year: 2017, value: 1 }, { year: 2021, value: 10_537_507 }], 2026)!;
    expect(firm.ticks.at(-1)!.label).toBe("15 mil.");
    expect(firm.bars.map((b) => b.turnover)).toEqual([null, null, null, 10_537_507, null, null, null, null, null]);
    expect(firm.turnover).toBe(true);
    expect(yearsModel([{ year: 2020, nDa: 0, valueDa: "0", nCt: 0, valueCt: "0" }], null, 2026)).toBeNull();
  });

  it("draws what a firm won on its own axis when its turnover is thousands of times larger (UX audit Z5-25)", () => {
    const won: EntityYear[] = [
      { year: 2024, nDa: 4, valueDa: "36091", nCt: 0, valueCt: "0" },
      { year: 2025, nDa: 3, valueDa: "4590", nCt: 0, valueCt: "0" },
    ];
    const model = yearsModel(won, [{ year: 2024, value: 56_400_000 }, { year: 2025, value: 35_300_000 }], 2025)!;
    expect(model.turnover).toBe(false);
    expect(model.bars.map((b) => b.turnoverPct)).toEqual([null, null]);
    expect(model.ticks.at(-1)!.label).toBe("40 mii");
    expect(model.turnoverApart).toBe("Cifra de afaceri (bilanț): 35,3–56,4 mil. lei pe an, de 1.560–7.690 de ori cât a câștigat; prea mare ca să încapă pe aceeași axă.");
    // At or above the threshold, the line stays on the same axis.
    const near = yearsModel(won, [{ year: 2024, value: 600_000 }], 2025)!;
    expect(near.turnover).toBe(true);
    expect(near.turnoverApart).toBeNull();
    // The other reading of the same chart follows the first one's choice, so the chart has the same lines under it in
    // both (the page must not move when the inflation adjustment is turned): drawn apart, or on the axis, as told.
    expect(yearsModel(won, [{ year: 2024, value: 600_000 }], 2025, true)!.turnoverApart).not.toBeNull();
    const told = yearsModel(won, [{ year: 2024, value: 56_400_000 }, { year: 2025, value: 35_300_000 }], 2025, false)!;
    expect(told.turnoverApart).toBeNull();
    expect(told.turnover).toBe(true);
    // Without any turnover there is nothing to say apart, whatever the other reading chose.
    expect(yearsModel(won, null, 2025, true)!.turnoverApart).toBeNull();
    expect(turnoverApartWords([{ total: 1000, turnover: 25_000 }])).toBe("Cifra de afaceri (bilanț): 25 mii lei pe an, de 25 de ori cât a câștigat; prea mare ca să încapă pe aceeași axă.");
  });

  it("runs to the current year, the years after the last record silent (UX audit Z5-15)", () => {
    const model = yearsModel(AGNITA.slice(0, 2), null, 2026)!;
    expect(model.bars.map((b) => b.year)).toEqual([2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026]);
    expect(model.bars.filter((b) => b.silent).map((b) => b.year)).toEqual([2022, 2023, 2024, 2025, 2026]);
    // A gap between two years with records is not a silence.
    expect(model.bars[1]!.silent).toBe(false);
    expect(model.bars.at(-1)).toMatchObject({ partial: true, silent: true });
    expect(yearsModel(AGNITA, null, 2026)!.bars.some((b) => b.silent)).toBe(false);
  });

  it("says a year as its tip does, the numerals with „de” from 20", () => {
    const model = yearsModel(AGNITA, [{ year: 2026, value: 2_000_000 }], 2026)!;
    expect(yearWords(model.bars[3]!)).toEqual({ head: "2021 · 3,9 mil. lei", lines: [
      { key: "da", text: "497 de achiziții directe · 1,5 mil. lei" }, { key: "ct", text: "6 contracte · 2,4 mil. lei" }] });
    expect(yearWords(model.bars.at(-1)!)).toEqual({ head: "2026 (parțial) · 878.540 lei", lines: [
      { key: "da", text: "318 achiziții directe · 878.540 lei" }, { key: "turnover", text: "cifră de afaceri · 2 mil. lei" }] });
  });

  it("says a signal's one-year period once, at the head of its line", () => {
    const label = "Perioada calculului: 2022";
    expect(evidenceWithPeriod(label, "2022", "2022: 36% din valoarea achizițiilor directe …")).toBe("2022: 36% din valoarea achizițiilor directe …");
    expect(evidenceWithPeriod("Perioada calculului: 2021", "2021", "Diferența față de prag nu poate fi calculată.")).toBe("2021: diferența față de prag nu poate fi calculată.");
    expect(evidenceWithPeriod("Perioada calculului: 2021", "2021", "CPV 3312 · licitație")).toBe("2021: CPV 3312 · licitație");
    // A named source or the whole archive keeps its label.
    expect(evidenceWithPeriod("Perioada calculului: 2021 (bilanț)", "2021", "2021: x")).toBe("Perioada calculului: 2021 (bilanț) · 2021: x");
    expect(evidenceWithPeriod("Întreaga perioadă disponibilă la calcul", "all", "Furnizorul principal: 40%")).toBe("Întreaga perioadă disponibilă la calcul · Furnizorul principal: 40%");
  });

  it("opens a year's tip under its column, inside the plot's width", () => {
    // 9 years on 450 px, a 200 px tip: centred on the 4th, then held at each edge.
    expect(tipLeft(3, 9, 450, 200)).toBe(75);
    expect(tipLeft(0, 9, 450, 200)).toBe(0);
    expect(tipLeft(8, 9, 450, 200)).toBe(250);
    expect(tipLeft(4, 9, 150, 200)).toBe(0);
  });

  it("names each entity in its browser title", () => {
    expect(entityTitle("BUG FOREST SRL", "supplier", "Vaslui")).toBe("BUG FOREST SRL · furnizor, Vaslui");
    expect(entityTitle("SPITALUL ORASENESC AGNITA", "authority", null)).toBe("SPITALUL ORASENESC AGNITA · autoritate");
  });

  it("keeps a short axis and a round scale", () => {
    expect([niceTop(3_894_446), niceTop(10_537_507), niceTop(870_000), niceTop(0)]).toEqual([4_000_000, 15_000_000, 1_000_000, 1]);
    expect([axisLabel(0), axisLabel(750_000), axisLabel(7_500_000), axisLabel(2_000_000_000)]).toEqual(["0", "750 mii", "7,5 mil.", "2 mld."]);
    expect(bucharestYear(new Date("2026-12-31T23:30:00Z"))).toBe(2027);
  });
});

describe("the entity page's top", () => {
  const page = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("./entity.css", import.meta.url), "utf8");
  it("drops the old cards and „Cum se formează?” from the top; the risk keeps its (?) and its group line", () => {
    expect(page).not.toMatch(/stat-grid ent-stats|className="hint">Cum se formează\?/);
    expect(page).toContain('<div className={`ent-top${years ? "" : " ent-top--no-years"}`}>');
    // The band's words hold the explanation (M-01): a dotted line that turns solid, with its "?".
    expect(page).toMatch(/<Term tip hold="line" id="scor-risc">/);
    expect(page).toContain("riskPeerParts(peerLine)");
    // Its explanation opens under its line, as wide as the region (critique 2 November 2026: 116 px, cut).
    expect(css).toContain(".ent-top .ent-tip{position:static}");
    expect(css).toContain(".ent-top .ent-risk-read,.ent-top .ent-ledger tbody th{position:relative}");
  });

  it("never cuts its text short: a signal's rule spans its card, names, objects and numbers wrap whole", () => {
    expect(css).toContain(".method-head .mh-rule>.mh-desc{margin:6px 0 2px;max-width:none;");
    expect(css).toContain(".ent-tx td.c-cpv,.ent-tx td.c-party{white-space:normal;overflow:visible;text-overflow:clip");
    expect(css).toContain(".ent-partners .bar-label{white-space:normal;overflow:visible;text-overflow:clip");
    expect(css).not.toMatch(/\.ent-tx \.c-no\{[^}]*text-overflow:ellipsis/);
  });

  it("lists the tabs in the page's order and gives the page its own title", () => {
    const tabs = page.slice(page.indexOf("<SectionNav"), page.indexOf("/>", page.indexOf("<SectionNav")));
    const at = ['"top"', '"conducere", label: "Conducere"', '"parteneri"', '"achizitii"', '"Titular"'].map((s) => tabs.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(page).toContain("export async function generateMetadata(");
  });

  it("orders the sections as the tabs: summary, partners, acquisitions (owner, 4 November 2026)", () => {
    const at = ['id="top"', 'id="parteneri"', 'id="achizitii"'].map((s) => page.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it("has no signals section: the score's criteria are on the top's bar, the signals page among the analyses (owner, 6 November 2026)", () => {
    expect(page).not.toContain('id: "semnale"');
    expect(page).toContain("<ScoreSignals ");
    expect(page).toContain('label: "Semnale"');
    expect(page.indexOf('label: "Semnale"')).toBeLessThan(page.indexOf('label: "Legături"'));
    // Its links open each pattern's page on /semnale.
    expect(readFileSync(new URL("./ScoreSignals.tsx", import.meta.url), "utf8")).toContain("href={signalsHref(code)}");
    // What only the section read is no longer read.
    for (const gone of ["getEntityPartners(", "getEntityMonthly(", "getEntityFlagEvidence(", "getEntityFlagRowCounts(", "getSplitPairsPaged("]) expect(page).not.toContain(gone);
  });

  it("keeps ?rol= only for an entity that both buys and sells", () => {
    expect(page).toContain('rol: bothRoles ? rolParam : undefined');
    expect(page).toContain('{!bothRoles && sp["rol"] !== undefined && <DropRolParam />}');
    expect(page).toContain('const rolQuery = bothRoles ? `?rol=${rolParam}` : "";');
    expect(page).toContain('/legaturi${rolQuery}');
    expect(page).toContain('/comparatii${rolQuery}');
  });

  it("keeps two actions in the header and links each analysis once, beside the tabs (owner, 4 November 2026)", () => {
    expect(page).toContain('label="Urmărește" hint="Urmărește modificările" arrow={false}');
    expect(page).toContain("<ClipButton kind=\"entity\" refId={id} label={cleanName(row.name)} primary />");
    expect(page).toContain("...views,");
    expect(page).not.toContain("🩻");
    expect(page).toContain('className="ehead-reg"');
  });

  it("lists each channel with its records, its value and its link, then the recorded total", () => {
    for (const words of ["Achiziții directe&nbsp;→", "Contracte prin proceduri&nbsp;→", "Total înregistrat", "Înregistrări", "Valoare"]) expect(page).toContain(words);
    expect(page).toContain('<Term tip id="valoare-inregistrata" />');
    // An institution's total is its shares added up, unchanged; a firm's own total where it won with other winners.
    expect(page).toContain("const totalExact = own ? txCounts.ownExact : txCounts.valueExact;");
    expect(page).toContain("<StillSum nominal={formatRon(Number(totalExact))} real={formatRon(totalReal)} />");
  });

  it("gives a firm that won with other winners its two facts in the channels' place, with one explanation (owner, 15 December 2026)", () => {
    const ledger = page.slice(page.indexOf('<table className="ent-ledger">'), page.indexOf("</table>"));
    expect(ledger.indexOf("{facts && factsReal ? <>")).toBeLessThan(ledger.indexOf("Achiziții directe&nbsp;→"));
    for (const words of ["<span>Singură</span>", "<span className=\"ent-keep\">&nbsp;<Term tip title={WITH_OTHERS_TIP.title} text={WITH_OTHERS_TIP.text} /></span>", "ent-sw-alone", "ent-sw-joint"]) expect(ledger).toContain(words);
    // Each fact opens the records table on its records (the row without records is plain words, never a dead end),
    // and the address keeps the role of an entity that both buys and sells.
    expect(ledger).toContain("{facts.nAlone > 0 ? wonLink(WON_ALONE, \"Singură\") : <span>Singură</span>}");
    expect(ledger).toContain("{wonLink(WON_WITH_OTHERS, \"Cu alți câștigători\")}<span className=\"ent-keep\">&nbsp;<Term");
    expect(page).toContain("<TableLink href={`?${new URLSearchParams({ ...(bothRoles ? { rol: rolParam } : {}), castigatori: how }).toString()}#achizitii`}");
    expect(page).toContain("filter={{ [WINNERS]: { kind: \"options\", values: [how] } }}>{label}</TableLink>");
    expect(page).toContain("const own = !isAuth && txCounts.nJoint > 0;");
    // The second fact is the same colour, lighter, inside an outline: never a second hue.
    expect(css).toMatch(/\.ent-sw-joint,\.ent-years-joint,[^{]*\{background-color:color-mix\(in srgb,var\(--own\) \d+%,var\(--surface\)\);box-shadow:inset 0 0 0 1px var\(--own\)\}/);
    expect(page).not.toMatch(/în consorțiu|în asociere/);
  });

  it("counts an institution's contract once on its tabs, and the tabs' number is the table's", () => {
    // What no total counts is not among the table's rows since 21 December 2026 (it has its own list under it).
    expect(page).toContain('return c.nDa + (role === "authority" ? c.nContracts : c.nCt);');
    expect(page).toContain('count: formatInt(nRecords)');
    expect(page).toContain("count={nRecords}");
    expect(page).not.toContain("txCounts.nDa + txCounts.nCt");
  });

  it("centres each region in the strip and never colours the score's figure with a pill's background", () => {
    expect(css).toMatch(/\.ent-top>\*\{[^}]*display:grid;align-content:center\}/);
    expect(page).toContain('<b data-band={hasRiskScore ? band : "none"}>');
    expect(css).not.toMatch(/\.ent-risk-read>b\.risk-/);
  });
});

describe("the profile's signals by name (Esențial, owner, 18 November 2026)", () => {
  const RISK = new Set(["da_split", "da_round", "da_capacity", "da_above_ceiling"]);
  const ORDER = ["da_split", "da_capacity", "da_round", "da_above_ceiling", "award_no_competition", "award_single_bid", "net_shared_admin"];

  it("names the patterns that count by points, then the signals outside the score, then those found but too few, quieter", () => {
    const names = signalNames(["da_split", "da_round", "da_above_ceiling", "award_single_bid", "award_no_competition"],
      { da_split: 12, da_above_ceiling: 28 }, RISK, ORDER, true);
    expect(names).toEqual([
      { code: "da_above_ceiling", quiet: false }, { code: "da_split", quiet: false },
      { code: "award_no_competition", quiet: false }, { code: "award_single_bid", quiet: false },
      { code: "da_round", quiet: true },
    ]);
  });

  it("calls every pattern too few when a computed score has none that counts", () => {
    expect(signalNames(["da_round", "da_capacity"], {}, RISK, ORDER, true)).toEqual([{ code: "da_capacity", quiet: true }, { code: "da_round", quiet: true }]);
  });

  it("calls nothing too few without a computed score, and names nothing for an entity without signals", () => {
    expect(signalNames(["da_round", "award_single_bid"], { da_round: 30 }, RISK, ORDER, false))
      .toEqual([{ code: "award_single_bid", quiet: false }, { code: "da_round", quiet: false }]);
    expect(signalNames([], {}, RISK, ORDER, true)).toEqual([]);
  });
});
