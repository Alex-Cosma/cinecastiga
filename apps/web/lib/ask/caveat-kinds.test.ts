import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { calcWords, caveatKind, estimatedPart, estimateNote, keepsByFirm, shownWords, splitCaveats } from "./caveat-kinds";
import { CONTRACT_CAP_CAVEAT, DA_PLAFOND_CAVEAT, PERIOD_UNKNOWN_CAVEAT, TREND_2018_NOTE, countyCaveat, partialYearsCaveat, seatNote, uatScopeCaveat } from "./compile";
import { POPULATION_CARD_NOTE, perCapitaCaveat } from "./per-capita";
import { kindLeftOutNote } from "./purchase";
import type { AskSpec } from "./spec";

const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
const compile = source("./compile.ts"), describeSource = source("./filters/describe.ts");

/** The notes compile.ts writes inline: each opening is still in the source, so a reworded note fails here. */
const INLINE: readonly [opening: string, kind: ReturnType<typeof caveatKind>, from?: string][] = [
  ["Sursă: DOAR contractele din proceduri.", "general"],
  ["Sursă: DOAR achiziții directe.", "general"],
  ["Sursă: achiziții directe + contracte din proceduri, fără dubluri.", "general"],
  ["Sursă: profiluri istorice de achiziții directe", "general"],
  ["Achizițiile directe acceptate în catalog și cele offline; ofertele refuzate sau expirate (~6% din catalog) sunt excluse.", "general"],
  ["Riscul (0–100) este un semnal statistic", "general"],
  ["„O singură ofertă”: numărul de oferte e cunoscut doar", "general"],
  ["Filtrul pe angajați folosește ultimul bilanț", "general"],
  ["Filtrul «conduse azi de» folosește reprezentanții legali", "general"],
  ["Mărimea e valoarea întregului contract sau a achiziției directe", "general", "describe"],
  ["Riscul și semnalele sunt calculate pe TOATĂ activitatea entității", "shown"],
  ["Am restrâns perioada la acoperirea reală a datelor:", "shown"],
  ["Am interpretat „", "shown"],
  ["Am ales „", "shown"],
  ["Pentru a doua entitate am ales „", "shown"],
  ["Din „", "calc"],
  ["Despre „", "calc"],
  ["Ambii ani se compară pe aceleași luni:", "calc"],
  ["Fiecare an e numărat pe aceleași luni:", "calc"],
  ["Păstrăm ", "calc", "describe"],
  ["Selecție precisă aplicată:", "calc", "describe"],
];

