import { FLAG_META, flagLabel } from "../flags";

/*
 * The signal types the API gives. One is left out: „reprezentant legal comun” names a natural person in its every
 * finding, and the API gives no natural persons (owner, 9 December 2026).
 */
export const API_EXCLUDED_SIGNALS: ReadonlySet<string> = new Set(["net_shared_admin"]);
export const API_SIGNAL_CODES: ReadonlySet<string> = new Set(Object.keys(FLAG_META).filter((code) => !API_EXCLUDED_SIGNALS.has(code)));

/** Whom a signal is about: the institution that buys, or the firm that sells. */
export type SignalSubject = "institution" | "firm";
export const signalSubject = (subjectType: string): SignalSubject => subjectType === "supplier" ? "firm" : "institution";

/**
 * The types whose measure reads a firm's part of contracts (owner, 15 December 2026). A contract with several winners
 * is in it as equal parts, an estimate, because SEAP does not publish each winner's part: the firm's sum
 * (`value_ron` of `award_dependence` and `fin_tiny_staff`) and the proportions a summary states. Every other type
 * reads direct acquisitions or whole procedures. The API says which is which; it changes no number.
 */
export const API_SHARE_SIGNALS: ReadonlySet<string> = new Set(["award_concentration", "award_dependence", "fin_tiny_staff", "fin_public_reliance", "fin_young_reliance"]);

/** `uses_estimated_shares` was added on 15 December 2026; the other fields are as they were. */
export interface ApiSignalType { code: string; name: string; description: string; subject: SignalSubject; uses_estimated_shares: boolean }
export const SIGNAL_TYPES: readonly ApiSignalType[] = [...API_SIGNAL_CODES].map((code) => ({
  code, name: flagLabel(code), description: FLAG_META[code]!.short, subject: signalSubject(FLAG_META[code]!.subject),
  uses_estimated_shares: API_SHARE_SIGNALS.has(code),
}));
