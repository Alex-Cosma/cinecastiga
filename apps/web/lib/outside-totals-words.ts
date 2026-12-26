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

/*
 * One list for everything outside the totals (owner, 21 December 2026): the frameworks and the publications under
 * review above, the contracts whose value is held as a probable mistake, and the direct acquisitions no total counts
 * (marts.da_outside_totals; @seap/db da-outside.ts). Each row says why in a column of its own, „Motiv”, which is also
 * the column's filter. A reason is a fact about the record, never a signal.
 */
export const OUTSIDE_REASONS = [
  "framework", "contract_framework", "calloff_framework", "framework_calloff", "stale",
  "value_held",
  "corrected", "republished", "aberrant", "contract_repeat", "over_bound", "no_value",
  "catalog_twin", "catalog_list", "contract_twin",
] as const;
export type OutsideReason = (typeof OUTSIDE_REASONS)[number];

export interface ReasonWords {
  /** The tag on a row and the option in the column's filter. */
  label: string;
  /** What the tag says on hover or a tap. */
  tip: string;
  /** A value or a type in doubt wears the site's amber; a fact (a ceiling, a repeat, no value) is quiet. */
  doubt: boolean;
}

const ONCE = "O numărăm o singură dată.";

export const OUTSIDE_REASON_WORDS: Record<OutsideReason, ReasonWords> = {
  framework: { label: OUTSIDE_WORDS.framework.label, tip: OUTSIDE_WORDS.framework.tip, doubt: false },
  contract_framework: { label: OUTSIDE_WORDS.contract_framework.label, tip: OUTSIDE_WORDS.contract_framework.tip, doubt: true },
  calloff_framework: { label: OUTSIDE_WORDS.calloff_framework.label, tip: OUTSIDE_WORDS.calloff_framework.tip, doubt: true },
  framework_calloff: { label: OUTSIDE_WORDS.framework_calloff.label, tip: OUTSIDE_WORDS.framework_calloff.tip, doubt: true },
  stale: { label: OUTSIDE_WORDS.stale.label, tip: OUTSIDE_WORDS.stale.tip, doubt: true },
  value_held: {
    label: "Eroare probabilă",
    tip: "Valoarea din SEAP conține cel mai probabil o greșeală de redactare. Contractul nu intră în totaluri și statistici.",
    doubt: true,
  },
  corrected: {
    label: "Valoare corectată de instituție",
    tip: "Instituția a publicat o corecție pentru această achiziție. Valoarea de aici nu intră în totaluri.",
    doubt: true,
  },
  republished: {
    label: "Publicată și cu altă valoare",
    tip: "Aceeași instituție și aceeași firmă au publicat achiziția și cu altă valoare. Valoarea de aici nu intră în totaluri.",
    doubt: true,
  },
  aberrant: {
    label: "Sumă aberantă",
    tip: "Suma nu poate fi reală pentru ce s-a cumpărat și pentru mărimea instituției. Nu intră în totaluri.",
    doubt: true,
  },
  // Decided record by record (owner, 24 December 2026): here „repetă” is the administrator's reading of the two.
  contract_repeat: {
    label: "Repetă un contract din procedură",
    tip: "Anunțul are aceeași instituție, firmă și valoare ca un contract din procedură și e aceeași cumpărare. Numărăm contractul.",
    doubt: false,
  },
  over_bound: {
    label: "Peste 2 milioane lei",
    tip: "Achizițiile directe de peste 2 milioane lei nu intră deocamdată în totaluri: o parte au valoarea greșită în SEAP.",
    doubt: true,
  },
  no_value: { label: "Fără valoare", tip: "SEAP nu îi dă o valoare peste zero, deci nu are ce aduna la totaluri.", doubt: false },
  catalog_twin: { label: "Repetă o achiziție din catalog", tip: `Anunțul repetă o achiziție publicată și în catalogul SEAP. ${ONCE}`, doubt: false },
  catalog_list: { label: "Apare și în catalog", tip: `SEAP arată anunțul și printre achizițiile din catalog. ${ONCE}`, doubt: false },
  // The facts, not „repetă” (owner, 21 December 2026): a few of these pairs may be two different purchases.
  contract_twin: {
    label: "La fel ca un contract",
    tip: "Aceeași instituție, firmă și valoare ca un contract din procedură, la câteva zile distanță. Numărăm contractul.",
    doubt: false,
  },
};

/** A row's reason as the list names it: a publication kind we do not know yet reads as „de verificat”. */
export const outsideReason = (reason: string | null | undefined): OutsideReason =>
  (OUTSIDE_REASONS as readonly string[]).includes(reason ?? "") ? (reason as OutsideReason) : "stale";

export const outsideReasonWords = (reason: string | null | undefined): ReasonWords => OUTSIDE_REASON_WORDS[outsideReason(reason)];

/** The filter's options: every reason's label. */
export const OUTSIDE_REASON_LABELS: Readonly<Record<string, string>> =
  Object.fromEntries(OUTSIDE_REASONS.map((r) => [r, OUTSIDE_REASON_WORDS[r].label]));
