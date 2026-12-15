import { describe, expect, it } from "vitest";
import { keyBeforeRebase, looksLikePerson, rebasedKey, REBASED } from "./build.js";

// „Știați că” (owner, 26 November 2026): a fact never names an entity whose name is a person's.
describe("names a fact must not carry", () => {
  it("sees a person behind a PFA, a cabinet or an individual enterprise", () => {
    for (const name of ["POPESCU ION PFA", "P.F.A. Ionescu Maria", "CABINET INDIVIDUAL DE PSIHOLOGIE X", "Ionescu Dan Întreprindere Individuală", "IONESCU D. I.I.",
      "Birou Individual de Arhitectură Y", "Persoana fizica autorizata Z", null, ""]) expect(looksLikePerson(name), String(name)).toBe(true);
  });
  it("leaves institutions and companies alone", () => {
    for (const name of ["SPITALUL JUDETEAN DE URGENTA BACAU", "COMUNA GREACA (PRIMARIA COMUNEI GREACA)", "S.C. RAJA S.A. CONSTANTA", "Euro-Asfalt", "MEDICA EXPERT SRL",
      "INSTITUTUL CLINIC FUNDENI", "Compania Nationala de Investitii"]) expect(looksLikePerson(name), name).toBe(false);
  });
});

// A fact the change of basis moved (15 December 2026) is proposed under a new key, beside the one decided on the old.
describe("the key of a fact whose numbers changed basis", () => {
  it("changes only when the numbers moved", () => {
    expect(rebasedKey("many_buyers:2025:2124463", true)).toBe(`many_buyers:2025:2124463${REBASED}`);
    expect(rebasedKey("many_buyers:2025:2124387", false)).toBe("many_buyers:2025:2124387");
  });
  it("leads back to the key it had, and only for such a key", () => {
    expect(keyBeforeRebase(`many_buyers:2025:2124463${REBASED}`)).toBe("many_buyers:2025:2124463");
    expect(keyBeforeRebase(`archive_records${REBASED}`)).toBe("archive_records");
    expect(keyBeforeRebase("top_firms_share:2025")).toBeNull();
  });
});
