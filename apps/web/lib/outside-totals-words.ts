/*
 * „În afara totalurilor” (owner, 6 December 2026): what a framework agreement and a publication under review say about
 * themselves, in a list, on a tag and on the contract's page. A visitor's message and the owner's own reading („e
 * direct sau nu?”) showed that „tip de contract neclar” did not say what was unclear: each text names the two things
 * SEAP says and why the amount is not added. Kinds: packages/db/src/contracts-outside.ts (OUTSIDE_TOTALS_KINDS).
 */

export type OutsideKind = "framework" | "stale" | "contract_framework" | "calloff_framework" | "framework_calloff" | "unknown";

export interface OutsideWords {
  /** The tag on a row. */
  label: string;
  /** What the tag says on hover or a tap. */
  tip: string;
  /** One sentence beside the value, on the contract's page. */
  page: string;
}

const NOT_GUESSED = "Nu ghicim, deci nu îl adunăm.";

export const OUTSIDE_WORDS: Record<OutsideKind, OutsideWords> = {
  framework: {
    label: "Acord-cadru · plafon",
    tip: "Cât poate cumpăra instituția în baza acordului. Cumpărările apar separat, ca comenzi subsecvente.",
    page: "Separat de totaluri: se numără comenzile subsecvente.",
  },
  contract_framework: {
    label: "Contract sau acord-cadru?",
    tip: `SEAP îl trece la „contract”, dar titlul spune „Acord cadru”. Dacă e contract, suma e o cumpărare. Dacă e acord-cadru, e doar un plafon. ${NOT_GUESSED}`,
    page: "SEAP îl trece la „contract”, dar titlul spune „Acord cadru”. Până se lămurește, nu îl adunăm la totaluri.",
  },
  calloff_framework: {
    label: "Comandă sau acord-cadru?",
    tip: `SEAP îl trece la „contract subsecvent”, dar titlul spune „Acord cadru”. Dacă e o comandă subsecventă, suma e o cumpărare. Dacă e acord-cadru, e doar un plafon. ${NOT_GUESSED}`,
    page: "SEAP îl trece la „contract subsecvent”, dar titlul spune „Acord cadru”. Până se lămurește, nu îl adunăm la totaluri.",
  },
  framework_calloff: {
    label: "Acord-cadru sau comandă?",
    tip: `SEAP îl trece la „acord-cadru”, dar titlul spune „Contract subsecvent”. Dacă e acord-cadru, suma e doar un plafon. Dacă e o comandă subsecventă, e o cumpărare. ${NOT_GUESSED}`,
    page: "SEAP îl trece la „acord-cadru”, dar titlul spune „Contract subsecvent”. Până se lămurește, nu îl adunăm la totaluri.",
  },
  stale: {
    label: "Tip de verificat în SEAP",
    tip: `Tipul publicației nu a putut fi citit sigur din SEAP. ${NOT_GUESSED}`,
    page: "Tipul publicației nu a putut fi citit sigur din SEAP. Până se lămurește, nu o adunăm la totaluri.",
  },
  unknown: {
    label: "Tip de verificat în SEAP",
    tip: `SEAP îi dă un tip pe care nu îl cunoaștem încă. ${NOT_GUESSED}`,
    page: "SEAP îi dă un tip pe care nu îl cunoaștem încă. Până se lămurește, nu o adunăm la totaluri.",
  },
};

/** The words of a kind; one we do not know yet reads as „de verificat”. */
export const outsideWords = (kind: string | null | undefined): OutsideWords =>
  OUTSIDE_WORDS[(kind ?? "") as OutsideKind] ?? OUTSIDE_WORDS.unknown;

/** A framework is not in doubt; every other kind is a publication SEAP names in two ways. */
export const outsideInDoubt = (kind: string | null | undefined) => kind !== "framework";

/** What the generic places say, where a row's own reason is not at hand (a filter, a count, a notice's summary). */
export const REVIEW_KIND_SHORT = "tip contrazis de titlu";
