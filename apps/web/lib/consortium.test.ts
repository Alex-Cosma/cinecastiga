import { describe, expect, it } from "vitest";
import { coWinnerParts, coWinnersMore, coWinnersText, ESTIMATED_SHARES, ESTIMATED_SHARES_TIP, isConsortium, JOINT_FOOTNOTE, jointRecordTip, WITH_OTHERS, WITH_OTHERS_TIP } from "./consortium";
import { roCount } from "./ro-count";

describe("a contract with several winners, as a record words it", () => {
  const m = (name: string) => ({ id: name.toLowerCase(), name });

  it("names one or two other winners, and from three the first and how many more", () => {
    expect(coWinnersText(["BOG'ART S.R.L."], 2)).toBe("cu BOG'ART S.R.L.");
    expect(coWinnersText(["CONCELEX", "Concelex Engineering S.R.L"], 3)).toBe("cu CONCELEX și Concelex Engineering S.R.L");
    expect(coWinnersText(["A", "B", "C", "D"], 5)).toBe("cu A și încă 3");
    expect(coWinnersText(["A", "B", "C"], 4)).toBe("cu A și încă 2");
    expect(coWinnersText(["A", "B"], 15)).toBe("cu A și încă 13");
  });

  it("counts a winner without a name, never invents one", () => {
    // Three winners, one other named: the second is counted.
    expect(coWinnersText(["A"], 3)).toBe("cu A și încă 1");
    expect(coWinnersText(["", "B"], 3)).toBe("cu B și încă 1");
    expect(coWinnersText([], 2)).toBe("cu încă un câștigător");
    expect(coWinnersText([], 4)).toBe("cu încă 3 câștigători");
    expect(coWinnersMore(21, false)).toBe("încă 21 de câștigători");
    // More names than the published count allows are not shown.
    expect(coWinnersText(["A", "B", "C"], 2)).toBe("cu A");
  });

  it("says nothing for a single winner", () => {
    expect(coWinnersText(["A"], 1)).toBeNull();
    expect(coWinnersText(["A"], null)).toBeNull();
    expect(coWinnerParts([m("A")], 1)).toBeNull();
    expect(isConsortium(2)).toBe(true);
    expect(isConsortium(1.5)).toBe(false);
  });

  it("gives the named winners back as they came, so each can link to its page", () => {
    expect(coWinnerParts([m("A"), m("B")], 3)).toEqual({ named: [m("A"), m("B")], more: 0 });
    expect(coWinnerParts([m("A"), m("B"), m("C")], 4)).toEqual({ named: [m("A")], more: 2 });
    expect(coWinnerParts([], 3)).toEqual({ named: [], more: 2 });
  });

  it("names the same winner first whatever order a query listed them in", () => {
    const byId = [{ id: "7", name: "Concelex Engineering S.R.L" }, { id: "9", name: "Terra Gaz Construct" }, { id: "12", name: "Concelex" }, { id: "15", name: "12345678 Bog'Art S.R.L." }];
    const first = (list: typeof byId) => coWinnerParts(list, 5)!.named.map((m) => m.id);
    expect(first(byId)).toEqual(["15"]);
    expect(first([...byId].reverse())).toEqual(["15"]);
    expect(coWinnerParts(byId.slice(0, 2).reverse(), 3)!.named.map((m) => m.name)).toEqual(["Concelex Engineering S.R.L", "Terra Gaz Construct"]);
    expect(coWinnersText(["Terra Gaz Construct", "Concelex", "Concelex Engineering S.R.L"], 4)).toBe("cu Concelex și încă 2");
  });

  it("explains once whose the value is, without a share, and lists every winner whole", () => {
    expect(jointRecordTip(3)).toEqual({ title: "Contract cu 3 câștigători", text: "SEAP nu publică partea fiecăruia; valoarea e a contractului întreg." });
    expect(jointRecordTip(2, ["Bog'Art S.R.L."]).text).toBe("SEAP nu publică partea fiecăruia; valoarea e a contractului întreg.\nCeilalți câștigători: Bog'Art S.R.L.");
    expect(jointRecordTip(3, ["A", "B", "C"], "all").text).toMatch(/\nCâștigători: A, B, C$/);
    expect(jointRecordTip(22).title).toBe("Contract cu 22 de câștigători");
    for (const text of [jointRecordTip(3, ["A"]).text, jointRecordTip(3).title, coWinnersText(["A", "B"], 3)!]) expect(text).not.toMatch(/consor|asocier|cot[aăe]|parte egală|½|⅓/i);
  });

  it("says what a firm won with other winners, and marks a breakdown's shares as an estimate, in the owner's words", () => {
    expect(WITH_OTHERS_TIP.text).toBe("Valoarea întreagă a contractelor câștigate cu alți câștigători. SEAP nu publică partea fiecăruia.");
    expect(ESTIMATED_SHARES_TIP.text).toBe("Include părți estimate din contracte cu mai mulți câștigători: SEAP nu publică partea fiecăruia, așa că valoarea e împărțită egal.");
    // The source does not say the winners tendered together.
    for (const text of [WITH_OTHERS, WITH_OTHERS_TIP.title, WITH_OTHERS_TIP.text, ESTIMATED_SHARES, ESTIMATED_SHARES_TIP.title, ESTIMATED_SHARES_TIP.text]) expect(text).not.toMatch(/consor|asocier/i);
  });

  it("gives the footer of an entity's page the rule of its role, no longer than the site-wide note", () => {
    const line = (role: "supplier" | "authority") => `${JOINT_FOOTNOTE[role].words} ${JOINT_FOOTNOTE[role].last}`;
    expect([line("supplier"), line("authority")]).toEqual(["Cu alții: contract întreg", "Între firme: estimare"]);
    // A longer note takes a third line on a phone (measured at 360 px, 15 December 2026).
    for (const role of ["supplier", "authority"] as const) expect(line(role).length).toBeLessThanOrEqual(25);
    expect(JOINT_FOOTNOTE.supplier.text).toContain("valoarea întreagă a contractului");
    expect(JOINT_FOOTNOTE.authority.text).toContain("împărțită egal: o estimare");
    for (const role of ["supplier", "authority"] as const) expect(`${line(role)} ${JOINT_FOOTNOTE[role].title} ${JOINT_FOOTNOTE[role].text}`).not.toMatch(/consor|asocier/i);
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
