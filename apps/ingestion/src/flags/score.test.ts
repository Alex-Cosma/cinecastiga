import { describe, expect, it } from "vitest";
import { scoreProfile, type ProfileMeasures } from "./score.js";

/*
 * The risk score of one profile from its measures (rf-2026.20, owner
 * decisions of 3 November 2026). The SQL that measures the profiles is
 * covered by normalize/marts.integration.test.ts; the strengths and the
 * family formula by packages/db/src/profile-flags.test.ts.
 */
const measures = (over: Partial<ProfileMeasures>): ProfileMeasures => ({
  eid: "1", role: "authority", n: 100, v: 1_000_000, regime: "classic", utility: false, inhouse: false,
  above: null, groups: [], round: null, december: null, concentration: null, dependence: null, capacity: [],
  ...over,
});
const group = (partner: string, total: number, n = 2, ceiling = 100_000) =>
  ({ partner, total, n, ceiling, annex2Share: 0, association: false, massSupplier: false, cpvClass: null as string | null });
const firm = { eid: "9", role: "supplier" as const, regime: null };

describe("scoreProfile", () => {
  it("scores 0 with no parts when nothing counts", () => {
    expect(scoreProfile(measures({}))).toEqual({ eid: "1", role: "authority", score: 0, scoreRaw: 0, codes: [], parts: {}, note: null });
  });

  it("combines families and gives each criterion its points and facts", () => {
    const s = scoreProfile(measures({
      groups: [group("7", 200_000), group("8", 100_000)], // weights 1 (2× the ceiling) and 0 (1×): 20% → 2.81 (rf-2026.25 curve)
      round: { o: 30, e: 2 }, // θ = 31/3: log2 = 3.37 → 3
      concentration: { share: 0.9, rawShare: 0.92, partner: "7" },
      december: { years: 6, top2: 2.5, flagged: [{ y: 2024, pct: 0.61 }] },
    }));
    expect(s.codes).toEqual(["da_split", "da_round", "da_year_end", "da_concentration"]);
    expect(s.parts["da_round"]).toMatchObject({ x: 3, n: 30, expected: 2 });
    expect(s.parts["da_split"]).toMatchObject({ groups: 1, partners: 1, share: 0.2, wholeShare: 0.2, total: 1_000_000 });
    expect(Number(s.parts["da_split"]!["x"])).toBeCloseTo(2.8075, 3);
    // avoid = min(4, 3 + 0.4 · 3); relation = 2 (cap); calendar = 1.25 × (2.5·6/8 − 1)/1.5 = 0.729
    const left = (1 - 0.2 * 4) * (1 - 0.2 * 2) * (1 - 0.2 * (1.25 * (2.5 * 6 / 8 - 1) / 1.5));
    expect(s.scoreRaw).toBeCloseTo(100 * (1 - left), 6);
    expect(Object.values(s.parts).reduce((a, p) => a + Number(p["pts"]), 0)).toBe(s.score);
  });

  it("weighs an institution's repeated purchases by their share of everything it contracted (rf-2026.25)", () => {
    // The same groups, 20% of the direct acquisitions: a commune whose direct acquisitions are its spending, then a
    // city that contracted 100 times more through procedures (the groups are 0.2% of all it contracted).
    const commune = scoreProfile(measures({ groups: [group("7", 200_000)], total: 1_000_000 }));
    const city = scoreProfile(measures({ groups: [group("7", 200_000)], total: 100_000_000 }));
    expect(Number(commune.parts["da_split"]!["x"])).toBeCloseTo(2.8075, 3);
    expect(Number(city.parts["da_split"]!["x"])).toBeCloseTo(2.8075 * (0.5 + 0.5 * (1 - Math.exp(-0.002 / 0.02))), 3);
    expect(city.parts["da_split"]).toMatchObject({ share: 0.2, wholeShare: 0.002, total: 100_000_000 });
    expect(city.score).toBeLessThan(commune.score);
    // A firm keeps its scale: no total, no weight.
    const seller = scoreProfile(measures({ ...firm, groups: [group("7", 200_000)], total: 100_000_000 }));
    expect(seller.parts["da_split"]).not.toHaveProperty("wholeShare");
  });

  it("weighs a firm's above-ceiling sales by decision B", () => {
    const spread = scoreProfile(measures({ ...firm, above: { n: 16, events: 16, value: 800_000, top2: 0.3, partners: 14 } }));
    expect(spread.parts["da_above_ceiling"]).toMatchObject({ x: 1.5, events: 16, partners: 14 });
    expect(spread.score).toBe(30);
    const close = scoreProfile(measures({ ...firm, above: { n: 16, events: 16, value: 800_000, top2: 0.9, partners: 2 } }));
    expect(close.parts["da_above_ceiling"]).toMatchObject({ x: 3 });
    const utility = scoreProfile(measures({ ...firm, utility: true, above: { n: 10, events: 10, value: 16_000, top2: 0.3, partners: 10 } }));
    expect(utility.score).toBeLessThan(10);
  });

  it("counts a dependent firm's capacity once (rf-2026.22, S2: no capture)", () => {
    const s = scoreProfile(measures({
      ...firm, n: 12, v: 5_590_000,
      dependence: { share: 0.98, partnerShare: 0.1, partner: "3" },
      capacity: [{ year: 2024, ratio: 8, turnover: 500_000, turnoverYear: 2024, value: 4_000_000, employees: 1, implausible: false, young: false, zeroStaff: false }],
    }));
    // dependence 4/3 by the shares, held at the count cap of 12 DAs (1.2); capacity 2 + 5/7 under the value cap of 5.59M (3)
    expect(s.parts["da_dependence"]).toMatchObject({ x: 1.2 });
    expect(s.parts["da_dependence"]).not.toHaveProperty("capture");
    expect(s.parts["da_capacity"]).toMatchObject({ year: 2024, ratio: 8 });
    expect(s.scoreRaw).toBeCloseTo(100 * (1 - (1 - 0.2 * 1.2) * (1 - 0.2 * (2 + 5 / 7))), 6);
    expect(s.score).toBe(65);
  });

  it("holds a firm's buyer duty over the whole family when its groups are spread (rf-2026.22, B7)", () => {
    const round = { o: 40, e: 1 };
    // five institutions with one group each: the top two hold 40% of the groups' weight → cap 1.5 on the family
    const spread = scoreProfile(measures({ ...firm, groups: ["2", "3", "4", "5", "6"].map((p) => group(p, 600_000, 4)), round }));
    const close = scoreProfile(measures({ ...firm, groups: [group("2", 600_000, 4)], round }));
    const roundOnly = scoreProfile(measures({ ...firm, round }));
    expect(spread.score).toBe(30); // avoid = min(1.5, 3 + 0.4 · x_split)
    expect(close.score).toBeGreaterThan(spread.score);
    expect(roundOnly.score).toBe(60); // no share of its own: no duty cap
  });

  it("keeps capacity alone at 'slab' and gives the institution's own firm no score", () => {
    const cap = [{ year: 2024, ratio: 40, turnover: 10_000, turnoverYear: 2024, value: 400_000, employees: 2, implausible: false, young: false, zeroStaff: false }];
    expect(scoreProfile(measures({ ...firm, capacity: cap })).score).toBe(30);
    const own = scoreProfile(measures({ ...firm, inhouse: true, capacity: cap, round: { o: 40, e: 1 } }));
    expect(own).toMatchObject({ score: 0, codes: [], note: "inhouse" });
  });

  it("holds the frequencies and shares at the count cap", () => {
    const s = scoreProfile(measures({ n: 12, v: 3_000_000, round: { o: 8, e: 0 }, concentration: { share: 0.95, rawShare: 0.95, partner: "2" } }));
    expect(s.parts["da_round"]?.["x"]).toBeCloseTo(1.2); // the count of 12 DAs, whatever the value
    expect(s.parts["da_concentration"]?.["x"]).toBeCloseTo(1.2);
  });

  it("gives no score under 10 DAs or under 10 points (rf-2026.22, S4b and S9b)", () => {
    const few = scoreProfile(measures({ n: 8, v: 3_000_000, round: { o: 8, e: 0 } }));
    expect(few).toMatchObject({ score: 0, codes: [], parts: {} });
    const weak = scoreProfile(measures({ concentration: { share: 0.54, rawShare: 0.54, partner: "2" } })); // x 0.4 → 8 points
    expect(weak).toMatchObject({ score: 0, codes: [], parts: {} });
    expect(weak.scoreRaw).toBeCloseTo(8, 6);
  });

  it("leaves recurring supply out of the repeated purchases (rf-2026.22, S5)", () => {
    const medical = { ...group("7", 300_000, 3), cpvClass: "3369" };
    expect(scoreProfile(measures({ groups: [medical] })).score).toBe(0);
    expect(scoreProfile(measures({ groups: [{ ...medical, cpvClass: "4521" }] })).score).toBeGreaterThan(0);
  });

  it("counts a firm at its start as one level, whichever of the two signals it has, and keeps their facts (rf-2026.26)", () => {
    const young = [{ year: 2024, ratio: 0.8, value: 300_000, turnover: 375_000, firmYear: 2 }, { year: 2025, ratio: 0.93, value: 357_677, turnover: 384_156, firmYear: 3 }];
    const one = scoreProfile(measures({ ...firm, n: 56, v: 931_869, youngReliance: young }));
    expect(one).toMatchObject({ score: 20, codes: ["fin_young_reliance"] });
    // The year said is the one with the largest value; the family's size is not the ratio's.
    expect(one.parts["fin_young_reliance"]).toMatchObject({ x: 1, pts: 20, year: 2025, ratio: 0.93, value: 357_677, turnover: 384_156, firmYear: 3, years: 2 });
    const first = scoreProfile(measures({ ...firm, n: 12, v: 400_000, firstMonth: { total: 1_250_000, count: 3, ageDays: 11 } }));
    expect(first).toMatchObject({ score: 20, codes: ["da_first_month"] });
    expect(first.parts["da_first_month"]).toMatchObject({ x: 1, pts: 20, total: 1_250_000, count: 3, ageDays: 11 });
    // Both together are still one level, their points adding up to the same score.
    const both = scoreProfile(measures({ ...firm, n: 56, v: 931_869, youngReliance: young, firstMonth: { total: 150_000, count: 2, ageDays: 20 } }));
    expect(both.score).toBe(20);
    expect(both.codes).toEqual(["da_first_month", "fin_young_reliance"]);
    expect(Object.values(both.parts).reduce((a, p) => a + Number(p["pts"]), 0)).toBe(20);
    // Beside another family it combines as any family does: 100 × (1 − (1 − 0.2 × 2) × (1 − 0.2)).
    const beside = scoreProfile(measures({ ...firm, n: 40, v: 2_000_000, youngReliance: young, dependence: { share: 0.925, partnerShare: 0.3, partner: "3" } }));
    expect(beside.scoreRaw).toBeCloseTo(100 * (1 - (1 - 0.2 * Number(beside.parts["da_dependence"]!["x"])) * 0.8), 2);
    // Under 10 direct purchases there is no score, as for every criterion; an institution has no such family.
    expect(scoreProfile(measures({ ...firm, n: 9, v: 931_869, youngReliance: young })).score).toBe(0);
    expect(scoreProfile(measures({ youngReliance: young, firstMonth: { total: 150_000, count: 2, ageDays: 20 } })).score).toBe(0);
  });

  it("notes the regime of an association, and gives a private buyer no score (rf-2026.22, S10)", () => {
    expect(scoreProfile(measures({ regime: "association", round: { o: 8, e: 0 } })).note).toBe("association");
    expect(scoreProfile(measures({ regime: "private_buyer", round: { o: 40, e: 1 } }))).toMatchObject({ score: 0, codes: [], note: "private_buyer" });
  });
});
