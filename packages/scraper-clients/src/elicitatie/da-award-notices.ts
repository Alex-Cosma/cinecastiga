import type { ElicitatieClient } from "./client.js";
import type { FetchResult } from "../http-client.js";
import type {
  DaAwardNoticeListFilter,
  DaAwardNoticeListItem,
  ListEnvelope,
} from "./types.js";

export const DA_AWARD_NOTICE_LIST_PATH =
  "/api-pub/DaAwardNoticeCommon/GetDaAwardNoticeList/";

/**
 * The request body: every filter field the portal's list page knows, in its
 * order, null when not set. Exported so the archive can keep the exact body
 * next to the answer.
 */
export function daAwardNoticeListBody(
  f: DaAwardNoticeListFilter,
): Record<string, unknown> {
  return {
    pageIndex: f.pageIndex,
    pageSize: f.pageSize,
    noticeNo: f.noticeNo ?? null,
    contractObject: f.contractObject ?? null,
    sysNoticeStateId: f.sysNoticeStateId ?? null,
    contractingAuthorityId: f.contractingAuthorityId ?? null,
    supplierId: f.supplierId ?? null,
    cpvCodeId: f.cpvCodeId ?? null,
    cpvCodeText: f.cpvCodeText ?? null,
    cpvCategoryId: f.cpvCategoryId ?? null,
    publicationDateStart: f.publicationDateStart ?? null,
    publicationDateEnd: f.publicationDateEnd ?? null,
    awardedValueStart: f.awardedValueStart ?? null,
    awardedValueEnd: f.awardedValueEnd ?? null,
    isOnline: f.isOnline ?? null,
    isEuFunded: f.isEuFunded ?? null,
    sysEuropeanFundId: f.sysEuropeanFundId ?? null,
  };
}

/**
 * List award notices of direct acquisitions, including the ones made outside
 * the catalogue (which GetDirectAcquisitionList does not return). The answer
 * is the usual `{items, total, searchTooLong}` envelope; the item shape is
 * not known yet.
 */
export function listDaAwardNotices(
  client: ElicitatieClient,
  filter: DaAwardNoticeListFilter,
): Promise<FetchResult<ListEnvelope<DaAwardNoticeListItem>>> {
  return client.http.postJson(
    DA_AWARD_NOTICE_LIST_PATH,
    daAwardNoticeListBody(filter),
  );
}
