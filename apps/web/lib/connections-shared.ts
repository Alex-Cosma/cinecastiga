import type { AskSpec, Dataset } from "./ask/spec";
import { sumDecimalStrings } from "./ask/evidence";
import { roCount } from "./ro-count";

export type ConnectionRole = "authority" | "supplier";
export interface ConnectionEntity {
  id: string;
  name: string;
  cui: string | null;
  county: string | null;
  countryCode: string | null;
  role: ConnectionRole;
  /** An identity receipt: a reused internal database ID must never silently change the party. */
  identity: string;
}
/**
 * The sums of one pair, or of one entity's pairs (owner, 15 December 2026). A contract with several winners is one row
 * per winner with its equal share, since SEAP publishes no part per winner:
 *   - `totalExact` adds the shares: how an institution's money divides between its firms, parts of a whole;
 *   - a firm's own number is what it won alone (`totalExact - jointPartExact`) plus the whole value of the contracts
 *     it won with other winners (`jointFullExact`): connectionOwn. Not additive across firms.
 */
export interface ConnectionTotals {
  totalExact: string;
  /** The part of `totalExact` that is equal shares of contracts with several winners: an estimate. */
  jointPartExact: string;
  /** The whole value of those contracts, once per winner's row. */
  jointFullExact: string;
  daRows: number;
  /** One contract allocation per supplier, not necessarily a distinct contract. */
  contractRows: number;
  distinctContracts: number;
  firstDate: string | null;
  lastDate: string | null;
  undatedRows: number;
}
export interface ConnectionItem extends ConnectionTotals {
  entity: ConnectionEntity;
  spec: AskSpec;
}
export interface ConnectionFilters {
  dataset: Dataset;
  yearFrom?: number;
  yearTo?: number;
  search: string;
  page: number;
  excludeEntityId?: string;
  /** Exact counterpart lookup, including a pair outside the first result page. */
  partnerId?: string;
}
export interface ConnectionInput extends ConnectionFilters {
  entityId: string;
  role: ConnectionRole;
  identity?: string;
  checkpointId?: string;
  /** Sums at the base year's prices (lib/price-index.ts): every total, and the order of the partners, by the adjusted value. */
  sume?: "ajustat";
}
export interface ConnectionsResult {
  entity: ConnectionEntity;
  filters: ConnectionFilters;
  summary: ConnectionTotals & { partnerCount: number };
  /** The summary's sums in both readings, whichever was asked: as SEAP states them and at the base year's prices. */
  totals?: { seapExact: string; realExact: string; seapJointPart: string; seapJointFull: string; realJointPart: string; realJointFull: string };
  /** Eligible source rows without a resolved counterpart, or with the same identity at both ends. */
  excluded: { rowCount: number; totalExact: string; selfRows: number };
  items: ConnectionItem[];
  pagination: { page: number; pageSize: number; totalPages: number; totalPartners: number; hasNext: boolean };
  checkpoint: { id: string; version: string; validatedAt: string | null; sourceCoverage: Record<string, unknown> };
}
export type ConnectionPartner = ConnectionItem;

/** A firm's own numbers from the sums of its rows: alone, with other winners (whole contracts), and both together. */
export function connectionOwn(sums: { totalExact: string; jointPartExact?: string; jointFullExact?: string }): { alone: number; joint: number; total: number } {
  const joint = Math.max(0, Number(sums.jointFullExact ?? 0)), alone = Math.max(0, Number(sums.totalExact) - Number(sums.jointPartExact ?? 0));
  return { alone, joint, total: alone + joint };
}
export type ConnectionsResponse = ConnectionsResult;

/**
 * Several firms at one institution, read together (owner, 15 December 2026): the records won there by at least one of
 * them, each contract once at its whole value. A firm's own number holds the whole value of a contract it won with
 * other winners, so two firms' numbers add a contract they both won twice; this sum does not.
 */
export interface ConnectionUnionInput {
  /** The institution. */
  entityId: string;
  identity?: string;
  /** The firms, each with its identity receipt. */
  members: { id: string; identity: string }[];
  dataset: Dataset;
  yearFrom?: number;
  yearTo?: number;
  checkpointId?: string;
}
/** The most firms one reading takes; the page picks two. */
export const CONNECTION_UNION_MAX = 6;
/**
 * What the database hands over for the firms' records at the institution. Records that cannot repeat between firms
 * arrive added up (`contractId` null: direct acquisitions, and contracts with one winner). A contract with several
 * winners arrives once per winner among the firms, at the contract's whole value in both readings.
 */
export interface ConnectionUnionRow {
  src: "da" | "contracts";
  contractId: string | null;
  /** How many records the row stands for: 1 on a winner's row. */
  rows: number;
  seapExact: string;
  realExact: string;
}
export interface ConnectionUnion {
  /** The sum as SEAP states the values, and at the base year's prices (lib/price-index.ts). */
  seapExact: string;
  realExact: string;
  daRows: number;
  /** Contracts won by at least one of the firms, each counted once. */
  contracts: number;
  /** Of those, the contracts more than one of the firms won. */
  sharedContracts: number;
}
export interface ConnectionUnionResult extends ConnectionUnion { checkpoint: { id: string } }

/** The firms' records added up with each contract once, however many of the firms won it. */
export function connectionUnion(rows: readonly ConnectionUnionRow[]): ConnectionUnion {
  const winners = new Map<string, number>(), counted: ConnectionUnionRow[] = [];
  let daRows = 0, contracts = 0;
  for (const row of rows) {
    if (row.contractId !== null) {
      const before = winners.get(row.contractId) ?? 0;
      winners.set(row.contractId, before + 1);
      if (before > 0) continue; // the same contract in another winner's row: already in the sum, whole
    }
    counted.push(row);
    if (row.src === "da") daRows += row.rows; else contracts += row.rows;
  }
  return { seapExact: sumDecimalStrings(counted.map((row) => row.seapExact)), realExact: sumDecimalStrings(counted.map((row) => row.realExact)),
    daRows, contracts, sharedContracts: [...winners.values()].filter((n) => n > 1).length };
}

/** The tip's sentence on the contracts both firms won; nothing where there is none (their numbers then add up). */
export function sharedOnceText(sharedContracts: number): string | null {
  if (sharedContracts < 1) return null;
  return sharedContracts === 1 ? "Un contract câștigat de amândouă e numărat o singură dată."
    : `${roCount(sharedContracts, "un contract câștigat", "contracte câștigate")} de amândouă sunt numărate o singură dată.`;
}

/** The source drawer and investigation capture use the exact same transaction scope as a connection. */
export function connectionPairSpec(authority: Pick<ConnectionEntity, "id" | "name">,
  supplier: Pick<ConnectionEntity, "id" | "name">, filters: Pick<ConnectionFilters, "dataset" | "yearFrom" | "yearTo">): AskSpec {
  return { block: "stat", measure: "value", dataset: filters.dataset, filters: {
    authorityId: Number(authority.id), authorityName: authority.name,
    supplierId: Number(supplier.id), supplierName: supplier.name,
    ...(filters.yearFrom !== undefined ? { yearFrom: filters.yearFrom } : {}),
    ...(filters.yearTo !== undefined ? { yearTo: filters.yearTo } : {}),
  } };
}
