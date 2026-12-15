import { describe, expect, it } from "vitest";
import type { CompareEntity } from "../../lib/ask/compile";
import {
  cardSpan, facingRows, generalRow, jointRow, ownParts, ownPartsTip, partnersOfWhole, percent, perCapitaShown, riskWords, seatParts, seatRow, sharedSubtitle, wonWithOthers,
  yearColumns, yearReadout,
} from "./compare-answer";

/*
 * F4, the comparison's cards (final compare §3.4, §4): each context row with
 * the figures of the final's examples; an answer saved before F4 keeps
 * today's card.
 */

const entity = (patch: Partial<CompareEntity>): CompareEntity => ({
  entityId: "1", name: "A", county: "Cluj", role: "authority", value: 0, count: 0, cri: null, nFlags: 0, flags: [], population: null, ...patch,
});

describe("the card's years", () => {
  it("are the selection's from 2018, the older records apart; an older answer keeps its profile's years", () => {
    const timisoara = entity({ years: [{ year: 2014, value: 41.8, count: 1 }, { year: 2017, value: 2.1, count: 16 }, { year: 2018, value: 21.8, count: 214 }, { year: 2026, value: 555, count: 68 }] });
    expect(cardSpan(timisoara)).toEqual({ years: "2018–2026", older: 17 });
    expect(cardSpan(entity({ years: [{ year: 2014, value: 1 }], active: { from: 2014, to: 2026 } }))).toEqual({ years: "2014–2026", older: 0 });
  });
  it("draw the years before 2018 as one column, then every year to the last, the empty ones too", () => {
    const a = entity({ years: [{ year: 2018, value: 345, count: 506 }, { year: 2020, value: 232, count: 716 }] });
    const b = entity({ years: [{ year: 2014, value: 42, count: 1 }, { year: 2017, value: 2, count: 16 }, { year: 2019, value: 644, count: 284 }] });
    const columns = yearColumns(a, b);
    expect(columns.map((c) => c.short)).toEqual(["<2018", "2018", "2019", "2020"]);
    expect(columns[0]).toMatchObject({ label: "înainte de 2018", older: true, a: { value: 0, count: 0 }, b: { value: 44, count: 17 } });
    expect(columns[2]).toMatchObject({ a: { value: 0, count: 0 }, b: { value: 644, count: 284 } });
    expect(yearReadout(columns[1]!, { a: "Cluj-Napoca", b: "Timișoara" })).toEqual(["Cluj-Napoca: 345 lei · 506 înregistrări", "Timișoara: 0 lei · 0 înregistrări"]);
    expect(yearColumns(entity({ years: [{ year: 2025, value: 1, count: 1 }] }), entity({}))).toEqual([]);
  });
});

describe("the cards' context rows", () => {
  it("say the suppliers' seat by value, the unknown apart", () => {
    // Cluj-Napoca (final §4.2): 43% / 44% / 13%.
    const parts = seatParts({ same: 1_893_037_731, other: 1_916_681_819, abroad: 599_165_780, unknown: 825_903 })!;
    expect([percent(parts.same), percent(parts.other), percent(parts.abroad)]).toEqual(["43%", "43%", "14%"]);
    expect(seatParts({ same: 0, other: 0, abroad: 0, unknown: 0 })).toBeNull();
  });
  it("say the unknown seat as its own part, and nothing but that without the institution's county (S4 review)", () => {
    const row = seatRow(entity({ county: "Bucuresti", seats: { same: 6, other: 2, abroad: 0, unknown: 2 } }));
    expect(row && "words" in row ? row.words : row).toEqual(["în același județ 60%", "în alt județ 20%", "în străinătate 0%", "sediu necunoscut 20%"]);
    const known = seatRow(entity({ seats: { same: 6, other: 4, abroad: 0, unknown: 0 } }));
    expect(known && "words" in known ? known.words.length : known).toBe(3);
    // Electrocentrale Craiova: no county, 99% unknown; never „în același județ 0%”.
    expect(seatRow(entity({ county: null, seats: { same: 0, other: 0, abroad: 7, unknown: 702 } }))).toEqual({ none: "Județul instituției nu e cunoscut." });
    expect(seatRow(entity({ role: "supplier" }))).toBeNull();
  });
  it("show „Pe locuitor” only between two of one level (an older answer: both with a population)", () => {
    const townHall = entity({ population: 286_598, populationLevel: "local" }), council = entity({ population: 691_106, populationLevel: "county" });
    expect(perCapitaShown(townHall, entity({ population: 250_849, populationLevel: "local" }))).toBe(true);
    expect(perCapitaShown(townHall, council)).toBe(false);
    expect(perCapitaShown(townHall, entity({}))).toBe(false);
    expect(perCapitaShown(entity({ population: 1 }), entity({ population: 2 }))).toBe(true);
  });
  it("no longer says an institution's records against its contracts: a contract is counted once (15 December 2026)", () => {
    // An answer stored before still carries `distinct`; nothing reads it, and its count stays what was stored.
    const stored = entity({ count: 667, streams: { da: { value: 0, count: 0 }, contracts: { value: 1, count: 667, singleBid: null, bidsKnown: 0, distinct: 569 } } });
    const rows = facingRows(stored, entity({ entityId: "2" }), { dataset: "all", perCapita: false, period: null });
    expect(JSON.stringify(rows)).not.toMatch(/569|din .* contracte/);
  });
  it("add what is coded above a CPV domain", () => {
    expect(generalRow(entity({ general: 483_291_406.81 }))).toBe("+ 483,3 mil. lei pe coduri mai generale");
    expect(generalRow(entity({ general: 0 }))).toBeNull();
    expect(generalRow(entity({}))).toBeNull();
  });
});

