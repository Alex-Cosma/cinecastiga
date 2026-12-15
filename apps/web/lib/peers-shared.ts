import type { AskSpec, AuthorityKind, Dataset } from "./ask/spec";
import type { ConnectionEntity, ConnectionRole, ConnectionsResult } from "./connections-shared";

export type PeerYear = number | "all";
export const peerPeriodLabel = (year: PeerYear | null) => year === "all" ? "Toți anii" : year === null ? "Perioadă nealeasă" : String(year);

export const peerDomainLabel = (cpv: string | null) => cpv === "all" ? "Toate domeniile" : cpv === null ? "Domeniu neales" : `CPV ${cpv}`;

export interface PeerInput {
  entityId: string; role: ConnectionRole; dataset: Dataset; year?: PeerYear; cpv?: string; county?: string; page: number;
  identity?: string; checkpointId?: string;
  method?: PeerMethod; populationVersion?: string; members?: PeerSelectionMember[];
  /** Sums at the base year's prices (lib/price-index.ts): totals, means, medians and ranks read the adjusted value. Not part of a saved comparison. */
  sume?: "ajustat";
}
export type PeerMethod = "population" | "activity" | "manual";
export interface PeerSelectionMember { id: string; identity: string }
export interface PeerPopulation {
  value: number; siruta?: number; unitName: string; county: string; level: "local" | "county" | "sector";
  referenceDate: string; sourceUrl: string; sourceSha256?: string; sourceRow: number; catalogVersion: string; differencePercent: number | null; mappingMethod?: "siruta_name_county" | "exact_name_county" | "owner_approved";
  /** The UAT's name as the map writes it („Zărnești”), by its SIRUTA (UX audit Z4-34); added by /api/peers. */
  placeName?: string;
}
export interface PeerFilters { dataset: Dataset; year: PeerYear | null; cpv: string | null; county?: string; page: number;
  method?: PeerMethod; populationVersion?: string; members?: PeerSelectionMember[] }
/**
 * What a comparison measures (owner, 15 December 2026), by the role compared:
 *   - a firm's total is its own number: what it won alone plus the whole value of the contracts it won with other
 *     winners (SEAP publishes no part per winner), so firms are ranked by it; `jointExact` is the second part;
 *   - an institution's total is what it contracted (the winners' shares of a contract add up to its value);
 *   - „pe înregistrare” is a statistic of records: the total over the records, a contract counted once on an
 *     institution's side (`count`), each at its whole value;
 *   - the activity group's band is on that same count.
 * `recordCount`, `totalExact` and `meanRounded` stay the sums of the rows as the sources list them (one row per
 * winner, each with its equal share): a saved comparison is checked against its rows by them.
 */
export interface PeerShown { totalExact: string; jointExact: string; meanRounded: string; count: number }
/** A member's numbers as the page shows them; those of a comparison saved before 15 December 2026 are its rows' sums. */
export const peerShown = (m: Pick<PeerMember, "shown" | "totalExact" | "meanRounded" | "recordCount">): PeerShown =>
  m.shown ?? { totalExact: m.totalExact, jointExact: "0", meanRounded: m.meanRounded, count: m.recordCount };
export interface PeerMember {
  entity: ConnectionEntity; recordCount: number; totalExact: string; meanRounded: string;
  shown?: PeerShown;
  daRows: number; contractRows: number; distinctContracts: number; firstDate: string | null; lastDate: string | null;
  spec: AskSpec;
  population?: PeerPopulation; selectionReason?: "population" | "manual";
}
/**
 * One member of the group as a dot (owner, 6 November 2026, "Șirul"): its name, total, mean per record and record
 * count; the floats draw, the exact strings show on hover (sum of closing values; mean rounded to two decimals).
 */
export interface PeerPoint { id: string; name: string; total: number; mean: number; records: number; totalExact: string; meanExact: string;
  /** Of a firm's `total`: the whole value of the contracts it won with other winners. */
  joint?: number }
