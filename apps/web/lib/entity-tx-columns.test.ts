import { describe, expect, it } from "vitest";
import { NO_PACKAGE, PACKAGE, txColumns } from "./entity-tx-columns";
import { readValue } from "./table-filters/codec";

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
