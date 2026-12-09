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

export interface ApiSignalType { code: string; name: string; description: string; subject: SignalSubject }
export const SIGNAL_TYPES: readonly ApiSignalType[] = [...API_SIGNAL_CODES].map((code) => ({
  code, name: flagLabel(code), description: FLAG_META[code]!.short, subject: signalSubject(FLAG_META[code]!.subject),
}));
