import { describe, expect, it } from "vitest";
import type { DaTx } from "@/lib/marts";
import { contractKindLabel, recordValue, recordValueExact, republishedContractKeys, txRowKey } from "./tx-rows";

const row = (over: Partial<DaTx>): DaTx => ({
  src: "contract", sicapDaId: "1", daCode: "16732", partnerId: "10", partnerName: "ALLIANCE", county: null,
  cpvCode: null, cpvName: "Diverse medicamente", estimatedValueRon: null, closingValue: 34022764.8,
  finalizationDate: "2025-08-01", daFlags: [], procedureType: null, caNoticeId: "215",
  singleBidder: null, natId: "107767548", valueSuspect: false, nWinners: 3, contractValueFull: 102068294.4,
  coWinners: [], financialKind: "framework", ...over,
});

describe("entity table rows", () => {
  it("marks the same contract published under two award notices", () => {
    const rows = [row({}), row({ sicapDaId: "2", caNoticeId: "222", natId: "108110285" }), row({ sicapDaId: "3", daCode: "99", caNoticeId: "300" })];
    expect([...republishedContractKeys(rows)]).toEqual([txRowKey(rows[0]!), txRowKey(rows[1]!)]);
  });

  it("does not mark other winners, different values or direct acquisitions", () => {
    // The same number, date and value with another set of winners is another contract.
    const others = [row({ coWinners: [{ id: "11", name: "B" }] }), row({ sicapDaId: "2", caNoticeId: "222", coWinners: [{ id: "12", name: "C" }] })];
    expect(republishedContractKeys(others).size).toBe(0);
    // The same winners, whoever the row names first, are the same contract.
    const same = [row({ coWinners: [{ id: "11", name: "B" }] }), row({ sicapDaId: "2", caNoticeId: "222", partnerId: "11", coWinners: [{ id: "10", name: "ALLIANCE" }] })];
    expect(republishedContractKeys(same).size).toBe(2);
    // The value compared is the contract's, not a winner's share of it.
    expect(republishedContractKeys([row({}), row({ sicapDaId: "2", caNoticeId: "222", closingValue: 1 })]).size).toBe(2);
    expect(republishedContractKeys([row({}), row({ sicapDaId: "2", caNoticeId: "222", contractValueFull: 1 })]).size).toBe(0);
    expect(republishedContractKeys([row({ src: "da" }), row({ src: "da", sicapDaId: "2", caNoticeId: "222" })]).size).toBe(0);
    // Two records under the same notice are not called a republication.
    expect(republishedContractKeys([row({}), row({ sicapDaId: "2" })]).size).toBe(0);
  });

  it("labels framework ceilings and addenda without claiming how totals treat them", () => {
    expect(contractKindLabel("framework")?.text).toBe("plafon acord-cadru");
    expect(contractKindLabel("framework")?.title).toContain("nu valoarea comenzilor efective");
    expect(contractKindLabel("amendment")?.text).toBe("act adițional");
    expect(contractKindLabel("contract")).toBeNull();
    expect(contractKindLabel(null)).toBeNull();
  });

  it("shows a contract at its whole value and a direct acquisition at its own", () => {
    // Three winners: the row's value is the contract's, never the 34 million of one equal share.
    expect(recordValue(row({}))).toBe(102068294.4);
    expect(recordValueExact(row({ closingValueExact: "34022764.8", contractValueFullExact: "102068294.40" }))).toBe("102068294.40");
    expect(recordValue(row({ nWinners: 1, closingValue: 500, contractValueFull: 500 }))).toBe(500);
    // A contract row without the whole value keeps the one it has.
    expect(recordValue(row({ contractValueFull: null }))).toBe(34022764.8);
    expect(recordValueExact(row({ contractValueFull: null, closingValueExact: "34022764.8" }))).toBe("34022764.8");
    const da = row({ src: "da", nWinners: null, contractValueFull: null, closingValue: 1200.5, closingValueExact: "1200.50" });
    expect([recordValue(da), recordValueExact(da)]).toEqual([1200.5, "1200.50"]);
  });

  it("keys a row by its record alone: an institution's contract is one row whatever its winners", () => {
    expect(txRowKey(row({ partnerId: "10" }))).toBe(txRowKey(row({ partnerId: "11" })));
    expect(txRowKey(row({}))).not.toBe(txRowKey(row({ src: "da" })));
  });
});
