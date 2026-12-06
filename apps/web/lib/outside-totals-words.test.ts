import { describe, expect, it } from "vitest";
import { OUTSIDE_WORDS, outsideInDoubt, outsideWords } from "./outside-totals-words";

describe("the words of a publication outside the totals", () => {
  it("names the two things SEAP says, for each contradiction", () => {
    expect(outsideWords("contract_framework").label).toBe("Contract sau acord-cadru?");
    expect(outsideWords("contract_framework").tip).toContain("SEAP îl trece la „contract”, dar titlul spune „Acord cadru”");
    expect(outsideWords("calloff_framework").tip).toContain("„contract subsecvent”");
    expect(outsideWords("framework_calloff").tip).toContain("titlul spune „Contract subsecvent”");
  });
  it("says a framework is a ceiling, and does not put it in doubt", () => {
    expect(outsideWords("framework").label).toBe("Acord-cadru · plafon");
    expect(outsideInDoubt("framework")).toBe(false);
    expect(outsideInDoubt("contract_framework")).toBe(true);
  });
  it("reads a kind it does not know as one to verify, never as a framework", () => {
    expect(outsideWords("altceva")).toBe(OUTSIDE_WORDS.unknown);
    expect(outsideWords(null)).toBe(OUTSIDE_WORDS.unknown);
  });
  it("never says „neclar”: the word did not say what was unclear", () => {
    for (const w of Object.values(OUTSIDE_WORDS)) expect(`${w.label} ${w.tip} ${w.page}`).not.toMatch(/neclar/i);
  });
});
