import { describe, expect, it } from "vitest";
import { ApiError, choiceParam, countiesParam, cuiValue, cursorParam, limitParam, listParam, onlyParams, sirutaParam } from "./params";

const p = (query: string) => new URLSearchParams(query);

describe("the API's parameters", () => {
  it("reads a list repeated or separated by commas, once each", () => {
    expect(listParam(p("type=a,b&type=b&type= c "), "type")).toEqual(["a", "b", "c"]);
    expect(listParam(p(""), "type")).toEqual([]);
  });

  it("names counties as the site does, with or without diacritics, in one order", () => {
    expect(countiesParam(p("county=valcea,Dolj&county=OLT"))).toEqual(["Dolj", "Olt", "Vâlcea"]);
    expect(countiesParam(p("county=Bistrita-Nasaud,satu mare,bucuresti"))).toEqual(["Bistrița-Năsăud", "București", "Satu Mare"]);
    expect(() => countiesParam(p("county=Oltenia"))).toThrow(ApiError);
  });

  it("refuses a parameter it does not know instead of ignoring a filter", () => {
    expect(() => onlyParams(p("county=Dolj&judet=Gorj"), ["county"])).toThrow(/judet/);
    expect(() => onlyParams(p("county=Dolj"), ["county"])).not.toThrow();
  });

  it("checks the page's size and where it starts", () => {
    expect(limitParam(p(""))).toBe(100);
    expect(limitParam(p("limit=500"))).toBe(500);
    for (const wrong of ["limit=0", "limit=501", "limit=abc", "limit=-1"]) expect(() => limitParam(p(wrong))).toThrow(ApiError);
    expect(cursorParam(p(""))).toBeNull();
    expect(cursorParam(p("cursor=63515997"))).toBe("63515997");
    expect(() => cursorParam(p("cursor=1;drop"))).toThrow(ApiError);
  });

  it("reads a SIRUTA code, a CUI and a choice", () => {
    expect(sirutaParam(p("locality=69900"))).toBe(69900);
    expect(sirutaParam(p(""))).toBeNull();
    for (const wrong of ["locality=Craiova", "locality=1&locality=2", "locality=12"]) expect(() => sirutaParam(p(wrong))).toThrow(ApiError);
    expect(cuiValue("RO4305857")).toBe("4305857");
    expect(cuiValue(" 04305857 ")).toBe("4305857");
    expect(() => cuiValue("43x")).toThrow(ApiError);
    expect(choiceParam(p("subject=firm"), "subject", ["institution", "firm"] as const)).toBe("firm");
    expect(() => choiceParam(p("subject=person"), "subject", ["institution", "firm"] as const)).toThrow(ApiError);
  });
});
