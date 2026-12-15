import { describe, expect, it } from "vitest";
import {
  buyerForm, jointShare, leadOverSecond, LEADER_MIN_DAS, levelWords, oneRecordShare, ownTotals, placeLargest, placeParts, placeShare, podiumPlaceIds, podiumRest, riskBandWord, riskPlaces, signalsWords,
  tiesNotDistinct, type Podium, type PodiumPlace,
} from "./entity-card-shared";
import { bareNational, podiumFactsOf, podiumOf } from "./entity-card";
import { ENTITY_CARD_MIN_DAS } from "./predicates";

/*
 * „Cine conduce?” (entity_card-3; entity_card-2: final entity_card §3.9–§3.10): the shapes and words the engine, the
 * answer, its CSV and a watch share. Pure.
 */

const place = (n: number, value: number, count = 10): PodiumPlace => ({ entityId: String(n), name: `Firma ${n}`, county: "Cluj", value, count });
const total = { value: 1000, count: 60, entities: 40 };

describe("the podium", () => {
  it("keeps places 1–3, the total they are counted against and the selection's beside a band's", () => {
    const places = [place(1, 500), place(2, 300), place(3, 100), place(4, 50)];
    const whole = podiumOf(places, total, undefined);
    expect(whole.places.map((p) => p.entityId)).toEqual(["1", "2", "3"]);
    expect(whole.total).toEqual(total);
    expect(whole.selection).toBeUndefined();
    // Under a band of CÂȘTIGĂTORII the share is the category's; the selection's total stays (owner decision entity_card 4).
    const band = podiumOf(places, total, { value: 600, count: 20, entities: 5 });
    expect(band.total).toEqual({ value: 600, count: 20, entities: 5 });
    expect(band.selection).toEqual(total);
    // Nothing gives the total: no share to say.
    expect(podiumOf(places, null, undefined).total).toBeNull();
  });

  it("says each place's share, the distance from place 2 and what the three leave", () => {
    const podium = podiumOf([place(1, 500), place(2, 300), place(3, 100)], total, undefined) as Podium;
    expect(placeShare(podium.places[0]!, podium.total)).toBe(0.5);
    expect(placeShare(podium.places[0]!, null)).toBeNull();
    expect(leadOverSecond(podium)).toBe(200);
    expect(leadOverSecond({ places: [place(1, 5)] })).toBeNull();
    // 1000 − 900 left, over the other 37 of 40.
    expect(podiumRest(podium)).toEqual({ entities: 37, value: 100, share: 0.1 });
    // Three places that are every entity leave no rest; neither does an unknown total.
    expect(podiumRest({ places: podium.places, total: { value: 900, count: 30, entities: 3 } })).toBeNull();
    expect(podiumRest({ places: podium.places, total: null })).toBeNull();
  });

  it("keeps a firm's own total with its second part: no share of the total, no rest, the lead between two own totals", () => {
    // What each firm won alone plus the whole value of the contracts won with other winners; the totals stay sums of shares.
    const own = (n: number, value: number, joint: number): PodiumPlace => ({ ...place(n, value), joint });
    const podium = podiumOf([own(1, 600, 570), own(2, 590, 570), own(3, 570, 570), own(4, 10, 0)], total, undefined);
    expect(podium.places.map((p) => p.joint)).toEqual([570, 570, 570]);
    expect(podium.total).toEqual(total);
    expect(ownTotals(podium)).toBe(true);
    expect(placeParts(podium.places[0]!)).toEqual({ alone: 30, joint: 570 });
    expect(placeParts(podium.places[2]!)).toEqual({ alone: 0, joint: 570 });
    // The three add up to more than the selection: they are not parts of it.
    expect(placeShare(podium.places[0]!, podium.total)).toBeNull();
    expect(podiumRest(podium)).toBeNull();
    expect(leadOverSecond(podium)).toBe(10);
    // A place without the second part (an institution's, an answer stored before) is a sum of shares, read as before.
    const shares = podiumOf([place(1, 500), place(2, 300)], total, undefined);
    expect("joint" in shares.places[0]!).toBe(false);
    expect(ownTotals(shares)).toBe(false);
    expect(placeParts(shares.places[0]!)).toBeNull();
    expect(placeShare(shares.places[0]!, shares.total)).toBe(0.5);
    // A second part past the value (two sums rounded apart) never leaves a negative first part.
    expect(placeParts({ value: 100, joint: 100.004 })).toEqual({ alone: 0, joint: 100 });
  });

  it("ranks the risk axis with the profiles the engine counts", () => {
    expect(LEADER_MIN_DAS).toBe(ENTITY_CARD_MIN_DAS);
  });

  it("keeps the podium's shape version while the answer is entity_card-3", () => {
    expect(podiumOf([place(1, 500)], total, undefined).version).toBe(2);
  });

  it("reads the national ranking's total from agg_national only where no condition narrows it", () => {
    expect(bareNational({ filters: {} })).toBe(true);
    expect(bareNational({ filters: { county: "" } })).toBe(true);
    expect(bareNational({ filters: { yearFrom: 2025 } })).toBe(false);
    expect(bareNational({ filters: {}, dataset: "da" })).toBe(false);
    expect(bareNational({ filters: {}, minimumRecords: { role: "supplier", count: 5 } })).toBe(false);
  });
});

