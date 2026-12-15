import { describe, expect, it } from "vitest";
import { aboveCapSentence, composeEntitySummary, packagesSentence, divisionLabel, readableCpvName, shareLabel, shortTitle, type Segment, type SummaryInput } from "./entity-summary";
import { formatRon } from "./format";

const text = (sentence: Segment[]) => sentence.map((s) => (typeof s === "string" ? s : s.text)).join("");

// Shaped on Municipiul Buzău in the 1 October local snapshot.
const authority: SummaryInput = {
  role: "authority",
  totalExact: "1572884046.27",
  nDa: 782,
  nContracts: 155,
  dateFrom: "2018-01-15",
  dateTo: "2026-09-02",
  divisions: [
    { code: "45", name: "Lucrări de construcţii", valueExact: "864030065.26", n: 145 },
    { code: "90", name: "Servicii de evacuare a apelor reziduale, de eliminare a deşeurilor", valueExact: "369045915.86", n: 10 },
    { code: null, name: null, valueExact: "1000", n: 1 },
  ],
  nConsortium: 30,
  partners: [
    { partnerId: "2044213", partnerName: "RER SUD", totalRon: 332_500_000, pct: 0.2114, nConsortium: 0 },
    { partnerId: "2126729", partnerName: "CONCELEX", totalRon: 146_100_000, pct: 0.0929, nConsortium: 2 },
    { partnerId: "0", partnerName: null, totalRon: 5000, pct: 0, nConsortium: 0 },
  ],
};

describe("“Pe scurt” for an authority", () => {
  const s = composeEntitySummary(authority)!;
  it("repeats the KPI total and counts, saying the value is not a payment", () => {
    expect(text(s.sentences[0]!)).toBe(
      `A atribuit ${formatRon("1572884046.27")} prin 782 de achiziții directe și 155 de contracte prin proceduri, între 2018 și 2026.`);
    // "Valoare înregistrată, nu plăți" is the amount's hover tip, not words in the sentence.
    expect(s.sentences[0]).toContainEqual({ text: "1,6 mld. lei", strong: true, tip: "valoare-inregistrata" });
  });
  it("names the largest supplier with its share and the largest subject area", () => {
    expect(text(s.sentences[1]!)).toBe("Cel mai mare furnizor: Rer Sud (21%). Domeniu principal: lucrări de construcții (55%).");
    expect(s.sentences[1]).toContainEqual({ text: "Rer Sud", href: "/entitati/2044213" });
  });
  it("counts the contracts with several winners in a sentence, never as a note under the top", () => {
    expect(text(s.sentences[2]!)).toBe("30 de contracte au mai mulți câștigători.");
    expect(s.notes).toEqual([]);
    expect(s.sentences.map(text).join(" ")).not.toMatch(/consor|asocier/i);
  });
  it("marks the largest supplier's share as an estimate when it holds equal shares", () => {
    const estimated = composeEntitySummary({ ...authority, partners: [{ ...authority.partners[1]! }] })!;
    expect(text(estimated.sentences[1]!)).toContain("Cel mai mare furnizor: Concelex (9%, cu părți estimate).");
  });
  it("builds two bar lists of at most three rows, shares of the same total", () => {
    expect(s.subjectsTitle).toBe("Ce a atribuit");
    expect(s.subjects.map((b) => [b.label, b.shareLabel, b.valueLabel])).toEqual([
      ["Lucrări de construcții", "55%", "864 mil. lei"],
      ["Servicii de evacuare a apelor reziduale, de eliminare a deșeurilor", "23%", "369 mil. lei"],
      ["Fără cod CPV", "<1%", "1.000 lei"],
    ]);
    expect(s.partnersTitle).toBe("Cui a atribuit");
    expect(s.partners[0]).toMatchObject({ label: "Rer Sud", href: "/entitati/2044213", shareLabel: "21%", share: 0.2114 });
    expect(s.partners[0]!.estimated).toBeUndefined();
    expect(s.partners[1]!.estimated).toBe(true);
    expect(s.partners[2]).toMatchObject({ label: "Partener neidentificat", shareLabel: "0%" });
    expect(s.partners[2]!.href).toBeUndefined();
  });
});