describe("where an answer's notes are read", () => {
  it("sorts the notes written inline, and each is still worded so", () => {
    for (const [opening, kind, from] of INLINE) {
      expect(from === "describe" ? describeSource : compile, opening).toContain(opening);
      expect(caveatKind(`${opening} restul notei.`), opening).toBe(kind);
    }
  });

  it("keeps the site's rules and the fixed definitions for the guide", () => {
    const spec = (filters: AskSpec["filters"]) => ({ block: "table", measure: "value", filters }) as AskSpec;
    for (const text of [
      CONTRACT_CAP_CAVEAT, DA_PLAFOND_CAVEAT, POPULATION_CARD_NOTE, seatNote(true), seatNote(false),
      countyCaveat(spec({ county: "Cluj" }), "authority"), countyCaveat(spec({ county: "Cluj" }), "supplier"),
      perCapitaCaveat({ local: 3000, sector: 6, county: 41 }),
    ]) expect(caveatKind(text), text).toBe("general");
  });

  it("puts the reading of this question in „Cum am calculat”", () => {
    for (const text of [uatScopeCaveat("Municipiul Buzău (Buzău)", 2), kindLeftOutNote("lucrari", "medicamente"), "O notă pe care fișierul nu o cunoaște."])
      expect(caveatKind(text), text).toBe("calc");
  });

  it("shows a partly covered year under the answer, by its first sentence", () => {
    const provisional = partialYearsCaveat([{ year: 2026, note: "date până la 25.09.2026", provisional: true }], "series")!;
    const plain = partialYearsCaveat([{ year: 2016, note: "x" }, { year: 2017, note: "x" }], "selection")!;
    const compared = partialYearsCaveat([{ year: 2026, note: "ian.–oct." }], "comparison")!;
    for (const text of [provisional, plain, compared, PERIOD_UNKNOWN_CAVEAT, TREND_2018_NOTE.all!, TREND_2018_NOTE.contracts!]) expect(caveatKind(text), text).toBe("shown");
    expect(shownWords(provisional)).toBe("An cu date parțiale sau provizorii: 2026 (date până la 25.09.2026).");
    expect(shownWords(plain)).toBe("Perioada aleasă include ani acoperiți parțial de date: 2016, 2017 (x).");
    expect(shownWords(compared)).toBe("An acoperit parțial de date: 2026 (ian.–oct.).");
    expect(shownWords(PERIOD_UNKNOWN_CAVEAT)).toBe(PERIOD_UNKNOWN_CAVEAT);
    expect(shownWords("Am ales „Firma A”. Alte potriviri: Firma B.")).toBe("Am ales „Firma A”. Alte potriviri: Firma B.");
  });

  it("splits an answer's notes for the page: the rules out, a cut note whole in the details", () => {
    const partial = partialYearsCaveat([{ year: 2026, note: "ian.–oct.", provisional: true }], "series")!;
    const scope = uatScopeCaveat("Municipiul Buzău (Buzău)", 1);
    expect(splitCaveats(["Sursă: DOAR achiziții directe.", DA_PLAFOND_CAVEAT, scope, "Am ales „Firma A”. Alte potriviri: Firma B.", partial])).toEqual({
      shown: ["Am ales „Firma A”. Alte potriviri: Firma B.", "An cu date parțiale sau provizorii: 2026 (ian.–oct.)."],
      calc: ["Localitatea „Municipiul Buzău (Buzău)”: includ doar administrația locală a UAT-ului (primăria / consiliul local), nu și școlile, spitalele sau alte instituții din localitate.", partial],
    });
    // București: the sectors' sentence stays, the matching rule goes.
    expect(calcWords(uatScopeCaveat("Municipiul București", 1, 179132))).toMatch(/Primăriile celor șase sectoare sunt autorități separate și nu sunt incluse\.$/);
    expect(calcWords("Din „x” nu sunt numărate: y.")).toBe("Din „x” nu sunt numărate: y.");
    expect(splitCaveats(["Sursă: achiziții directe + contracte din proceduri, fără dubluri. TED nu se adună.", CONTRACT_CAP_CAVEAT])).toEqual({ shown: [], calc: [] });
  });
  it("says in „Cum am calculat” which figure is a sum of estimated shares, and only where one is on screen", () => {
    const spec = (filters: AskSpec["filters"] = {}, extra: Partial<AskSpec> = {}) => ({ block: "table", measure: "value", filters, ...extra }) as AskSpec;
    const firms = [{ joint: 5 }, { joint: 0 }], shares = [{}, {}];
    // Firms' own totals are whole: nothing is estimated, until a category's total is set against the selection's.
    expect(estimatedPart(spec({}, { dim: "supplier" }), { block: "table", rows: firms })).toBeNull();
    expect(estimatedPart(spec({ maxEmployees: 9 }, { dim: "supplier" }), { block: "table", rows: firms, group: {} })).toBe("band");
    // Rows of firms without their own totals (an answer from before the rule) are sums of shares.
    expect(estimatedPart(spec({}, { dim: "supplier" }), { block: "table", rows: shares })).toBe("sums");
    // The institutions' side holds whole contracts, unless the selection keeps only some firms.
    expect(estimatedPart(spec({ county: "Cluj" }, { dim: "authority" }), { block: "table", rows: shares })).toBeNull();
    expect(estimatedPart(spec({ firmSeat: "other" }, { dim: "authority" }), { block: "table", rows: shares })).toBe("sums");
    // The map's lenses by something of the firm; one firm's own map otherwise.
    expect(estimatedPart(spec(), { block: "map" }, "seat")).toBe("seat");
    expect(estimatedPart(spec({ supplierId: 7 }), { block: "map" }, "share")).toBe("share");
    expect(estimatedPart(spec({ supplierId: 7 }), { block: "map" }, "value")).toBeNull();
    // One firm's total is its own, and so is what divides it; without its parts (before the rule) it is a sum of shares.
    expect(estimatedPart(spec({ supplierId: 7 }), { block: "stat", stat: { joint: 5 } })).toBeNull();
    expect(estimatedPart(spec({ supplierId: 7 }), { block: "stat", stat: {} })).toBe("sums");
    expect(estimatedPart(spec({ seatCounty: "Cluj" }), { block: "stat", stat: {} })).toBe("sums");
    expect(estimatedPart(spec(), { block: "stat", stat: {} })).toBeNull();
    expect(estimatedPart(spec({ supplierId: 7 }), { block: "timeseries", series: [{ joint: 0 }] })).toBeNull();
    // A direct acquisition has one winner: never an estimate.
    expect(estimatedPart(spec({ firmSeat: "other" }, { dataset: "da" }), { block: "stat", stat: {} })).toBeNull();
    expect(estimatedPart(spec({}, { dataset: "da" }), { block: "map" }, "seat")).toBeNull();
    expect([keepsByFirm(spec({ county: "Cluj", cpvTerm: "drumuri" })), keepsByFirm(spec({ adminName: "X" }))]).toEqual([false, true]);
    expect(estimateNote("seat")).toBe("„Firme din județ” include părți estimate din contracte cu mai mulți câștigători: SEAP nu publică partea fiecăruia, așa că valoarea e împărțită egal.");
    expect(estimateNote("share", "Cota firmelor")).toMatch(/^„Cota firmelor” include părți estimate/);
    expect(estimateNote("band")).toMatch(/^„Totalul categoriei” include părți estimate/);
    expect(estimateNote("sums")).toBe("Include părți estimate din contracte cu mai mulți câștigători: SEAP nu publică partea fiecăruia, așa că valoarea e împărțită egal.");
    // The note is this question's reading: in „Cum am calculat”, never dropped as a general rule.
    expect(caveatKind(estimateNote("sums"))).toBe("calc");
  });
});
