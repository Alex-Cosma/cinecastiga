import { describe, expect, it } from "vitest";
import { keepTail } from "./keep-tail";
import { FLAG_META } from "./flags";

describe("keepTail", () => {
  it("keeps the last two words with the mark, so the last word is never alone on its line", () => {
    expect(keepTail("fiecare sub plafon, împreună peste.")).toEqual(["fiecare sub plafon, ", "împreună peste."]);
  });
  it("keeps only the last word when two would be too long for a phone's line", () => {
    expect(keepTail("valoarea achizițiilor înregistrate neconcurențiale.", 26)).toEqual(["valoarea achizițiilor înregistrate ", "neconcurențiale."]);
  });
  it("takes a short text whole and a single word as it is", () => {
    expect(keepTail("fără scor")).toEqual(["", "fără scor"]);
    expect(keepTail("zile")).toEqual(["", "zile"]);
  });
  it("loses no character", () => {
    for (const meta of Object.values(FLAG_META)) expect(keepTail(meta.short).join("")).toBe(meta.short);
  });
  it("gives every pattern's description two words at its end", () => {
    for (const meta of Object.values(FLAG_META)) expect(keepTail(meta.short)[1].split(" ")).toHaveLength(2);
  });
});
