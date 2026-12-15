import { describe, expect, it } from "vitest";
import { assertConnectionIdentity, connectionIdentity, parseConnectionInput, parseConnectionUnionInput } from "./connections";
import { connectionOwn, connectionPairSpec, connectionUnion, sharedOnceText, type ConnectionEntity, type ConnectionUnionRow } from "./connections-shared";

const parse = (extra = "") => parseConnectionInput(new URLSearchParams(`entityId=123&role=authority${extra}`));
describe("connection scope and identity", () => {
  it("defaults to both disjoint streams and keeps explicit narrow filters", () => {
    expect(parse()).toEqual({ entityId: "123", role: "authority", dataset: "all", search: "", page: 1 });
    expect(parse("&dataset=contracts&yearFrom=2024&yearTo=2025&search=%20spații%20&page=2&excludeEntityId=45"))
      .toMatchObject({ dataset: "contracts", yearFrom: 2024, yearTo: 2025, search: "spații", page: 2, excludeEntityId: "45" });
  });
  it("fails closed on unsupported, ambiguous or malformed filters", () => {
    for (const extra of ["&dataset=ted", "&yearFrom=2025&yearTo=2024", "&yearFrom=no", "&yearTo=2100", "&page=0", "&page=-1",
      "&supplierId=24", "&dataset=all&dataset=da", "&identity=anything", "&checkpointId=123", "&excludeEntityId=0", "&partnerId=0", "&partnerId=9007199254740992", "&search="+"x".repeat(151)]) expect(() => parse(extra)).toThrow();
    expect(() => parseConnectionInput(new URLSearchParams("entityId=9007199254740992&role=authority"))).toThrow();
  });
  it("builds the original pair source selection without top-N or count semantics", () => {
    expect(connectionPairSpec({ id: "123", name: "Authority" }, { id: "456", name: "Supplier" }, { dataset: "contracts", yearFrom: 2024 }))
      .toEqual({ block: "stat", measure: "value", dataset: "contracts", filters: { authorityId: 123, authorityName: "Authority", supplierId: 456, supplierName: "Supplier", yearFrom: 2024 } });
  });
  it("keeps legal-identity renames stable, binds ID reuse and rejects unknown receipts", () => {
    const row = { id: "123", cui: "456", foreign: null, sicap: ["supplier:2"], fallback: "name-before" };
    const identity = connectionIdentity(row);
    expect(connectionIdentity({ ...row, fallback: "name-after" })).toBe(identity);
    expect(connectionIdentity({ ...row, cui: "789" })).not.toBe(identity);
    expect(connectionIdentity({ ...row, id: "456" })).not.toBe(identity);
    expect(connectionIdentity({ ...row, cui: null, sicap: ["b", "a"] })).toBe(connectionIdentity({ ...row, cui: null, sicap: ["a", "b"] }));
    expect(() => assertConnectionIdentity({ identity } as ConnectionEntity, "0".repeat(64))).toThrow(/Identitatea/);
  });
});

describe("a firm's own number from the sums of its rows", () => {
  it("is what it won alone plus the whole value of the contracts won with other winners", () => {
    // Shares of 13 with 7 of them from contracts with several winners, whose whole value is 21: alone 6, together 27.
    expect(connectionOwn({ totalExact: "13", jointPartExact: "7", jointFullExact: "21" })).toEqual({ alone: 6, joint: 21, total: 27 });
  });
  it("is the sum of the rows for a firm that always won alone, and for sums that carry no such columns", () => {
    expect(connectionOwn({ totalExact: "13", jointPartExact: "0", jointFullExact: "0" })).toEqual({ alone: 13, joint: 0, total: 13 });
    expect(connectionOwn({ totalExact: "13" })).toEqual({ alone: 13, joint: 0, total: 13 });
  });
});

