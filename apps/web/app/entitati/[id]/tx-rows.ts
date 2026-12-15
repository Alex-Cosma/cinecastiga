import type { DaTx } from "@/lib/marts";

/** Stable key of a table row: a record is listed once (an institution's contract with several winners is one row). */
export const txRowKey = (t: Pick<DaTx, "src" | "sicapDaId">) => `${t.src}-${t.sicapDaId}`;

/**
 * The value a row shows and is sorted by: a direct acquisition's own, a contract's whole value. A contract with
 * several winners is never shown at one winner's estimated share (owner, 15 December 2026).
 */
export function recordValue(t: Pick<DaTx, "src" | "closingValue" | "contractValueFull">): number | null {
  return t.src === "contract" && t.contractValueFull != null ? t.contractValueFull : t.closingValue;
}

/** The same value as stored, exact to the ban. */
export function recordValueExact(t: Pick<DaTx, "src" | "closingValueExact" | "contractValueFull" | "contractValueFullExact">): string | null {
  return (t.src === "contract" && t.contractValueFull != null ? t.contractValueFullExact : t.closingValueExact) ?? null;
}

/**
 * Contract rows on the page that look like the same contract published under
 * another award notice: same contract number, date, value and winners, but a
 * different contract record and notice. They are labelled so two identical
 * lines do not read as double counting; nothing is merged or hidden.
 */
export function republishedContractKeys(rows: DaTx[]): Set<string> {
  const groups = new Map<string, { key: string; record: string; notice: string | null }[]>();
  rows.forEach((t) => {
    const value = recordValue(t);
    if (t.src !== "contract" || !t.daCode?.trim() || value == null) return;
    const parties = [t.partnerId ?? t.partnerName ?? "", ...t.coWinners.map((m) => m.id)].sort().join("+");
    const identity = [t.daCode.trim().toLowerCase(), t.finalizationDate ?? "", value, parties].join("|");
    const list = groups.get(identity) ?? [];
    list.push({ key: txRowKey(t), record: t.sicapDaId, notice: t.caNoticeId });
    groups.set(identity, list);
  });
  const keys = new Set<string>();
  for (const list of groups.values()) {
    if (new Set(list.map(item => item.record)).size < 2) continue;
    if (new Set(list.map(item => item.notice ?? "")).size < 2) continue;
    for (const item of list) keys.add(item.key);
  }
  return keys;
}

/** Plain label for a contract row whose amount is not an ordinary contract value. */
export function contractKindLabel(kind: string | null | undefined): { text: string; title: string } | null {
  if (kind === "framework") return {
    text: "plafon acord-cadru",
    title: "Suma publicată este plafonul acordului-cadru: maximul care poate fi comandat, nu valoarea comenzilor efective (contractele subsecvente).",
  };
  if (kind === "amendment") return {
    text: "act adițional",
    title: "Valoarea publicată a unui act adițional; nu este neapărat o comandă nouă sau o creștere a contractului.",
  };
  return null;
}