/** At most this many dots; a larger group sends an even sample by rank plus its top, and says so. */
export const PEER_POINTS_LIMIT = 3000;
export interface PeersResult {
  entity: ConnectionEntity; focal: PeerMember | null; filters: PeerFilters;
  suggested: { year: boolean; cpv: boolean };
  options: { years: number[]; divisions: { code: string; label: string; rowCount: number; totalExact: string }[]; counties: string[] };
  cohort: {
    count: number; minimumRecords: number; maximumRecords: number; authorityKind: AuthorityKind | null;
    medianTotalExact: string | null; medianMeanRounded: string | null; enoughPeers: boolean;
    status: "ready" | "small_sample" | "unknown_authority_type" | "no_focal_records" | "unknown_population" | "no_selection";
    excludedUnknownType: number; excludedUnknownCounty: number;
    observedMemberCount?: number; missingPopulationCount?: number;
  };
  coverage: { focalUndatedRows: number; focalYearMissingCpvRows: number; unresolvedEntityRows: number };
  members: PeerMember[];
  /** Every member with records, for the swarm (floats, for drawing; exact values stay on the members). */
  points?: PeerPoint[];
  /** The group is larger than PEER_POINTS_LIMIT: the dots are a sample by rank. */
  pointsSampled?: boolean;
  /** The entity's place among all members with records, by total and by mean (1 = the largest). */
  rank?: { total: number; mean: number };
  pagination: { page: number; pageSize: number; totalPages: number; hasNext: boolean };
  checkpoint: ConnectionsResult["checkpoint"];
  methodology: { version: "peers-1" | "peers-2"; method?: PeerMethod; defaultMethod?: "population" | "activity"; populationVersion?: string; descriptions: string[] };
}
export interface PeerCandidate { entity: ConnectionEntity; population?: PeerPopulation }
export interface PeerCandidatesResult { items: PeerCandidate[]; checkpoint: ConnectionsResult["checkpoint"]; populationVersion: string; hasMore: boolean }

export function peerSourceSpec(entity: Pick<ConnectionEntity, "id" | "name" | "role">, filters: PeerFilters): AskSpec {
  if (filters.year === null || filters.cpv === null) throw new Error("Alege anul și domeniul înainte de a deschide sursele.");
  return { block: "stat", measure: "value", dataset: filters.dataset, filters: {
    [entity.role === "authority" ? "authorityId" : "supplierId"]: Number(entity.id),
    [entity.role === "authority" ? "authorityName" : "supplierName"]: entity.name,
    ...(filters.year === "all" ? {} : { yearFrom: filters.year, yearTo: filters.year }),
  }, ...(filters.cpv === "all" ? {} : { population: { operator: "and" as const, groups: [{ operator: "and" as const, conditions: [{ field: "cpv" as const, op: "in" as const, values: [filters.cpv] }] }] } }) };
}

export type PeersResponse = PeersResult;
export const peerMemberSpec = peerSourceSpec;

/** How a contract with several winners enters a comparison, said in „Detalii tehnice” (the rule of PeerShown). */
export const peerJointNote = (role: ConnectionRole) => role === "supplier"
  ? "La o firmă, un contract cu mai mulți câștigători intră cu valoarea lui întreagă: SEAP nu publică partea fiecăruia."
  : "Un contract cu mai mulți câștigători se numără o singură dată, cu valoarea lui întreagă.";

/** Explicit all-selection semantics; numeric-year/single-division receipts keep their historic prose. */
export function peerScopeDescriptions(descriptions: string[], year: PeerYear | null, cpv: string | null): string[] {
  if (year !== "all" && cpv !== "all") return descriptions;
  return descriptions.map(text => text
    .replace("Același an calendaristic, canal de achiziții și diviziune CPV.", `${year === "all" ? "Toți anii disponibili" : "Același an calendaristic"}, același canal de achiziții și ${cpv === "all" ? "toate domeniile CPV" : "aceeași diviziune CPV"}.`)
    .replace(/Înregistrările fără an sau CPV utilizabil nu intră în (grup|măsurători)\./g,
      `${year === "all" ? "Înregistrările fără dată sunt incluse dacă îndeplinesc celelalte criterii." : "Înregistrările fără an utilizabil sunt excluse."} ${cpv === "all" ? "Opțiunea „Toate domeniile” include și înregistrările fără CPV utilizabil." : "Înregistrările fără CPV utilizabil sunt excluse."}`));
}