describe("a firm's own total (owner, 15 December 2026)", () => {
  // CONSTRUCȚII ERBAȘU, all years and channels: 26,97 mld. lei, of which 20,89 mld. with other winners.
  const erbasu = entity({ role: "supplier", value: 26_966_422_943.43, withOthers: 20_888_700_000, count: 386,
    years: [{ year: 2024, value: 3_936_800_000, count: 66, withOthers: 3_612_100_000 }, { year: 2018, value: 453_500_000, count: 14, withOthers: 0 }] });
  const dedeman = entity({ entityId: "2", role: "supplier", value: 688_600_000, withOthers: 0, count: 484_328, years: [{ year: 2024, value: 88_400_000, count: 55_898, withOthers: 0 }] });

  it("has two parts where the firm won something with other winners, and none otherwise", () => {
    const parts = ownParts(erbasu)!;
    expect([Math.round(parts.alone / 1e5) / 10, Math.round(parts.joint / 1e5) / 10]).toEqual([6077.7, 20888.7]);
    expect(parts.alone + parts.joint).toBeCloseTo(erbasu.value, 2);
    expect(ownPartsTip(parts)).toBe("Singură: 6,1 mld. lei\nCu alți câștigători: 20,9 mld. lei\nValoarea întreagă a contractelor câștigate cu alți câștigători. SEAP nu publică partea fiecăruia.");
    // No contract with other winners, an institution, an answer stored before: the figure is drawn whole.
    expect(ownParts(dedeman)).toBeNull();
    expect(ownParts(entity({ value: 10 }))).toBeNull();
    // Never more than the figure it is a part of.
    expect(ownParts({ value: 5, withOthers: 7 })).toEqual({ alone: 0, joint: 5 });
  });
  it("says the part won with other winners in a year's readout, and draws it in the year's column", () => {
    const columns = yearColumns(erbasu, dedeman);
    const y2024 = columns.find((c) => c.key === "2024")!;
    expect(y2024.a.joint).toBe(3_612_100_000);
    expect(y2024.b.joint).toBe(0);
    expect(yearReadout(y2024, { a: "Erbașu", b: "Dedeman" })).toEqual([
      "Erbașu: 3,9 mld. lei (cu alți câștigători 3,6 mld. lei) · 66 de înregistrări", "Dedeman: 88,4 mil. lei · 55.898 de înregistrări"]);
  });
  it("puts the two parts first on a phone, only when one of the firms has the second", () => {
    const rows = facingRows(erbasu, dedeman, { dataset: "da", perCapita: false, period: null });
    expect(rows.slice(0, 2).map((r) => [r.key, r.label, r.a, r.b])).toEqual([
      ["alone", "Singură", "6,1 mld. lei", "688,6 mil. lei"], ["with-others", "Cu alți câștigători", "20,9 mld. lei", "0 lei"]]);
    expect(rows[1]!.tip).toMatchObject({ title: "Cu alți câștigători" });
    expect(facingRows(dedeman, dedeman, { dataset: "da", perCapita: false, period: null }).map((r) => r.key)).not.toContain("alone");
  });
  it("names the winners beside the two compared on a contract both won", () => {
    const others = [{ id: "7", name: "CONCELEX" }, { id: "8", name: "HELLIMED" }, { id: "9", name: "ALFA CONSTRUCT" }];
    expect(wonWithOthers({ nWinners: 2, others: [] })).toBeNull();
    expect(wonWithOthers({ nWinners: 3, others: others.slice(0, 1) })).toEqual({ named: [others[0]], more: null });
    expect(wonWithOthers({ nWinners: 4, others: others.slice(0, 2) })).toEqual({ named: others.slice(0, 2), more: null });
    // The others are named in the order of their names on every page (lib/consortium.ts coWinnerParts).
    expect(wonWithOthers({ nWinners: 5, others })).toEqual({ named: [others[2]], more: "încă 2" });
    // A winner the source does not name is counted, never invented.
    expect(wonWithOthers({ nWinners: 3, others: [] })).toEqual({ named: [], more: "încă un câștigător" });
    // A row stored before has no number of winners: its value is the two firms' parts, nothing is said of others.
    expect(wonWithOthers({})).toBeNull();
  });
});

