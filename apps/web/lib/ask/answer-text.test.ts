import { describe, expect, it } from "vitest";
import { breakdownLead, countWords, entityNoun, fileSlug, formatChange, formatDecimal, formatShare, isHumanError, ownLines, ownParts, ownRows, ownWords, rankingRest, rankingShare, shouldAutoRun, wholeShare } from "./answer-text";

describe("Romanian counts", () => {
  it("agrees in number and adds 'de' from 20 on", () => {
    expect(countWords(1, "înregistrare", "înregistrări")).toBe("1 înregistrare");
    expect(countWords(0, "înregistrare", "înregistrări")).toBe("0 înregistrări");
    expect(countWords(14, "înregistrare", "înregistrări")).toBe("14 înregistrări");
    expect(countWords(19, "înregistrare", "înregistrări")).toBe("19 înregistrări");
    expect(countWords(20, "înregistrare", "înregistrări")).toBe("20 de înregistrări");
    expect(countWords(36, "înregistrare", "înregistrări")).toBe("36 de înregistrări");
    expect(countWords(101, "înregistrare", "înregistrări")).toBe("101 înregistrări");
    expect(countWords(1190, "înregistrare", "înregistrări")).toBe("1.190 de înregistrări");
    expect(countWords(1, "rezultat afișat", "rezultate afișate")).toBe("1 rezultat afișat");
    expect(entityNoun("supplier", 468)).toBe("468 de firme");
    expect(entityNoun("authority", 1)).toBe("1 instituție");
    expect(entityNoun("county", 3)).toBe("3 județe");
  });
});

describe("Romanian numbers", () => {
  it("uses a decimal comma", () => {
    expect(formatShare(0.403)).toBe("40,3%");
    expect(formatShare(0.4)).toBe("40,0%");
    expect(formatShare(0.0004)).toBe("sub 0,1%");
    expect(formatShare(0)).toBe("0,0%");
    // S4t-share-100: 99,97% is not the whole (PORR's „Construcții”), only the whole is 100,0%.
    expect(formatShare(0.9997)).toBe("peste 99,9%");
    expect(formatShare(0.9995)).toBe("peste 99,9%");
    expect(formatShare(0.9994)).toBe("99,9%");
    expect(formatShare(1)).toBe("100,0%");
    expect(wholeShare(0.001)).toBe("<1%");
    expect(wholeShare(0)).toBe("0%");
    expect(wholeShare(0.006)).toBe("1%");
    expect(wholeShare(0.64)).toBe("64%");
    expect(formatDecimal(0.4, 2)).toBe("0,40");
    expect(formatChange(12.4)).toBe("+12%");
    expect(formatChange(-8)).toBe("−8%");
  });
});

describe("the answer starts with its conclusion", () => {
  it("opens a breakdown with the total and its unit (its records on the button, the caveat in the caller's (i))", () => {
    expect(breakdownLead([{ value: 18_686_762, count: 6 }, { value: 20_000_000, count: 7 }], { value: 1_113_238, count: 1 }))
      .toBe("În total: 39,8 mil. lei");
    expect(breakdownLead([], { value: 0, count: 0 })).toBeNull();
  });

  it("adds the rest of a ranking only when the totals reconcile", () => {
    const rows = [{ value: 600, count: 6 }, { value: 300, count: 3 }];
    expect(rankingRest(rows, { value: 1000, count: 12, entities: 5 })).toEqual({ entities: 3, value: 100, count: 3, share: 0.1 });
    expect(rankingRest(rows, undefined)).toBeNull();
    expect(rankingRest(rows, { value: 900, count: 9, entities: 2 })).toBeNull();
    expect(rankingRest(rows, { value: 800, count: 9, entities: 4 })).toBeNull();
    expect(rankingShare(250, { value: 1000, count: 1, entities: 1 })).toBe(0.25);
    expect(rankingShare(250, undefined)).toBeNull();
  });

  it("reads a firm's own total in its two parts, and never computes a rest of such totals", () => {
    expect(ownParts({ value: 26_966, joint: 20_888 })).toEqual({ alone: 6_078, joint: 20_888 });
    expect(ownParts({ value: 100, joint: 0 })).toEqual({ alone: 100, joint: 0 });
    // A sum of shares (an institution's row, an answer from before the rule) has no parts.
    expect(ownParts({ value: 100 })).toBeNull();
    // Never a negative part, whatever a rounding left.
    expect(ownParts({ value: 100, joint: 100.004 })).toEqual({ alone: 0, joint: 100 });
    expect(ownLines({ alone: 6_077_700_000, joint: 20_888_700_000 })).toBe("Singură: 6,1 mld. lei\nCu alți câștigători: 20,9 mld. lei");
    expect(ownLines({ alone: 0, joint: 500 })).toBe("Cu alți câștigători: 500 lei");
    expect(ownWords({ alone: 6_077_700_000, joint: 20_888_700_000 })).toBe("singură 6,1 mld. lei · cu alți câștigători 20,9 mld. lei");
    const rows = [{ value: 600, count: 6, joint: 500 }, { value: 300, count: 3, joint: 0 }];
    expect(ownRows(rows)).toBe(true);
    const shares: { value: number; count: number; joint?: number }[] = [{ value: 600, count: 6 }];
    expect(ownRows(shares)).toBe(false);
    // The selection's value less the rows shown is not what the other firms won: a contract is whole in each winner.
    expect(rankingRest(rows, { value: 1000, count: 12, entities: 5 })).toBeNull();
  });
});

describe("auto-run decision", () => {
  it("answers one understood reading at once and waits when there are choices", () => {
    expect(shouldAutoRun({ spec: { block: "table" }, sentence: "Cine câștigă contractele…?" })).toBe(true);
    expect(shouldAutoRun({ spec: null, sentence: null })).toBe(false);
    expect(shouldAutoRun({ spec: { block: "table" }, sentence: null })).toBe(false);
    expect(shouldAutoRun(null)).toBe(false);
  });
});

describe("errors", () => {
  it("keeps explanations for people visible and technical text behind details", () => {
    expect(isHumanError(200, "Nu am putut asocia sigur nicio autoritate contractantă cu localitatea „X”.")).toBe(true);
    expect(isHumanError(500, "Eroare la execuție: could not connect to server")).toBe(false);
    expect(isHumanError(200, "Eroare la execuție: timeout")).toBe(false);
    expect(isHumanError(400, "dataset must be one of all, da, contracts")).toBe(false);
    expect(isHumanError(200, undefined)).toBe(false);
  });
});

describe("export file name", () => {
  it("follows the answer title", () => {
    expect(fileSlug("Ce cumpără primăria Municipiului Vaslui în domeniul „asfaltare”, în 2025?")).toBe("ce-cumpara-primaria-municipiului-vaslui-in-domeniul-asfaltare-in-2025");
    expect(fileSlug("???")).toBe("intreaba-rezultat");
  });
});