describe("the facts of the places", () => {
  it("tag a quarter or more in joint contracts, and a single record from half of a place's value", () => {
    expect(jointShare(1000, { joint: 249 })).toBeNull();
    expect(jointShare(1000, { joint: 250 })).toBe(0.25);
    expect(jointShare(1000, { joint: 0 })).toBeNull();
    expect(jointShare(0, { joint: 5 })).toBeNull();
    expect(jointShare(1000, undefined)).toBeNull();
    expect(oneRecordShare({ value: 1000, count: 4 }, { largest: { value: 499, src: "contracts" } })).toBeNull();
    expect(oneRecordShare({ value: 1000, count: 4 }, { largest: { value: 500, src: "contracts" } })).toEqual({ share: 0.5, src: "contracts" });
    expect(oneRecordShare({ value: 1000, count: 4 }, undefined)).toBeNull();
    expect(oneRecordShare({ value: 1000, count: 1 }, { largest: { value: 1000, src: "contracts" } })).toEqual({ share: 1, src: "contracts" });
  });

  it("measure the largest record as the place's value is measured: the whole contract, or a firm's share of it", () => {
    const fact = { largest: { value: 900, src: "contracts" as const }, largestShare: { value: 300, src: "contracts" as const } };
    // A firm's own total holds the contract whole.
    expect(placeLargest({ joint: 900 }, fact)).toEqual(fact.largest);
    expect(oneRecordShare({ value: 1200, count: 4, joint: 900 }, fact)).toEqual({ share: 0.75, src: "contracts" });
    // A firm's sum of shares holds its share of it.
    expect(placeLargest({}, fact)).toEqual(fact.largestShare);
    expect(oneRecordShare({ value: 1200, count: 4 }, fact)).toBeNull();
    // An institution's facts have no share: its records are whole contracts.
    expect(placeLargest({}, { largest: fact.largest })).toEqual(fact.largest);
    expect(placeLargest({}, undefined)).toBeNull();
  });

  it("names the podium's places as what a records drawer may narrow to, place 1 alone for an older answer", () => {
    const place = (entityId: string) => ({ entityId, name: entityId, county: null, value: 1, count: 1 });
    expect(podiumPlaceIds({ card: { entityId: "1" }, podium: { places: [place("1"), place("2"), place("3")] } })).toEqual(["1", "2", "3"]);
    expect(podiumPlaceIds({ card: { entityId: "1" } })).toEqual(["1"]);
  });

  it("add the channels' records: the joint value, the largest record and the firm's filing", () => {
    const facts = podiumFactsOf(
      [
        { id: "1", joint: "300.5", largest: "900", largest_src: "contracts" },
        { id: "1", joint: "0", largest: "950", largest_src: "da" },
        { id: "2", joint: "10", largest: null, largest_src: null },
      ],
      [{ id: "1", employees: 12, employees_year: 2024, first_activity: "2019-05-02T00:00:00" }],
      ["1", "2", "3"],
    );
    expect(facts[0]).toEqual({ entityId: "1", joint: 300.5, largest: { value: 950, src: "da" }, employees: 12, employeesYear: 2024, firstActivity: "2019-05-02" });
    expect(facts[1]).toMatchObject({ entityId: "2", joint: 10, largest: null, employees: null, employeesYear: null, firstActivity: null });
    expect(facts[2]).toMatchObject({ entityId: "3", joint: 0, largest: null });
    // A firm's rows carry its largest share too: the whole contract may be the largest record while a direct acquisition is the largest share.
    const firm = podiumFactsOf(
      [{ id: "1", joint: "300", largest: "1800", largest_share: "600", largest_src: "contracts" }, { id: "1", joint: "0", largest: "950", largest_share: "950", largest_src: "da" }],
      [], ["1"],
    );
    expect(firm[0]).toMatchObject({ largest: { value: 1800, src: "contracts" }, largestShare: { value: 950, src: "da" } });
  });
});

