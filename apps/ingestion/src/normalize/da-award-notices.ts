import { sql } from "drizzle-orm";
import { z } from "zod";
import { daAwardOnline, directAcquisitions, withoutNestedLoops, type DbSql } from "@seap/db";
import type { NormalizeCtx } from "./context.js";
import { parseCpvString, resolveCpv } from "./cpv.js";
import { parseVatPrefixedString } from "./foreign.js";
import { parseEntityString } from "./name.js";
import { resolveEntity, type EntityNamespace } from "./resolve-entity.js";

/*
 * Award notices of direct acquisitions (da-award-list:v1, owner 17 December 2026). One raw document is one page of
 * SEAP's list for one publication day, `{request, answer:{items,total,searchTooLong}}`, archived whole by the
 * collector (apps/ingestion/src/collection/da-award.ts). Every item becomes a row of core.direct_acquisitions keyed
 * apart from the catalogue's records: award_notice_id = daAwardNoticeId, sicap_da_id = -daAwardNoticeId. Its state
 * stays the notice's own ('Publicat'), so the readers of accepted catalogue offers leave it out unless they opt in.
 *
 * The same notice is on several pages (a day split by CPV prefix, the rolling week listed again each night): the
 * upsert keys on the notice id and the latest document wins. A page listed with SEAP's filter for catalogue notices
 * (`request.isOnline === true`) also records its ids in core.da_award_online: those notices stay out of totals. SEAP
 * answered that filter with no notice for every day asked (2,602 days, 18 December 2026), so those lists are no longer
 * requested; the archived answers are still read, and the repeats of catalogue records are found by
 * linkDaAwardCatalogTwins alone. A notice may also repeat a contract published under its procedure: the marts stage
 * links those, from the contracts it counts (linkDaAwardContractTwins).
 *
 * The notice carries no award date, no currency and no SEAP ids for the parties: `finalization_date` stays empty
 * (the marts use the publication date and say so), and the parties are resolved by their CUI as the catalogue list's.
 */
export const DA_AWARD_LIST_VERSION = "da-award-list:v1";

const itemSchema = z
  .object({
    daAwardNoticeId: z.number().int().positive(),
    noticeNo: z.string().nullish(),
    contractingAuthority: z.string().nullish(),
    supplier: z.string().nullish(),
    awardedValue: z.number().nullish(),
    cpvCode: z.string().nullish(),
    contractObject: z.string().nullish(),
    publicationDate: z.string().nullish(),
    sysNoticeState: z.object({ text: z.string().nullish() }).nullish(),
  })
  .passthrough();

export const daAwardListSchema = z.object({
  request: z
    .object({
      isOnline: z.boolean().nullish(),
      publicationDateStart: z.string().nullish(),
    })
    .passthrough(),
  answer: z
    .object({
      items: z.array(itemSchema),
      total: z.number().int().nonnegative(),
      searchTooLong: z.boolean().nullish(),
    })
    .passthrough(),
});

const toDate = (s: string | null | undefined): Date | null => {
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};

const DAY = /^\d{4}-\d{2}-\d{2}/;