describe("„Doar clienții comuni” on the cards (final §3.4)", () => {
  // CONSTRUCȚII ERBAȘU and TERRA GAZ: 15 shared clients; Erbașu 7,1 mld. of 12,1 mld.; 1,37 mld. won together in 37 contracts.
  const erbasu = entity({ role: "supplier", value: 7_122_902_650, count: 219, partners: 15, whole: { value: 12_108_775_346, count: 483, partners: 73 },
    joint: { value: 1_371_022_525, contracts: 37 } });
  it("say the shared clients, their share of the firm's whole selection and the part won together", () => {
    expect(sharedSubtitle(erbasu)).toBe("la 15 clienți comuni · 59% din totalul firmei");
    expect(partnersOfWhole(erbasu)).toBe("15 din 73");
    expect(jointRow(erbasu)).toBe("1,4 mld. lei · 37 de contracte · 19%");
  });
  it("say nothing of them without „Doar clienții comuni” or without a contract won together", () => {
    expect(sharedSubtitle(entity({}))).toBeNull();
    expect(partnersOfWhole(entity({ partners: 3 }))).toBeNull();
    expect(jointRow({ ...erbasu, joint: { value: 0, contracts: 0 } })).toBeNull();
  });
});

describe("the comparison as one table on a phone (UX audit Z3-05)", () => {
  const stream = (value: number, count: number, extra: object = {}) => ({ value, count, ...extra });
  const buzau = entity({
    name: "MUNICIPIUL BUZAU", county: "Buzău", value: 1_581_000_000, count: 983, partners: 282, population: 103_000, populationLevel: "local",
    streams: { da: stream(81_800_000, 782), contracts: stream(1_500_000_000, 201, { singleBid: 34, bidsKnown: 39 }) } as NonNullable<CompareEntity["streams"]>,
    seats: { same: 32, other: 64, abroad: 4, unknown: 0 }, hasProfile: true, score: 48, nFlags: 2, flags: ["da_split", "da_threshold"] as CompareEntity["flags"],
  });
  const focsani = entity({
    entityId: "2", name: "MUNICIPIUL FOCSANI", county: "Vrancea", value: 660_100_000, count: 2123, partners: 378, population: 66_000, populationLevel: "local",
    streams: { da: stream(21_700_000, 1915), contracts: stream(638_400_000, 208, { singleBid: 7, bidsKnown: 14 }) } as NonNullable<CompareEntity["streams"]>,
    seats: { same: 21, other: 66, abroad: 12, unknown: 1 }, hasProfile: true, score: 0, nFlags: 0, flags: [],
  });

  it("puts A and B on every row, in the cards' words, the seat as its percents", () => {
    const rows = facingRows(buzau, focsani, { dataset: "all", perCapita: true, period: "2018–2026" });
    expect(rows.map((r) => r.label)).toEqual(["Proceduri", "Directe", "O singură ofertă", "Firme furnizoare", "Furnizori din același județ", "Din alt județ",
      "Din străinătate", "Sediu necunoscut", "Pe locuitor, cumulat 2018–2026", "Risc", "Tipare"]);
    const by = Object.fromEntries(rows.map((r) => [r.key, [r.a, r.b]]));
    expect(by["single"]).toEqual(["34 din 39 (87%)", "7 din 14 (50%)"]);
    expect(by["seat-same"]).toEqual(["32%", "21%"]);
    expect(by["seat-unknown"]).toEqual(["0%", "1%"]);
    // The seats divide an institution's value between firms: marked as an estimate once it includes equal shares.
    expect(rows.find((r) => r.key === "seat-same")?.estimated).toBeUndefined();
    expect(facingRows({ ...buzau, seatsEstimated: true }, focsani, { dataset: "all", perCapita: true, period: null }).find((r) => r.key === "seat-same")?.estimated).toBe(true);
    expect(by["risk"]).toEqual(["48 din 100 · moderat · 2 tipare", "0 din 100 · fără semnal în scor"]);
    // Only one side has signals: the other shows „–” (null), the row stays.
    expect(by["flags"]?.[1]).toBeNull();
    expect(rows.find((r) => r.key === "single")?.tip).toEqual({ id: "oferte-cunoscute" });
  });

  it("leaves out what neither side has: no streams on one channel, no offers on direct acquisitions, no risk on an old answer", () => {
    const { hasProfile: _a, ...oldA } = buzau, { hasProfile: _b, ...oldB } = focsani;
    const rows = facingRows({ ...oldA, flags: [] }, oldB, { dataset: "da", perCapita: false, period: null });
    expect(rows.map((r) => r.key)).toEqual(["partners", "seat-same", "seat-other", "seat-abroad", "seat-unknown"]);
    expect(riskWords({ hasProfile: false, score: null, cri: null, nFlags: 0 })).toBe("fără profil: prea puține achiziții directe");
  });
});
