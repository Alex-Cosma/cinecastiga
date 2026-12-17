/**
 * Types for the unofficial e-licitatie.ro (SEAP/SICAP) api-pub surface.
 * Shapes live-verified 2026-07-12 — see task RESEARCH.md §1 for provenance.
 */

/** Calendar date string YYYY-MM-DD, interpreted by SEAP as Europe/Bucharest. */
export type IsoDate = string;

/**
 * Standard list envelope. `total` is truthful ONLY when searchTooLong is
 * false/absent — when true, the result set exceeded the server's ~2000-record
 * window and `total` caps at 2000 (treat as data loss, slice narrower).
 */
export interface ListEnvelope<T> {
  total: number;
  items: T[];
  searchTooLong?: boolean;
}

/** SEAP sysNoticeTypeId constants (verified against live API, June 2026 era). */
export const NOTICE_TYPE_IDS = {
  /** Anunțuri de participare: CN, SCN(simplificat), PC, DC, RFQ, RFD */
  participation: [2, 17, 7, 6, 12, 19],
  /** Anunțuri de atribuire: CAN, RFQA, SCNA, PCA, RDC, RFDA */
  award: [3, 13, 18, 16, 8, 20],
} as const;

export interface NoticeListRequest {
  sysNoticeTypeIds: readonly number[];
  startPublicationDate: IsoDate;
  endPublicationDate: IsoDate;
  pageIndex: number;
  pageSize: number;
}

/**
 * Notice list item — fields we page/reconcile on; rest passes through.
 * Live-verified 2026-07-12: participation lists (GetCNoticeList) key items
 * as `cNoticeId`; award lists (GetCANoticeList) as `caNoticeId`. Details use different API families (see notice-detail.ts).
 */
export interface NoticeListItem {
  caNoticeId?: number;
  cNoticeId?: number;
  /** SEAP procedure-internal notice id — eForms HTML uses this, common sections use the public ID. */
  noticeId?: number;
  /** 2 = new notice format; eForms presence is a separate flag in the detail. */
  sysNoticeVersionId?: number;
  noticeNo: string;
  sysNoticeTypeId: number;
  sysNoticeState?: { id: number; text: string };
  noticeStateDate?: string;
  contractingAuthorityNameAndFN?: string;
  contractTitle?: string;
  cpvCode?: string;
  ronContractValue?: number | null;
  publicationDate?: string;
  [key: string]: unknown;
}

export interface NoticeContractsRequest {
  caNoticeId: number;
  skip: number;
  take: number;
}

export interface NoticeContractItem {
  caNoticeContractId?: number;
  contractId?: number;
  caNoticeId?: number;
  contractNo?: string;
  contractDate?: string;
  contractValue?: number | null;
  winner?: {
    name?: string;
    fiscalNumber?: string;
    [key: string]: unknown;
  };
  winners?: unknown[];
  [key: string]: unknown;
}

/**
 * DA list request. NOTE: only finalizationDate filters WORK on this endpoint —
 * publicationDateStart/End exist in old request bodies but are silently ignored
 * by the server (live-verified). They are deliberately not representable here.
 */
export interface DirectAcquisitionListRequest {
  finalizationDateStart: IsoDate;
  finalizationDateEnd: IsoDate;
  pageIndex: number;
  pageSize: number;
  cpvCategoryId?: number | null;
  cpvCodeId?: number | null;
  /** Substring search, NOT a disjoint CPV subtree. */
  cpvCodeText?: string | null;
  sysDirectAcquisitionStateId?: number | null;
  contractingAuthorityId?: number | null;
  supplierId?: number | null;
}

export interface DirectAcquisitionListItem {
  directAcquisitionId: number;
  uniqueIdentificationCode?: string;
  directAcquisitionName?: string;
  sysDirectAcquisitionState?: { id: number; text: string };
  cpvCode?: string;
  publicationDate?: string;
  finalizationDate?: string;
  supplier?: string;
  contractingAuthority?: string;
  estimatedValueRon?: number | null;
  closingValue?: number | null;
  isOpenForCorrection?: boolean;
  isOpenForContractCorrection?: boolean;
  [key: string]: unknown;
}

/**
 * Filter of the public list of award notices for direct acquisitions
 * (`DaAwardNoticeCommon/GetDaAwardNoticeList`, portal page
 * /pub/da-award-notices/list). Field names are the ones the portal's list
 * page sends; none has been checked against a live answer yet. `isOnline`
 * left null lists both the notices of catalogue acquisitions and the ones
 * made outside the catalogue.
 */
export interface DaAwardNoticeListFilter {
  pageIndex: number;
  pageSize: number;
  publicationDateStart?: IsoDate | null;
  publicationDateEnd?: IsoDate | null;
  noticeNo?: string | null;
  contractObject?: string | null;
  sysNoticeStateId?: number | null;
  contractingAuthorityId?: number | null;
  supplierId?: number | null;
  cpvCodeId?: number | null;
  /** Free-text CPV filter, as on the DA list. */
  cpvCodeText?: string | null;
  cpvCategoryId?: number | null;
  awardedValueStart?: number | null;
  awardedValueEnd?: number | null;
  isOnline?: boolean | null;
  isEuFunded?: boolean | null;
  sysEuropeanFundId?: number | null;
}

/**
 * One row of the award-notice list. The shape has never been observed: every
 * field is optional and the rest passes through untouched. The names below
 * are guesses from the filter and from the other SEAP lists.
 */
export interface DaAwardNoticeListItem {
  noticeNo?: string;
  contractObject?: string;
  publicationDate?: string;
  cpvCode?: string;
  isOnline?: boolean;
  awardedValue?: number | null;
  sysNoticeState?: { id: number; text: string };
  [key: string]: unknown;
}

/** Family-agnostic notice id (cNoticeId for participation, caNoticeId for awards). */
export function noticeIdOf(item: NoticeListItem): number {
  const id = item.caNoticeId ?? item.cNoticeId;
  if (typeof id !== "number") {
    throw new Error(
      "notice list item carries neither caNoticeId nor cNoticeId — shape drift",
    );
  }
  return id;
}

export interface CpvSearchItem {
  id: number;
  text?: string;
  [key: string]: unknown;
}
