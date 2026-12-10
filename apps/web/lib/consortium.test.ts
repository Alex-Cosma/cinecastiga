import { describe, expect, it } from "vitest";
import {
  consortiumExplanation, consortiumFraction, consortiumMembersLabel, consortiumPhrase, consortiumPhraseParts,
  consortiumRankingNote, consortiumShareLabel, consortiumShareLines, consortiumShareParts, isConsortium,
} from "./consortium";
import { roCount } from "./ro-count";

describe("consortium share labels", () => {
  it("labels the Buzău contract 108758 share as a third of the whole amount", () => {
    // contract 607956: 381.909.792,16 lei, 3 winners, 127.303.264,05/,06 lei each
    expect(consortiumShareLabel(3, "381.909.792 lei")).toBe("⅓ din 381.909.792 lei · consorțiu de 3");
  });
  it("uses exact fractions only for small consortia", () => {
    expect(consortiumFraction(2)).toBe("½");
    expect(consortiumFraction(4)).toBe("¼");
    expect(consortiumFraction(6)).toBe("⅙");
    expect(consortiumFraction(7)).toBeNull();
    expect(consortiumShareLabel(8, "1.000 lei")).toBe("parte egală din 1.000 lei · consorțiu de 8");
  });
  it("says nothing for a single winner and still explains a share without the full amount", () => {
    expect(consortiumShareLabel(1, "1.000 lei")).toBeNull();
    expect(consortiumShareLabel(null, "1.000 lei")).toBeNull();
    expect(consortiumShareLabel(3, null)).toBe("⅓ din contract · consorțiu de 3");
    expect(consortiumShareLabel(9, null)).toBe("parte egală din contract · consorțiu de 9");
    // the narrow column's two lines: neither breaks inside itself (polish H3)
    expect(consortiumShareParts(4, "9.059.483.352 lei")).toEqual(["¼ din 9.059.483.352\u00a0lei", "consorțiu\u00a0de\u00a04"]);
    expect(consortiumShareParts(1, "1.000 lei")).toBeNull();
  });
  it("writes the narrow column's share in two lines that never break: the whole contract short, then the consortium", () => {
    const nb = (text: string) => text.replace(/ /g, "\u00a0");
    // Cluj-Napoca's metro: 4.729.755.332 lei among three; the column is 140 px wide (owner, 10 December 2026, variant A).
    expect(consortiumShareLines(3, "4,7 mld. lei")).toEqual([nb("⅓ din 4,7 mld. lei"), nb("consorțiu de 3")]);
    expect(consortiumShareLines(2, "200 mil. lei")).toEqual([nb("½ din 200 mil. lei"), nb("consorțiu de 2")]);
    expect(consortiumShareLines(4, "812.400 lei")).toEqual([nb("¼ din 812.400 lei"), nb("consorțiu de 4")]);
    // No glyph for a large consortium: a plain fraction, short enough for the column.
    expect(consortiumShareLines(8, "473,9 mil. lei")).toEqual([nb("1/8 din 473,9 mil. lei"), nb("consorțiu de 8")]);
    expect(consortiumShareLines(3, null)).toEqual([nb("⅓ din contract"), nb("consorțiu de 3")]);
    expect(consortiumShareLines(1, "1.000 lei")).toBeNull();
    for (const line of consortiumShareLines(3, "4,7 mld. lei")!) expect(line).not.toContain(" ");
    // The exact sum moves to the explanation, on a first line of its own.
    expect(consortiumExplanation(3, "4.729.755.332 lei")).toMatch(/^Contractul întreg: 4\.729\.755\.332 lei\.\nContractul are 3 câștigători în consorțiu\./);
    expect(consortiumExplanation(3)).toMatch(/^Contractul are 3 câștigători/);
    expect(isConsortium(2)).toBe(true);
    expect(isConsortium(1.5)).toBe(false);
  });
  it("names the other members without inventing missing ones", () => {
    expect(consortiumMembersLabel(["CONCELEX", "Concelex Engineering S.R.L"], 3)).toBe("cu CONCELEX și Concelex Engineering S.R.L");
    expect(consortiumMembersLabel(["BOG'ART S.R.L."], 2)).toBe("cu BOG'ART S.R.L.");
    expect(consortiumMembersLabel(["A", "B", "C", "D"], 5)).toBe("cu A, B și încă 2 membri");
    expect(consortiumMembersLabel(["A"], 3)).toBe("cu A și încă un membru");
    expect(consortiumMembersLabel(["A", "B"], 22)).toBe("cu A, B și încă 19 membri");
    expect(consortiumMembersLabel(["A", "B"], 23)).toBe("cu A, B și încă 20 de membri");
    expect(consortiumMembersLabel([], 3)).toBeNull();
    expect(consortiumMembersLabel(["A"], 1)).toBeNull();
    expect(consortiumPhrase(["A"], 2)).toBe("consorțiu cu A");
    expect(consortiumPhrase([], 2)).toBe("contract în consorțiu");
  });
  it("splits the phrase so each named member can link to its page, reading the same", () => {
    const m = (name: string) => ({ id: name.toLowerCase(), name });
    const read = (parts: (string | { name: string })[]) => parts.map((p) => typeof p === "string" ? p : p.name).join("");
    for (const [names, n] of [[["A"], 2], [["A", "B"], 3], [["A", "B", "C", "D"], 5], [["A"], 3], [["A", "B"], 23], [[], 3], [["", "B"], 3]] as const) {
      expect(read(consortiumPhraseParts(names.map(m), n))).toBe(consortiumPhrase(names, n));
    }
    expect(consortiumPhraseParts([m("A"), m("B")], 3).filter((p) => typeof p !== "string")).toEqual([m("A"), m("B")]);
    expect(consortiumPhraseParts([m("A")], 1)).toEqual([]);
  });
  it("explains that the amount was not awarded several times", () => {
    expect(consortiumExplanation(3)).toContain("nu a fost atribuită de 3 ori");
    expect(consortiumExplanation(3)).toContain("împărțim valoarea egal");
    expect(consortiumRankingNote(1)).toContain("dintr-un contract în consorțiu");
    expect(consortiumRankingNote(2)).toContain("din 2 contracte în consorțiu");
    expect(consortiumRankingNote(30)).toContain("din 30 de contracte în consorțiu");
  });
});

describe("Romanian counted nouns", () => {
  it("adds “de” from 20 and for whole hundreds, never for 1–19 or 101–119", () => {
    expect(roCount(1, "un contract", "contracte")).toBe("un contract");
    expect(roCount(2, "un contract", "contracte")).toBe("2 contracte");
    expect(roCount(19, "un contract", "contracte")).toBe("19 contracte");
    expect(roCount(20, "un contract", "contracte")).toBe("20 de contracte");
    expect(roCount(100, "un contract", "contracte")).toBe("100 de contracte");
    expect(roCount(105, "un contract", "contracte")).toBe("105 contracte");
    expect(roCount(782, "o achiziție directă", "achiziții directe")).toBe("782 de achiziții directe");
    expect(roCount(1200, "un contract", "contracte")).toBe("1.200 de contracte");
    expect(roCount(0, "un contract", "contracte")).toBe("0 contracte");
  });
});