export async function loadDaAwardList(
  ctx: NormalizeCtx,
  rawId: bigint,
  payload: unknown,
): Promise<void> {
  const p = daAwardListSchema.parse(payload);
  const items = p.answer.items;
  if (!items.length) return;
  // The same authority and supplier recur on a page: resolve each string once.
  const resolved = new Map<string, Promise<bigint>>();
  const party = (raw: string, namespace: EntityNamespace, seenAt: Date | null) => {
    const key = `${namespace}\u0000${raw}`;
    let id = resolved.get(key);
    if (!id) {
      const parsed = parseEntityString(raw);
      // A foreign supplier is listed with its VAT number and country prefix, as in the catalogue's list (audit F18).
      const vat = namespace === "supplier" && parsed.cuiRaw == null ? parseVatPrefixedString(raw) : null;
      id = resolveEntity(ctx.tx, {
        cuiRaw: vat?.idRaw ?? parsed.cuiRaw,
        nameDisplay: vat?.name ?? parsed.name,
        country: vat?.country ?? null,
        namespace,
        seenAt,
      });
      resolved.set(key, id);
    }
    return id;
  };
  const rows = [];
  for (const it of items) {
    const publicationDate = toDate(it.publicationDate);
    // Sequential on purpose: one transaction, and a new entity must exist before the next lookup of the same CUI.
    const authorityEntityId = it.contractingAuthority?.trim()
      ? await party(it.contractingAuthority, "authority", publicationDate)
      : null;
    const supplierEntityId = it.supplier?.trim() ? await party(it.supplier, "supplier", publicationDate) : null;
    const cpv = resolveCpv(parseCpvString(it.cpvCode), ctx.cpvCatalog);
    const id = BigInt(it.daAwardNoticeId);
    rows.push({
      sicapDaId: -id,
      awardNoticeId: id,
      rawId,
      daCode: it.noticeNo?.trim() || null,
      authorityEntityId,
      supplierEntityId,
      cpvCode: cpv.cpvCode,
      cpvValid: cpv.cpvValid,
      cpvRaw: cpv.cpvRaw,
      estimatedValueRon: null,
      closingValue: it.awardedValue == null ? null : String(it.awardedValue),
      acquisitionType: null,
      publicationDate,
      finalizationDate: null,
      state: it.sysNoticeState?.text ?? null,
      contractObject: it.contractObject?.trim() || null,
    });
  }
  // A page may list a notice twice when SEAP's order shifts between requests: the last occurrence wins.
  const unique = [...new Map(rows.map((r) => [String(r.awardNoticeId), r])).values()];
  await ctx.tx
    .insert(directAcquisitions)
    .values(unique)
    .onConflictDoUpdate({
      target: directAcquisitions.sicapDaId,
      set: {
        rawId: sql`excluded.raw_id`,
        daCode: sql`excluded.da_code`,
        authorityEntityId: sql`excluded.authority_entity_id`,
        supplierEntityId: sql`excluded.supplier_entity_id`,
        cpvCode: sql`excluded.cpv_code`,
        cpvValid: sql`excluded.cpv_valid`,
        cpvRaw: sql`excluded.cpv_raw`,
        closingValue: sql`excluded.closing_value`,
        publicationDate: sql`excluded.publication_date`,
        state: sql`excluded.state`,
        contractObject: sql`excluded.contract_object`,
      },
    });
  if (p.request.isOnline === true) {
    const day = DAY.exec(p.request.publicationDateStart ?? "")?.[0] ?? null;
    await ctx.tx
      .insert(daAwardOnline)
      .values(unique.map((r) => ({ noticeId: r.awardNoticeId, rawId, publicationDay: day })))
      .onConflictDoUpdate({ target: daAwardOnline.noticeId, set: { rawId: sql`excluded.raw_id` } });
  }
}

/**
 * Catalogue twins: a notice whose authority, supplier and value equal an accepted catalogue record finished between 60
 * days before and 5 days after the notice's publication is the same acquisition published twice. One to one: a pair
 * is linked only when each is the other's nearest in time (two notices of 688 lei cannot both be one catalogue
 * record). Set-based, for the notices published since `since` (all when null); a link that no longer holds is cleared.
 *
 * A pass over all notices follows a load of many of them, which the table's statistics do not know yet: planned as if
 * there were a handful, the match probed the catalogue once per notice (1.9 million notices, over two hours on 18
 * December 2026). The statistics are refreshed first, so both sides are read once.
 */
export async function linkDaAwardCatalogTwins(q: DbSql, since: string | null = null): Promise<number> {
  if (since === null) await q`analyze core.direct_acquisitions`;
  const rows = await q`
    with n as (
      select id, authority_entity_id a, supplier_entity_id s, closing_value v, publication_date pd
      from core.direct_acquisitions
      where award_notice_id is not null and (${since}::date is null or publication_date >= ${since}::date)
    ), pair as (
      select n.id, c.sicap_da_id twin,
        row_number() over (partition by n.id order by abs(extract(epoch from c.finalization_date - n.pd)), c.sicap_da_id) by_notice,
        row_number() over (partition by c.sicap_da_id order by abs(extract(epoch from c.finalization_date - n.pd)), n.id) by_catalog
      from n join core.direct_acquisitions c
        on c.authority_entity_id = n.a and c.supplier_entity_id = n.s and c.closing_value = n.v
      where c.award_notice_id is null and c.state = 'Oferta acceptata'
        and c.finalization_date between n.pd - interval '60 days' and n.pd + interval '5 days'
        -- already the twin of a notice before the window
        and not exists (select 1 from core.direct_acquisitions o where o.catalog_twin_da_id = c.sicap_da_id
          and o.award_notice_id is not null and ${since}::date is not null and o.publication_date < ${since}::date)
    ), linked as (
      select n.id, p.twin from n left join pair p on p.id = n.id and p.by_notice = 1 and p.by_catalog = 1
    )
    update core.direct_acquisitions d set catalog_twin_da_id = l.twin
    from linked l where d.id = l.id and d.catalog_twin_da_id is distinct from l.twin
    returning d.id`;
  return rows.length;
}