describe("“Pe scurt” for a supplier", () => {
  it("uses the supplier wording, a single channel and a single year", () => {
    const s = composeEntitySummary({
      ...authority, role: "supplier", nDa: 15, nContracts: 0, dateFrom: "2025-03-01", dateTo: "2025-11-30",
      totalExact: "3300000", nConsortium: 0,
      divisions: [{ code: "45", name: "Lucrări de construcţii", valueExact: "2211000", n: 9 }],
      partners: [{ partnerId: "7", partnerName: "123456 COMUNA APAHIDA", totalRon: 3267000, pct: 0.99, nConsortium: 0 }],
    })!;
    expect(s.sentences.map(text)).toEqual([
      "A câștigat 3,3 mil. lei din 15 achiziții directe, în 2025.",
      "Cel mai mare client: Comuna Apahida (99%). Domeniu principal: lucrări de construcții (67%).",
    ]);
    expect(s.subjectsTitle).toBe("Ce a câștigat");
    expect(s.partnersTitle).toBe("Cine i-a atribuit");
  });
  it("says a firm's total as won alone or with other winners when it holds whole contracts won with others (owner, 15 December 2026)", () => {
    const s = composeEntitySummary({ ...authority, role: "supplier", withOthers: true, nConsortium: 349 })!;
    expect(text(s.sentences[0]!)).toBe(
      `A câștigat ${formatRon("1572884046.27")}, singură sau cu alți câștigători, din 782 de achiziții directe și 155 de contracte prin proceduri, între 2018 și 2026.`);
    // The largest client is named without a share: shares of a whole are never set against that total.
    expect(text(s.sentences[1]!)).toBe("Cel mai mare client: Rer Sud. Domeniu principal: lucrări de construcții (55%).");
    expect(s.sentences).toHaveLength(2);
    expect(s.partners.every((b) => b.estimated === undefined)).toBe(true);
    expect(s.sentences.map(text).join(" ")).not.toMatch(/consor|asocier|estimat/i);
  });
  it("keeps the sentences of a firm that always won alone", () => {
    const s = composeEntitySummary({ ...authority, role: "supplier", nDa: 0, nContracts: 1, nConsortium: 0, partners: [authority.partners[0]!] })!;
    expect(text(s.sentences[0]!)).toContain(" dintr-un contract prin procedură, între");
    expect(text(s.sentences[0]!)).not.toContain("singură");
    expect(text(s.sentences[1]!)).toContain("Cel mai mare client: Rer Sud (21%).");
  });
});

describe("summary wording never overstates the top subject area", () => {
  const withTop = (valueExact: string) => composeEntitySummary({ ...authority, nConsortium: 0,
    divisions: [{ code: "45", name: "Lucrări de construcţii", valueExact, n: 1 }] })!;
  it("names the top area with its share, never “most of the value” (owner, 1 November 2026: one short line)", () => {
    // total 1.572.884.046,27: half is 786.442.023,135
    expect(text(withTop("786442023.14").sentences[1]!)).toContain("Domeniu principal: lucrări de construcții (50%).");
    expect(text(withTop("471865213.88").sentences[1]!)).toContain("Domeniu principal: lucrări de construcții (30%).");
    expect(text(withTop("786442023.14").sentences[1]!)).not.toMatch(/cea mai mare parte/i);
  });
  it("uses the same rule for a supplier and never speaks of spending", () => {
    const s = composeEntitySummary({ ...authority, role: "supplier", nConsortium: 0,
      divisions: [{ code: "45", name: "Lucrări de construcţii", valueExact: "471865213.88", n: 1 }] })!;
    expect(text(s.sentences[1]!)).toContain("Domeniu principal: lucrări de construcții (30%).");
    const all = [s, composeEntitySummary(authority)!].flatMap((x) => [...x.sentences.map(text), x.subjectsTitle, x.partnersTitle]).join(" ");
    expect(all).not.toMatch(/cheltu|bani merg|mai ales|plătit/i);
  });
});

describe("summary edge cases", () => {
  it("is absent without recorded value", () => {
    expect(composeEntitySummary({ ...authority, totalExact: "0" })).toBeNull();
    expect(composeEntitySummary({ ...authority, nDa: 0, nContracts: 0 })).toBeNull();
  });
  it("omits years it cannot read and skips an unidentified top partner", () => {
    const s = composeEntitySummary({ ...authority, dateFrom: null, nConsortium: 0, divisions: [],
      partners: [{ partnerId: "0", partnerName: null, totalRon: 10, pct: 1, nConsortium: 0 }] })!;
    expect(s.sentences.map(text)).toEqual([
      `A atribuit ${formatRon("1572884046.27")} prin 782 de achiziții directe și 155 de contracte prin proceduri.`,
    ]);
  });
  it("never rounds a partial share up to 100% or a positive one down to 0%", () => {
    expect(shareLabel(0.9987)).toBe(">99%");
    expect(shareLabel(1)).toBe("100%");
    expect(shareLabel(0.004)).toBe("<1%");
    expect(shareLabel(0)).toBe("0%");
    expect(shareLabel(Number.NaN)).toBe("0%");
  });
  it("shows Romanian comma letters and a fallback division name", () => {
    expect(readableCpvName("Lucrări de construcţii şi Ţări Şes")).toBe("Lucrări de construcții și Țări Șes");
    expect(divisionLabel({ code: "99", name: null, valueExact: "1", n: 1 })).toBe("Diviziunea CPV 99");
  });
});

