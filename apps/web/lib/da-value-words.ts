/*
 * Why a direct acquisition is out of the totals by an administrator's decision (owner, 21 December 2026; migration
 * 0132). The three labels are the owner's: they name the kind of evidence, and the administrator's written note says
 * the rest. The fourth (24 December 2026, migration 0136) is not about the value: the notice repeats a contract from a
 * procedure, further from it than the automatic rule links, and the contract is the one counted.
 */
export const DA_VALUE_REASONS = ["corrected", "republished", "aberrant", "contract_repeat"] as const;
export type DaValueReason = (typeof DA_VALUE_REASONS)[number];
export const DA_VALUE_REASON_LABEL: Record<DaValueReason, string> = {
  corrected: "Valoare corectată de instituție",
  republished: "Publicată și cu altă valoare",
  aberrant: "Sumă aberantă",
  contract_repeat: "Repetă un contract din procedură",
};
export const isDaValueReason = (value: unknown): value is DaValueReason =>
  typeof value === "string" && (DA_VALUE_REASONS as readonly string[]).includes(value);