describe("several firms at one institution, read together", () => {
  // What the database hands over: records that cannot repeat between firms added up (no contract id), and a contract
  // with several winners once per winner among the firms, at the contract's whole value in both readings.
  const added = (src: "da" | "contracts", rows: number, seapExact: string, realExact = seapExact): ConnectionUnionRow => ({ src, contractId: null, rows, seapExact, realExact });
  const winner = (contractId: string, seapExact: string, realExact = seapExact): ConnectionUnionRow => ({ src: "contracts", contractId, rows: 1, seapExact, realExact });

  it("counts a contract both firms won once, at its whole value", () => {
    // Firm A: one contract alone (100) and the shared one (900 whole). Firm B: only the shared one. Each firm's own
    // number holds the 900: 1000 and 900. Together 1000, not 1900.
    expect(connectionUnion([added("contracts", 1, "100", "110"), winner("7", "900", "990"), winner("7", "900", "990")]))
      .toEqual({ seapExact: "1000.00", realExact: "1100.00", daRows: 0, contracts: 2, sharedContracts: 1 });
  });
  it("adds up firms that share no contract, also when each won contracts with other winners", () => {
    expect(connectionUnion([added("contracts", 3, "300.50"), winner("7", "900"), winner("8", "50.25")]))
      .toEqual({ seapExact: "1250.75", realExact: "1250.75", daRows: 0, contracts: 5, sharedContracts: 0 });
  });
  it("includes the direct acquisitions of every firm, counted apart from contracts", () => {
    expect(connectionUnion([added("da", 12, "40000.10", "43000.00"), added("contracts", 1, "100"), winner("7", "900"), winner("7", "900")]))
      .toEqual({ seapExact: "41000.10", realExact: "44000.00", daRows: 12, contracts: 2, sharedContracts: 1 });
    expect(connectionUnion([added("da", 2, "5")])).toEqual({ seapExact: "5.00", realExact: "5.00", daRows: 2, contracts: 0, sharedContracts: 0 });
  });
  it("holds for three firms: a contract of all three and one of two of them are each there once", () => {
    expect(connectionUnion([winner("7", "900"), winner("8", "60"), winner("7", "900"), winner("7", "900"), winner("8", "60"), winner("9", "5"), added("da", 3, "30")]))
      .toEqual({ seapExact: "995.00", realExact: "995.00", daRows: 3, contracts: 3, sharedContracts: 2 });
  });
  it("is zero for no records", () => {
    expect(connectionUnion([])).toEqual({ seapExact: "0.00", realExact: "0.00", daRows: 0, contracts: 0, sharedContracts: 0 });
  });
  it("says in the tip how many contracts both won, and nothing where there is none", () => {
    expect(sharedOnceText(0)).toBeNull();
    expect(sharedOnceText(1)).toBe("Un contract câștigat de amândouă e numărat o singură dată.");
    expect(sharedOnceText(3)).toBe("3 contracte câștigate de amândouă sunt numărate o singură dată.");
    expect(sharedOnceText(20)).toBe("20 de contracte câștigate de amândouă sunt numărate o singură dată.");
    for (const n of [1, 3, 20]) expect(sharedOnceText(n)).not.toMatch(/asocier|consor/i);
  });
  it("takes the institution, the firms with their receipts and the page's scope, and nothing else", () => {
    const one = `45.${"a".repeat(64)}`, two = `67.${"b".repeat(64)}`;
    const parse = (extra: string) => parseConnectionUnionInput(new URLSearchParams(`entityId=123${extra}`));
    expect(parse(`&members=${one},${two}&dataset=contracts&yearFrom=2024`)).toEqual({ entityId: "123", dataset: "contracts", yearFrom: 2024,
      members: [{ id: "45", identity: "a".repeat(64) }, { id: "67", identity: "b".repeat(64) }] });
    expect(parse(`&members=${one},${two}`).dataset).toBe("all");
    for (const extra of ["", `&members=${one}`, `&members=${one},${one}`, `&members=${one},123.${"c".repeat(64)}`, `&members=${one},67`, `&members=${one},67.xyz`,
      `&members=${one},${two}&sume=ajustat`, `&members=${one},${two}&role=supplier`, `&members=${one},${two}&search=x`, `&members=${one},${two}&dataset=ted`,
      `&members=${[one, two, 3, 4, 5, 6, 7].map((m, i) => i < 2 ? m : `${m}.${"d".repeat(64)}`).join(",")}`]) expect(() => parse(extra)).toThrow();
  });
});