describe("contracts above the 1 mld. lei cap", () => {
  // Shaped on Municipiul Cluj-Napoca (Vlad's evidence): metro line I and the TR35 contract.
  const aboveCap = {
    count: 2,
    totalExact: "13790000000.00",
    rows: [
      { natId: "1", title: "Proiectare si executie Magistrala I de metrou si tren metropolitan Cluj-Napoca, Etapa I - sectiune metrou", contractNo: null, valueRonExact: "9060000000.00" },
      { natId: "2", title: "TR35 Proiectare si executie", contractNo: "12", valueRonExact: "4730000000.00" },
    ],
  };
  it("says in one short line that they are left out of the total, with their value and the list (UX audit Z5-04)", () => {
    const s = composeEntitySummary({ ...authority, aboveCap })!;
    const sentence = s.sentences[1]!;
    expect(text(sentence)).toBe(`2 contracte cu valoare probabil greșită (${formatRon("13790000000.00").replace(/ lei$/, "")}) sunt în afara totalului · Vezi în tabel ↓`);
    expect(sentence).toContainEqual({ text: "Vezi în tabel ↓", href: "#achizitii" });
  });
  it("says one contract in the singular and nothing without such contracts", () => {
    const one = aboveCapSentence({ count: 1, totalExact: "1200000000", rows: [{ natId: "9", title: null, contractNo: null, valueRonExact: "1200000000" }] })!;
    expect(text(one)).toBe(`Un contract cu valoare probabil greșită (${formatRon("1200000000").replace(/ lei$/, "")}) e în afara totalului · Vezi în tabel ↓`);
    expect(aboveCapSentence({ count: 0, totalExact: "0", rows: [] })).toBeNull();
    expect(aboveCapSentence(undefined)).toBeNull();
    // without such contracts the summary is unchanged
    expect(composeEntitySummary(authority)!.sentences.map(text).join(" ")).not.toContain("probabil greșită");
  });
  it("says how much of the goods bought directly was written as packages, as a note under the top", () => {
    const packages = { from: 2025, to: 2026, goodsValue: 8080353, packageN: 211, packageValue: 1940582, href: "/entitati/1?pachet=da&an=2025,2026#achizitii" };
    const line = packagesSentence("authority", packages)!;
    expect(text(line)).toBe(`24% din valoarea produselor cumpărate direct în 2025–2026 e în pachete fără detalii · 211 achiziții, ${formatRon("1940582")} · Vezi în tabel ↓`);
    expect(line.find((s) => typeof s !== "string" && s.tip)).toMatchObject({ text: "pachete fără detalii", tip: "pachet-fara-detalii" });
    expect(line.at(-1)).toMatchObject({ href: packages.href });
    // A firm sold them; one purchase is said in the singular.
    expect(text(packagesSentence("supplier", { ...packages, packageN: 1 })!)).toContain("produselor vândute direct în 2025–2026 e în pachete fără detalii · o achiziție,");
    expect(packagesSentence("authority", null)).toBeNull();
    expect(packagesSentence("authority", { ...packages, goodsValue: 0 })).toBeNull();
    // A note, never one of the sentences; without packages the summary is unchanged.
    const summary = composeEntitySummary({ ...authority, packages })!;
    expect(summary.notes.map(text).join(" ")).toContain("pachete fără detalii");
    expect(summary.sentences.map(text).join(" ")).not.toContain("pachete");
    expect(composeEntitySummary(authority)!.notes.map(text).join(" ")).not.toContain("pachete");
  });
  it("cuts long titles at a word", () => {
    expect(shortTitle("Scurt")).toBe("Scurt");
    // the sentence quotes the title itself: the title's own quotes and a glued "Contract" go
    expect(shortTitle('Contract"Proiectare și Execuție"')).toBe("Proiectare și Execuție");
    expect(shortTitle('"PROIECTARE SI EXECUȚIE LUCRĂRI: „Drum TransRegio Feleac TR 35”')).toBe("PROIECTARE SI EXECUȚIE LUCRĂRI: Drum TransRegio Feleac TR 35");
    // a word boundary too early in the text is not used: the cut stays near the limit
    expect(shortTitle(`${"a".repeat(30)} ${"b".repeat(60)}`)).toBe(`${"a".repeat(30)} ${"b".repeat(39)}…`);
    expect(shortTitle(`${"a".repeat(50)} ${"b".repeat(60)}`)).toBe(`${"a".repeat(50)}…`);
  });
});
