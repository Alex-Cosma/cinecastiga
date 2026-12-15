import { describe, expect, it } from "vitest";
import { entityRiskDrift, entityTotalsDrift, recordParties } from "./anchete";

// rf-2026.18: a dossier's entity is compared on its risk score; a clip saved on the old index is not a change.
describe("an entity clip's risk against today's", () => {
  const live = { score: 73, nFlags: 2, flags: ["da_split", "da_round"] };
  it("reports the score and the patterns when both sides have a score", () => {
    expect(entityRiskDrift({ score: 73, nFlags: 2 }, live)).toEqual({ drift: [], methodologyChanged: false });
    expect(entityRiskDrift({ score: 60, nFlags: 1 }, live)).toEqual({ drift: ["riscul", "tiparele"], methodologyChanged: false });
    expect(entityRiskDrift({ score: 60, nFlags: 2 }, live)).toEqual({ drift: ["riscul"], methodologyChanged: false });
  });
  it("says the methodology changed for a snapshot of the old index (a clip's number, a capture's text)", () => {
    expect(entityRiskDrift({ cri: 0.6, nFlags: 3, flags: ["da_split"] }, live)).toEqual({ drift: [], methodologyChanged: true });
    expect(entityRiskDrift({ cri: "0.6000", nFlags: 3, riskProfiles: [] }, live)).toEqual({ drift: [], methodologyChanged: true });
    expect(entityRiskDrift({ cri: null, nFlags: 0 }, live)).toEqual({ drift: [], methodologyChanged: true });
  });
  it("compares nothing when either side has no profile", () => {
    expect(entityRiskDrift({ name: "Comuna X", roles: {} }, live)).toEqual({ drift: [], methodologyChanged: false });
    expect(entityRiskDrift({ score: 40, nFlags: 1 }, { score: null, nFlags: 0 })).toEqual({ drift: [], methodologyChanged: false });
    expect(entityRiskDrift({ cri: 0.2, nFlags: 1 }, { score: null, nFlags: 0 })).toEqual({ drift: [], methodologyChanged: false });
  });
});

// Owner, 15 December 2026: a firm's total became what it won alone plus the whole value of what it won with other
// winners. A saved item is compared on the basis it was written on, so the new rule is never read as a change of data.
describe("an entity clip's totals against today's", () => {
  // Today's reading keeps both: the sum of shares (`totalRon`, as before) and the firm's own totals.
  const live = { roles: { supplier: { totalRon: "7003147919.95", aloneRon: "6077698177.4", withOthersRon: "20888724766.03", ownTotalRon: "26966422943.43", nWithOthers: 171, totalsBasis: "own" },
    authority: { totalRon: "1000000" } } };
  it("reads a firm saved before on the sum of shares it holds: no difference where the data did not move", () => {
    expect(entityTotalsDrift({ roles: { supplier: { totalRon: "7003147919.95" }, authority: { totalRon: "1000000" } } }, live)).toEqual([]);
    expect(entityTotalsDrift({ roles: { supplier: { totalRon: "6500000000" } } }, live)).toEqual(["total (supplier)", "total (authority)"]);
  });
  it("reads a firm saved with its own totals on its own total", () => {
    const saved = { roles: { supplier: { ...live.roles.supplier }, authority: { totalRon: "1000000" } } };
    expect(entityTotalsDrift(saved, live)).toEqual([]);
    // The shares did not move, the whole value of what it won with others did: that is a change of the firm's total.
    expect(entityTotalsDrift({ roles: { supplier: { ...live.roles.supplier, ownTotalRon: "20000000000" }, authority: { totalRon: "1000000" } } }, live)).toEqual(["total (supplier)"]);
    // The daily trickle (under 0.5%) is not a revision.
    expect(entityTotalsDrift({ roles: { supplier: { ...live.roles.supplier, ownTotalRon: "26900000000" }, authority: { totalRon: "1000000" } } }, live)).toEqual([]);
  });
});

describe("who bought from whom in a saved contract", () => {
  it("names every winner: from the rows of a capture kept per winner, or from the one row of a contract kept whole", () => {
    const perWinner = [{ authorityId: "1", authority: "Primăria X", supplierId: "21", supplier: "ALFA SRL" }, { authorityId: "1", authority: "Primăria X", supplierId: "22", supplier: "BETA SA" }];
    const whole = [{ authorityId: "1", authority: "Primăria X", supplierId: "21", supplier: "ALFA SRL", valueBasis: "contract", winners: [{ id: "21", name: "ALFA SRL" }, { id: "22", name: "BETA SA" }] }];
    const expected = { authorityId: "1", authority: "Primăria X", suppliers: [{ id: "21", name: "ALFA SRL" }, { id: "22", name: "BETA SA" }] };
    expect(recordParties(perWinner)).toEqual(expected);
    expect(recordParties(whole)).toEqual(expected);
  });
});