type Query = DbSql | Parameters<Parameters<DbSql["begin"]>[1]>[0];

/** A notice is compared with contracts from this value up: below it, equal values of one pair are everyday prices. */
export const DA_CONTRACT_TWIN_MIN_RON = 1000;
/** A notice and the contract it repeats are published days apart (measured 20 December 2026: 144 of 154 after it). */
export const DA_CONTRACT_TWIN_DAYS = 30;

/**
 * Contract twins (owner, 20 December 2026): some institutions publish an award notice of a direct acquisition for a
 * contract they also published under its procedure (own norms, simplified procedure, negotiation without publication).
 * A notice whose authority, supplier and value equal a counted contract dated at most 30 days from the notice's
 * publication is that contract published twice: the contract is counted, the notice is not (countedDa). The value is
 * the contract's whole value or this winner's share of it, exactly, and at least 1,000 lei; one to one, as for the
 * catalogue twins (each is the other's nearest in time). On the live data of 20 December 2026: 154 notices, 85.4
 * million lei (six of them above the plausibility limit, 62 million); the titles of 121 agree word for word and most
 * of the rest are lots whose contract is titled "Contract furnizare Lot 5". Wider than 30 days the matches are mostly
 * recurring values of one pair.
 *
 * Read from marts.contract_transactions, so it runs in the marts stage right after that table is filled and before
 * anything counts direct acquisitions; every run matches all notices again and clears a link that no longer holds.
 * The table was just loaded: its statistics are refreshed and the match runs without nested loops, so both sides
 * are read once (3 s on the live data). The few hundred pairs are then written by id.
 */
export async function linkDaAwardContractTwins(q: Query): Promise<number> {
  await q`analyze marts.contract_transactions`;
  const pairs = await withoutNestedLoops(q, () => q<{ id: string; contract_id: string }[]>`
    with n as (
      select d.id, d.authority_entity_id a, d.supplier_entity_id s, d.closing_value v,
        (d.publication_date at time zone 'Europe/Bucharest')::date pd
      from core.direct_acquisitions d
      where d.award_notice_id is not null and d.state = 'Publicat' and d.catalog_twin_da_id is null
        and not exists (select 1 from core.da_award_online o where o.notice_id = d.award_notice_id)
        and d.closing_value >= ${DA_CONTRACT_TWIN_MIN_RON} and d.supplier_entity_id <> d.authority_entity_id
    ), pair as (
      select n.id, c.contract_id,
        row_number() over (partition by n.id order by abs(n.pd - c.finalization_date::date), c.contract_id) by_notice,
        row_number() over (partition by c.contract_id order by abs(n.pd - c.finalization_date::date), n.id) by_contract
      from n join marts.contract_transactions c on c.authority_id = n.a and c.supplier_id = n.s
        and (c.contract_value_full = n.v or c.closing_value = n.v)
      where c.finalization_date is not null and abs(n.pd - c.finalization_date::date) <= ${DA_CONTRACT_TWIN_DAYS}
    )
    select id::text, contract_id::text from pair where by_notice = 1 and by_contract = 1`);
  // The links to set, and the links of before that no longer hold (read among the notices, by their partial index).
  const rows = await q`
    with best as (
      select * from jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb) b(id bigint, contract_id bigint)
    ), target as (
      select id, contract_id from best
      union all
      select d.id, null from core.direct_acquisitions d
      where d.award_notice_id is not null and d.contract_twin_id is not null
        and not exists (select 1 from best b where b.id = d.id)
    )
    update core.direct_acquisitions d set contract_twin_id = t.contract_id
    from target t where d.id = t.id and d.contract_twin_id is distinct from t.contract_id
    returning d.id`;
  return rows.length;
}
