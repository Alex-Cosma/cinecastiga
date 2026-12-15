import type { AskSpec } from "./ask/spec";
import type { EvidenceScope } from "./ask/evidence";
import type { ConnectionEvidenceSelection } from "./connection-evidence-shared";
import type { PeerEvidenceSelection } from "./peers-evidence-shared";

export const EVIDENCE_KINDS = ["entity", "contract", "notice", "person", "query", "flag", "note", "da", "signal", "radiografie", "monitoring"] as const;
export type EvidenceKind = typeof EVIDENCE_KINDS[number];
export type CaptureStatus = "queued" | "running" | "complete" | "failed";
export interface CaptureOptions { scope?: EvidenceScope; search?: string; state?: string; stream?: "da" | "contracts" }
export interface RadiografiePatternBinding {
  version: "radiografie-pattern-1"; authorityId:string; kind:string; cpvClass:string; memberIds:string[]; notices:string[]; fingerprint:string;
}
export interface CaptureRequest { kind: EvidenceKind; refId: string | null; spec: AskSpec | Record<string, unknown> | null; options: CaptureOptions; sourceBinding?: RadiografiePatternBinding; connection?: ConnectionEvidenceSelection; peer?: PeerEvidenceSelection; peerBinding?: {fingerprint:string} }
export interface CaptureSummary {
  id: string; version: number; status: CaptureStatus; createdAt: string;
  startedAt: string | null; completedAt: string | null; rowCount: number | null;
  totalExact: string | null; error: string | null; methodology: Record<string, unknown> | null;
  scope: CaptureRequest; summary: Record<string, unknown> | null;
}
/**
 * One kept record. `valueExact` is the record's value as it was kept, and what that is depends on when and where
 * (owner, 15 December 2026). From then on a contract with several winners is kept once, at its whole value, with all
 * its `winners`: in a watch's check (by identity; the first names the row as `supplier`, `winnerIds` in the same
 * order) and in a capture of records (by id and name; `valueBasis: "contract"` on the row). Rows kept before, and the
 * rows of a signal's evidence or of a comparison, are one per winner, at the winner's estimated equal share, the
 * contract's value beside it in `contractValueFull`.
 * `rebased`: a watch's row stored per winner, read as one record on the first check after the change.
 */
export interface FrozenRecord {
  daCode: string | null; date: string | null; authorityId: string | null; authority: string | null;
  supplierId: string | null; supplier: string | null; county: string | null;
  winners?: { name: string | null; identity?: string; id?: string | null }[]; winnerIds?: string[]; rebased?: boolean;
  valueBasis?: "contract";
  cpvCode: string | null; cpvName: string | null; valueExact: string | null;
  src: "da" | "contracts"; refId: string | null; caNoticeId: string | null; tedPubnum: string | null;
  state: string | null; nWinners: number | null; contractValueFull: string | null;
  contractInternalId?: string | null;
  valueSuspect: boolean; sourceUrl: string | null; tedUrl: string | null;
}

/**
 * Why a capture did not keep the sources, in the dossier's words (audit Z8-02): the data gate's messages speak of
 * "Monitorizarea" (Urmăriri's own product, packages/db), which a dossier does not use. Pure, for the card, the
 * dossier's summary line and the export.
 */
export function captureFailureWords(error: string | null | undefined): { reason: string; text: string } {
  const e = error ?? "";
  if (/nu a fost validat|Monitorizarea așteaptă|actualizare verificată a datelor|în curs de actualizare|Versiunea datelor s-a schimbat/i.test(e))
    return { reason: "datele de azi nu sunt încă validate", text: "Datele de azi nu sunt încă validate. Păstrarea surselor așteaptă o actualizare validată; o poți relua după ea." };
  return { reason: "captura nu s-a încheiat", text: e ? `Captura nu s-a încheiat: ${e}` : "Captura nu s-a încheiat. Nu este prezentată ca dovadă completă." };
}

/** How a capture was made, in words (audit Z8-36, Z8-43): "Probe înghețate, v1 · scor de risc rf-2026.24". */
export function captureMethodWords(methodology: Record<string, unknown> | null | undefined): string | null {
  const m = methodology ?? {};
  const version = typeof m.version === "string" ? m.version : null, frozen = version ? /^frozen-evidence-(\d+)$/.exec(version) : null;
  return [frozen ? `Probe înghețate, v${frozen[1]}` : version, m.riskVersion ? `scor de risc ${String(m.riskVersion)}` : null].filter(Boolean).join(" · ") || null;
}

/*
 * What a kept row of a contract is (owner, 15 December 2026), said in each capture's own methodology as `rowBasis`:
 *   "contract"  the contract, at its whole value, with all its winners named: the records of a question, of an
 *               entity, of a person's firms, of a contract or of a notice;
 *   "share"     one winner's estimated equal share of the contract: the evidence of a signal, which is computed on
 *               the shares, and a comparison's members, whose sums must add up.
 * A capture kept before this (frozen-evidence-1, no `rowBasis`) holds shares; it stays exactly as it was kept.
 */
export type CaptureRowBasis = "contract" | "share";
export const captureRowBasis = (methodology: Record<string, unknown> | null | undefined): CaptureRowBasis =>
  methodology?.rowBasis === "contract" ? "contract" : "share";

/** The winners of a kept contract beside the one that names its row, by name (a row that keeps the list of winners). */
export function otherWinnerNames(record: Pick<FrozenRecord, "winners" | "winnerIds" | "supplierId" | "supplier">): string[] {
  const winners = record.winners ?? [];
  // A watch's row lists them by identity, the first naming the row; a capture's by id, the row named by its own firm.
  const others = record.winnerIds ? winners.slice(1) : winners.filter((w) => w.id == null ? w.name !== record.supplier : String(w.id) !== String(record.supplierId ?? ""));
  return others.flatMap((w) => w.name ? [w.name] : []);
}