describe("the risk axis", () => {
  it("numbers the places by the displayed score, a tie sharing its place", () => {
    expect(riskPlaces([{ score: 88 }, { score: 71 }, { score: 71 }, { score: 60 }])).toEqual([1, 2, 2, 4]);
    expect(riskPlaces([{ score: 0 }, { score: 0 }])).toEqual([1, 1]);
  });

  it("says a score's band in the words beside its pill", () => {
    expect([riskBandWord(88), riskBandWord(68), riskBandWord(67), riskBandWord(40), riskBandWord(39), riskBandWord(10), riskBandWord(9), riskBandWord(0)])
      .toEqual(["pronunțat", "pronunțat", "moderat", "moderat", "slab", "slab", "fără semnal în scor", "fără semnal în scor"]);
  });
});

describe("an answer stored as entity_card-2 (the old index)", () => {
  it("writes a level and its signals as the answer said them", () => {
    expect(levelWords(0.2)).toBe("0,20");
    expect(levelWords(1)).toBe("1,00");
    expect(signalsWords({ maxFlags: 1, criteria: 5 })).toBe("1 semnal din 5");
    expect(signalsWords({ maxFlags: 4, criteria: 4 })).toBe("4 semnale din 4");
  });

  it("does not tell the group apart when over half of the pool is at the top, or the top is one signal", () => {
    expect(tiesNotDistinct({ count: 14, pool: 19, maxFlags: 1 })).toBe(true);
    expect(tiesNotDistinct({ count: 10, pool: 19, maxFlags: 3 })).toBe(true);
    expect(tiesNotDistinct({ count: 9, pool: 19, maxFlags: 3 })).toBe(false);
    // A group of one is no tie; a single signal at the top is the same for everyone.
    expect(tiesNotDistinct({ count: 1, pool: 3, maxFlags: 1 })).toBe(false);
    expect(tiesNotDistinct({ count: 6, pool: 53_556, maxFlags: 1 })).toBe(true);
    expect(tiesNotDistinct({ count: 6, pool: 53_556, maxFlags: 4 })).toBe(false);
  });

  it("marks a buyer whose name shows a company or an association, never an institution", () => {
    expect(buyerForm("Eco Rural Consulting SRL-D")).toBe("societate");
    expect(buyerForm("SC RADIOTHERAPY CENTER CLUJ SRL")).toBe("societate");
    expect(buyerForm("INDUSTRIAL PARC S.R.L.")).toBe("societate");
    expect(buyerForm("Popescu Ion PFA")).toBe("societate");
    expect(buyerForm("ASOCIATIA CLUB SPORTIV PROGRESUL PECICA")).toBe("asociație");
    expect(buyerForm("Asociația de Dezvoltare Intercomunitară Nasaud")).toBe("asociație");
    expect(buyerForm("Fundația Comunitară Cluj")).toBe("asociație");
    expect(buyerForm("EURO APAVOL")).toBeNull();
    expect(buyerForm("Ocolul Silvic Rasinari R.A.")).toBeNull();
    expect(buyerForm("Spitalul Clinic Judetean de Urgenta Cluj-Napoca")).toBeNull();
    expect(buyerForm("Primaria Comunei Pâslaru")).toBeNull();
    // A word that only contains the letters is no legal form.
    expect(buyerForm("Liceul Tehnologic Sirul")).toBeNull();
  });
});
