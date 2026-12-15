import { describe, expect, it } from "vitest";
import { NO_PACKAGE, PACKAGE, txColumns, WINNERS, WINNERS_HOST, WON_ALONE, WON_WITH_OTHERS } from "./entity-tx-columns";
import { readFilters, readValue, writeFilters } from "./table-filters/codec";
import { chipsOf } from "./table-filters/describe";

describe("the records table's package filter", () => {
  it("is read from the address for both sides, and keeps only its two values", () => {
    for (const isAuth of [true, false]) {
      const column = txColumns(isAuth).find((c) => c.key === "pachet")!;
      expect(column.param).toBe("pachet");
      expect(readValue(column, "da")).toEqual({ kind: "options", values: [PACKAGE] });
      expect(readValue(column, "nu,altceva")).toEqual({ kind: "options", values: [NO_PACKAGE] });
      expect(readValue(column, "1")).toBeNull();
      expect(column.labels?.[PACKAGE]).toBe("pachete fără detalii");
    }
  });
});

describe("the records table's „singură / cu alți câștigători” filter", () => {
  it("is a firm's table's only: ?castigatori=singura|altii, with the ledger rows' words", () => {
    const column = txColumns(false).find((c) => c.key === WINNERS)!;
    expect(column).toMatchObject({ kind: "options", param: "castigatori", label: "Câștigate", chip: "câștigate" });
    expect(column.labels).toEqual({ [WON_ALONE]: "singură", [WON_WITH_OTHERS]: "cu alți câștigători" });
    expect(readValue(column, "altii")).toEqual({ kind: "options", values: ["altii"] });
    expect(readValue(column, "singura,altii,amandoua")).toEqual({ kind: "options", values: ["altii", "singura"] });
    expect(readValue(column, "da")).toBeNull();
    // Its choices sit in the type's funnel, which both tables have.
    expect(txColumns(false).some((c) => c.key === WINNERS_HOST)).toBe(true);
    // An institution's row is the contract with all its winners: no such filter, and its address is not read.
    expect(txColumns(true).some((c) => c.key === WINNERS || c.param === "castigatori")).toBe(false);
    expect(readFilters(txColumns(true), (key) => ({ castigatori: "altii" } as Record<string, string>)[key])).toEqual({});
  });

  it("is read from and written to the address beside the other filters, and shown as one chip", () => {
    const columns = txColumns(false);
    const state = readFilters(columns, (key) => ({ castigatori: "altii", tip: "contracte" } as Record<string, string>)[key]);
    expect(state).toEqual({ tip: { kind: "options", values: ["contracte"] }, [WINNERS]: { kind: "options", values: ["altii"] } });
    expect(writeFilters(columns, "?rol=furnizor&castigatori=singura", state)).toBe("?rol=furnizor&tip=contracte&castigatori=altii");
    expect(writeFilters(columns, "?rol=furnizor&castigatori=singura", {})).toBe("?rol=furnizor");
    const chips = chipsOf(columns, state);
    expect(chips.map((c) => `${c.lead} ${c.value}`.trim())).toEqual(["contracte", "câștigate cu alți câștigători"]);
    expect(chips[1]!.without).toEqual({ tip: { kind: "options", values: ["contracte"] } });
  });
});
