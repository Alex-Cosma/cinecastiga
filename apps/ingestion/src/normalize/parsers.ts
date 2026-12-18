import { normalizeContractMoney } from "./contract-money.js";
import { reviewedWinnerIdentity } from './reviewed-winner.js';
import { eq, sql } from "drizzle-orm";
import {participationNamespace} from '@seap/scraper-clients';
import { z } from "zod";
import {
  awards,
  contracts,
  contractWinners,
  daItems,
  directAcquisitions,
  entitySicapIds,
  notices,
} from "@seap/db";
import type { NormalizeCtx } from "./context.js";
import { parseCpvObject, parseCpvString, resolveCpv } from "./cpv.js";
import { parseVatPrefixedString } from "./foreign.js";
import { parseEntityString } from "./name.js";
import { linkSicapId, resolveEntity } from "./resolve-entity.js";
import { loadTedNotice } from "./ted.js";
import { loadF03Notice } from "./ted-fforms.js";
import { resolveUnit } from "./unit.js";
import { DA_AWARD_LIST_VERSION, daAwardListSchema, loadDaAwardList } from "./da-award-notices.js";

/**
 * Era-aware parsers (core-layer DEC-001/002/004/006). One (schema, load) pair
 * per endpoint_version. `load` throws on an unexpected shape (zod) — the
 * pipeline catches that and quarantines the record. Success writes core rows
 * keyed on natural ids (idempotent under replay).
 */

// ── converters ────────────────────────────────────────────────────────────
const toDate = (s: string | null | undefined): Date | null => {
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};
/** numeric column value: keep as string; Postgres numeric preserves precision. */
const dec = (n: number | string | null | undefined): string | null =>
  n == null ? null : String(n);

const labeled = z.object({ text: z.string().nullish() }).nullish();
const labelText = (
  v: { text?: string | null | undefined } | null | undefined,
) => v?.text ?? null;

export interface Parser {
  schema: z.ZodTypeAny;
  load: (ctx: NormalizeCtx, rawId: bigint, payload: unknown) => Promise<void>;
}

// ── tender-list:v1 ──────────────────────────────────────────────────────────
const tenderListSchema = z
  .object({
    cNoticeId: z.number(),
    noticeId: z.number().int().positive().nullish(),
    noticeNo: z.string().nullish(),
    contractTitle: z.string().nullish(),
    contractingAuthorityNameAndFN: z.string().nullish(),
    cpvCodeAndName: z.string().nullish(),
    estimatedValueRon: z.number().nullish(),
    noticeStateDate: z.string().nullish(),
    sysNoticeState: labeled,
    sysNoticeTypeId: z.number().nullish(),
    sysNoticeVersionId: z.number().nullish(),
    sysAcquisitionContractType: labeled,
    isOnline: z.boolean().nullish(),
    sysProcedureType: labeled,
    hasLots: z.boolean().nullish(),
  })
  .passthrough();

async function loadNoticeLike(
  ctx: NormalizeCtx,
  rawId: bigint,
  p: z.infer<typeof tenderListSchema>,
  extra: {
    ronContractValue?: number | null;
    lowest?: number | null;
    highest?: number | null;
    procedureType?: string | null;
  } = {},
  target: typeof notices | typeof awards = notices,
): Promise<void> {
  const seenAt = toDate(p.noticeStateDate);
  let authorityEntityId: bigint | null = null;
  if (p.contractingAuthorityNameAndFN) {
    const { cuiRaw, name } = parseEntityString(p.contractingAuthorityNameAndFN);
    authorityEntityId = await resolveEntity(ctx.tx, {
      cuiRaw,
      nameDisplay: name,
      namespace: "authority",
      seenAt,
    });
  }
  const cpv = resolveCpv(parseCpvString(p.cpvCodeAndName), ctx.cpvCatalog);

  const common = {
    rawId,
    noticeNo: p.noticeNo ?? null,
    procedureId: (typeof p.procedureId === "string" || (typeof p.procedureId === "number" && Number.isSafeInteger(p.procedureId))) && /^[1-9][0-9]{0,17}$/.test(String(p.procedureId)) ? String(p.procedureId) : null,
    title: typeof p.contractTitle === "string" ? p.contractTitle : null,
    sysNoticeTypeId: p.sysNoticeTypeId ?? null,
    sysNoticeVersionId: p.sysNoticeVersionId ?? null,
    authorityEntityId,
    cpvCode: cpv.cpvCode,
    cpvValid: cpv.cpvValid,
    cpvRaw: cpv.cpvRaw,
    estimatedValueRon: dec(p.estimatedValueRon),
    acquisitionType: labelText(p.sysAcquisitionContractType),
    state: labelText(p.sysNoticeState),
    stateDate: seenAt,
  };

  if (target === awards) {
    const awardCols = {
      ...common,
      // The award list has no estimate of its own: its estimatedValueExport is
      // ronContractValue formatted as text (equal on every award, data audit F22),
      // so storing it would show the awarded value a second time as an
      // "estimate". The column stays empty until an independent source fills it.
      estimatedValueRon: null,
      ronContractValue: dec(extra.ronContractValue),
      lowestOfferValue: dec(extra.lowest),
      highestOfferValue: dec(extra.highest),
      procedureType: extra.procedureType ?? null,
    };
    await ctx.tx
      .insert(awards)
      .values({ ...awardCols, caNoticeId: BigInt(p.cNoticeId) })
      .onConflictDoUpdate({ target: awards.caNoticeId, set: awardCols });
  } else {
    participationNamespace(p.sysNoticeTypeId);
    const saved=await ctx.tx
      .insert(notices)
      .values({
        ...common,
        cNoticeId: BigInt(p.cNoticeId),
        internalNoticeId:p.noticeId==null?null:BigInt(p.noticeId),
        isOnline: p.isOnline ?? null,
        procedureType: labelText(p.sysProcedureType),
        hasLots: p.hasLots ?? null,
      })
      .onConflictDoUpdate({
        target: [notices.noticeNamespace,notices.cNoticeId],
        set: {
          ...common,
          noticeNo:sql`coalesce(excluded.notice_no,${notices.noticeNo})`,
          internalNoticeId:sql`coalesce(excluded.internal_notice_id,${notices.internalNoticeId})`,
          isOnline: p.isOnline ?? null,
          procedureType: labelText(p.sysProcedureType),
          hasLots: p.hasLots ?? null,
        },
        setWhere:sql`(${notices.noticeNo} is null or excluded.notice_no is null or ${notices.noticeNo}=excluded.notice_no)
          and (${notices.internalNoticeId} is null or excluded.internal_notice_id is null or ${notices.internalNoticeId}=excluded.internal_notice_id)`,
      }).returning({id:notices.id});
    if(!saved.length)throw Error('Identitatea anunțului diferă în același namespace; înregistrarea existentă a fost păstrată.');
  }
}

// ── award-list:v1 ───────────────────────────────────────────────────────────
const awardListSchema = z
  .object({
    caNoticeId: z.number(),
    noticeNo: z.string().nullish(),
    contractingAuthorityNameAndFN: z.string().nullish(),
    cpvCodeAndName: z.string().nullish(),
    ronContractValue: z.number().nullish(),
    lowestOfferValue: z.number().nullish(),
    highestOfferValue: z.number().nullish(),
    noticeStateDate: z.string().nullish(),
    sysNoticeState: labeled,
    sysNoticeTypeId: z.number().nullish(),
    sysNoticeVersionId: z.number().nullish(),
    sysAcquisitionContractType: labeled,
    sysProcedureType: labeled,
  })
  .passthrough();

// ── award-contracts:v1 ──────────────────────────────────────────────────────
const winnerSchema = z
  .object({
    entityId: z.number().nullish(),
    fiscalNumber: z.string().nullish(),
    name: z.string().nullish(),
    address: z
      .object({
        officialName: z.string().nullish(),
        county: labeled,
        nutsCodeItem: labeled,
        countryItem: z
          .object({ localeKey: z.string().nullish(), text: z.string().nullish() })
          .nullish(),
      })
      .nullish(),
  })
  .passthrough();

const awardContractsSchema = z
  .object({
    caNoticeId: z.number().nullish(),
    items: z.array(
      z
        .object({
          caNoticeContractId: z.number(),
          caNoticeId: z.number().nullish(),
          contractNo: z.string().nullish(),
          contractType: z.number().int().nullish(),
          contractTitle: z.string().nullish(),
          contractDate: z.string().nullish(),
          contractValue: z.union([z.number(), z.string()]).nullish(),
          defaultCurrencyContractValue: z.union([z.number(), z.string()]).nullish(),
          currencyRate: z.union([z.number(), z.string()]).nullish(),
          lotsCaption: z.string().nullish(),
          currency: z.object({ text: z.string().nullish(), localeKey: z.string().nullish() }).nullish(),
          winner: winnerSchema.nullish(),
          winners: z.array(winnerSchema).nullish(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

async function loadAwardContracts(
  ctx: NormalizeCtx,
  rawId: bigint,
  p: z.infer<typeof awardContractsSchema>,
): Promise<void> {
  for (const item of p.items) {
    const contractDate = toDate(item.contractDate);
    const money = { ...normalizeContractMoney(item), amountRawId: rawId };
    const inserted = await ctx.tx
      .insert(contracts)
      .values({
        rawId,
        caNoticeContractId: BigInt(item.caNoticeContractId),
        caNoticeId: item.caNoticeId != null ? BigInt(item.caNoticeId) : null,
        contractNo: item.contractNo ?? null,
        sourceContractType: item.contractType ?? null,
        contractTypeRawId: rawId,
        contractDate,
        ...money,
        contractValue: dec(item.defaultCurrencyContractValue ?? item.contractValue),
        currency: labelText(item.currency),
        cpvCode: null,
        title: item.contractTitle ?? null,
        lotsCaption: item.lotsCaption ?? null,
      })
      .onConflictDoUpdate({
        target: contracts.caNoticeContractId,
        set: {
          rawId,
          contractNo: item.contractNo ?? null,
          sourceContractType: item.contractType ?? null,
          contractTypeRawId: rawId,
          contractDate,
          ...money,
        contractValue: dec(item.defaultCurrencyContractValue ?? item.contractValue),
          currency: labelText(item.currency),
          title: item.contractTitle ?? null,
          lotsCaption: item.lotsCaption ?? null,
        },
      })
      .returning({ id: contracts.id });
    const contractId = inserted[0]!.id;

    const winnerList =
      item.winners && item.winners.length > 0
        ? item.winners
        : item.winner
          ? [item.winner]
          : [];
    for (const w of winnerList) {
      const entityId = await resolveEntity(ctx.tx, {
        namespace: "winner",
        ...reviewedWinnerIdentity(item.caNoticeContractId,{
          sicapId:w.entityId??null,cuiRaw:w.fiscalNumber??null,
          nameDisplay:w.address?.officialName??w.name??"(necunoscut)",
        }),
        county: labelText(w.address?.county),
        nutsCode: labelText(w.address?.nutsCodeItem),
        country:
          w.address?.countryItem?.localeKey ?? w.address?.countryItem?.text ?? null,
        seenAt: contractDate,
      });
      await ctx.tx
        .insert(contractWinners)
        .values({ contractId, entityId })
        .onConflictDoNothing();
    }
  }
}

// ── da-list:v1 ──────────────────────────────────────────────────────────────
const daListSchema = z
  .object({
    directAcquisitionId: z.number(),
    uniqueIdentificationCode: z.string().nullish(),
    contractingAuthority: z.string().nullish(),
    supplier: z.string().nullish(),
    cpvCode: z.string().nullish(),
    estimatedValueRon: z.number().nullish(),
    closingValue: z.number().nullish(),
    publicationDate: z.string().nullish(),
    finalizationDate: z.string().nullish(),
    sysDirectAcquisitionState: labeled,
  })
  .passthrough();

async function loadDaList(
  ctx: NormalizeCtx,
  rawId: bigint,
  p: z.infer<typeof daListSchema>,
): Promise<void> {
  const seenAt = toDate(p.finalizationDate) ?? toDate(p.publicationDate);
  let authorityEntityId: bigint | null = null;
  let supplierEntityId: bigint | null = null;
  if (p.contractingAuthority) {
    const { cuiRaw, name } = parseEntityString(p.contractingAuthority);
    authorityEntityId = await resolveEntity(ctx.tx, {
      cuiRaw,
      nameDisplay: name,
      namespace: "authority",
      seenAt,
    });
  }
  if (p.supplier) {
    const parsed = parseEntityString(p.supplier);
    // A foreign supplier is listed as "ATU14260100 ECOLAB GMBH": its VAT number
    // with the country prefix is the only key the DA list gives (audit F18).
    const vat = parsed.cuiRaw == null ? parseVatPrefixedString(p.supplier) : null;
    supplierEntityId = await resolveEntity(ctx.tx, {
      cuiRaw: vat?.idRaw ?? parsed.cuiRaw,
      nameDisplay: vat?.name ?? parsed.name,
      country: vat?.country ?? null,
      namespace: "supplier",
      seenAt,
    });
  }
  const cpv = resolveCpv(parseCpvString(p.cpvCode), ctx.cpvCatalog);
  const header = {
    rawId,
    daCode: p.uniqueIdentificationCode ?? null,
    authorityEntityId,
    supplierEntityId,
    cpvCode: cpv.cpvCode,
    cpvValid: cpv.cpvValid,
    cpvRaw: cpv.cpvRaw,
    estimatedValueRon: dec(p.estimatedValueRon),
    closingValue: dec(p.closingValue),
    publicationDate: toDate(p.publicationDate),
    finalizationDate: toDate(p.finalizationDate),
    state: labelText(p.sysDirectAcquisitionState),
  };
  await ctx.tx
    .insert(directAcquisitions)
    .values({ ...header, sicapDaId: BigInt(p.directAcquisitionId) })
    .onConflictDoUpdate({ target: directAcquisitions.sicapDaId, set: header });
}

// ── da-detail:v1 ────────────────────────────────────────────────────────────
const daDetailSchema = z
  .object({
    directAcquisitionID: z.number(),
    uniqueIdentificationCode: z.string().nullish(),
    contractingAuthorityID: z.number().nullish(),
    supplierId: z.number().nullish(),
    sysAcquisitionContractType: labeled,
    // Detail carries CPV as an object ({id,text,localeKey}), unlike the list.
    cpvCode: z
      .object({ text: z.string().nullish(), localeKey: z.string().nullish() })
      .nullish(),
    estimatedValue: z.number().nullish(),
    closingValue: z.number().nullish(),
    publicationDate: z.string().nullish(),
    finalizationDate: z.string().nullish(),
    sysDirectAcquisitionState: labeled,
    directAcquisitionItems: z
      .array(
        z
          .object({
            directAcquisitionItemID: z.number(),
            catalogItemName: z.string().nullish(),
            itemQuantity: z.number().nullish(),
            itemMeasureUnit: z.string().nullish(),
            catalogItemPrice: z.number().nullish(),
            itemClosingPrice: z.number().nullish(),
            cpvCode: z
              .object({ text: z.string().nullish(), localeKey: z.string().nullish() })
              .nullish(),
          })
          .passthrough(),
      )
      .nullish(),
  })
  .passthrough();

async function loadDaDetail(
  ctx: NormalizeCtx,
  rawId: bigint,
  p: z.infer<typeof daDetailSchema>,
): Promise<void> {
  const sicapDaId = BigInt(p.directAcquisitionID);
  const cpv = resolveCpv(parseCpvObject(p.cpvCode), ctx.cpvCatalog);
  // Upsert header fields detail knows; do NOT touch authority/supplier entity
  // ids (only the list payload carries the CUI/name to resolve them).
  const detailHeader = {
    rawId,
    daCode: p.uniqueIdentificationCode ?? null,
    cpvCode: cpv.cpvCode,
    cpvValid: cpv.cpvValid,
    cpvRaw: cpv.cpvRaw,
    estimatedValueRon: dec(p.estimatedValue),
    closingValue: dec(p.closingValue),
    acquisitionType: labelText(p.sysAcquisitionContractType),
    publicationDate: toDate(p.publicationDate),
    finalizationDate: toDate(p.finalizationDate),
    state: labelText(p.sysDirectAcquisitionState),
  };
  const upserted = await ctx.tx
    .insert(directAcquisitions)
    .values({ ...detailHeader, sicapDaId })
    .onConflictDoUpdate({ target: directAcquisitions.sicapDaId, set: detailHeader })
    .returning({
      id: directAcquisitions.id,
      authorityEntityId: directAcquisitions.authorityEntityId,
      supplierEntityId: directAcquisitions.supplierEntityId,
    });
  const da = upserted[0]!;

  // Attach SICAP numeric ids to the entities the list already resolved.
  if (p.contractingAuthorityID != null && da.authorityEntityId != null) {
    await linkSicapId(ctx.tx, da.authorityEntityId, "authority", p.contractingAuthorityID);
  }
  if (p.supplierId != null && da.supplierEntityId != null) {
    await linkSicapId(ctx.tx, da.supplierEntityId, "supplier", p.supplierId);
  }

  for (const it of p.directAcquisitionItems ?? []) {
    const itemCpv = resolveCpv(parseCpvObject(it.cpvCode), ctx.cpvCatalog);
    const unit = resolveUnit(it.itemMeasureUnit, ctx.units);
    const itemRow = {
      daId: da.id,
      cpvCode: itemCpv.cpvCode,
      catalogItemName: it.catalogItemName ?? null,
      quantity: dec(it.itemQuantity),
      unitRaw: unit.unitRaw,
      unitCanonical: unit.unitCanonical,
      unitFactor: unit.unitFactor,
      unitPrice: dec(it.catalogItemPrice),
      closingPrice: dec(it.itemClosingPrice),
    };
    await ctx.tx
      .insert(daItems)
      .values({ ...itemRow, sicapItemId: BigInt(it.directAcquisitionItemID) })
      .onConflictDoUpdate({ target: daItems.sicapItemId, set: itemRow });
  }
}

/** Rows per multi-row insert of lines: far below PostgreSQL's 65,535 parameters at 10 columns a row. */
const DA_ITEM_CHUNK = 1000;

/**
 * Loads a batch of da-detail documents in the caller's transaction with one statement per table (owner, 14 November
 * 2026: one document at a time took ~3.9 ms, 54 minutes a night for ~830,000 documents during the lines download).
 * The same rows as loadDaDetail document by document: the headers' detail fields, the SICAP ids of the entities the
 * list resolved (first one wins, as before) and the lines. Returns false, having written nothing, when the batch is
 * not the simple case (a document that does not parse, or the same acquisition or line twice): the caller then loads
 * it document by document, as before.
 */
export async function loadDaDetailBatch(
  ctx: NormalizeCtx,
  rows: { id: bigint; payload: unknown }[],
): Promise<boolean> {
  const parsed: { rawId: bigint; p: z.infer<typeof daDetailSchema> }[] = [];
  for (const row of rows) {
    const result = daDetailSchema.safeParse(row.payload);
    if (!result.success) return false;
    parsed.push({ rawId: row.id, p: result.data });
  }
  const daKeys = parsed.map(({ p }) => String(p.directAcquisitionID));
  if (new Set(daKeys).size !== daKeys.length) return false;
  const itemKeys = parsed.flatMap(({ p }) => (p.directAcquisitionItems ?? []).map((it) => String(it.directAcquisitionItemID)));
  if (new Set(itemKeys).size !== itemKeys.length) return false;
  if (!parsed.length) return true;

  const headers = parsed.map(({ rawId, p }) => {
    const cpv = resolveCpv(parseCpvObject(p.cpvCode), ctx.cpvCatalog);
    return {
      sicapDaId: BigInt(p.directAcquisitionID),
      rawId,
      daCode: p.uniqueIdentificationCode ?? null,
      cpvCode: cpv.cpvCode,
      cpvValid: cpv.cpvValid,
      cpvRaw: cpv.cpvRaw,
      estimatedValueRon: dec(p.estimatedValue),
      closingValue: dec(p.closingValue),
      acquisitionType: labelText(p.sysAcquisitionContractType),
      publicationDate: toDate(p.publicationDate),
      finalizationDate: toDate(p.finalizationDate),
      state: labelText(p.sysDirectAcquisitionState),
    };
  });
  // The detail's fields only, as loadDaDetail: never the authority or supplier (only the list resolves them).
  const upserted = await ctx.tx
    .insert(directAcquisitions)
    .values(headers)
    .onConflictDoUpdate({
      target: directAcquisitions.sicapDaId,
      set: {
        rawId: sql`excluded.raw_id`,
        daCode: sql`excluded.da_code`,
        cpvCode: sql`excluded.cpv_code`,
        cpvValid: sql`excluded.cpv_valid`,
        cpvRaw: sql`excluded.cpv_raw`,
        estimatedValueRon: sql`excluded.estimated_value_ron`,
        closingValue: sql`excluded.closing_value`,
        acquisitionType: sql`excluded.acquisition_type`,
        publicationDate: sql`excluded.publication_date`,
        finalizationDate: sql`excluded.finalization_date`,
        state: sql`excluded.state`,
      },
    })
    .returning({
      id: directAcquisitions.id,
      sicapDaId: directAcquisitions.sicapDaId,
      authorityEntityId: directAcquisitions.authorityEntityId,
      supplierEntityId: directAcquisitions.supplierEntityId,
    });
  const bySicap = new Map(upserted.map((da) => [String(da.sicapDaId), da]));

  // Document order, authority before supplier: with ON CONFLICT DO NOTHING the first claim wins, as one by one.
  const links: { entityId: bigint; namespace: string; sicapId: number }[] = [];
  const items: (typeof daItems.$inferInsert)[] = [];
  for (const { p } of parsed) {
    const da = bySicap.get(String(p.directAcquisitionID))!;
    if (p.contractingAuthorityID != null && da.authorityEntityId != null)
      links.push({ entityId: da.authorityEntityId, namespace: "authority", sicapId: p.contractingAuthorityID });
    if (p.supplierId != null && da.supplierEntityId != null)
      links.push({ entityId: da.supplierEntityId, namespace: "supplier", sicapId: p.supplierId });
    for (const it of p.directAcquisitionItems ?? []) {
      const itemCpv = resolveCpv(parseCpvObject(it.cpvCode), ctx.cpvCatalog);
      const unit = resolveUnit(it.itemMeasureUnit, ctx.units);
      items.push({
        sicapItemId: BigInt(it.directAcquisitionItemID),
        daId: da.id,
        cpvCode: itemCpv.cpvCode,
        catalogItemName: it.catalogItemName ?? null,
        quantity: dec(it.itemQuantity),
        unitRaw: unit.unitRaw,
        unitCanonical: unit.unitCanonical,
        unitFactor: unit.unitFactor,
        unitPrice: dec(it.catalogItemPrice),
        closingPrice: dec(it.itemClosingPrice),
      });
    }
  }
  if (links.length) await ctx.tx.insert(entitySicapIds).values(links).onConflictDoNothing();
  for (let i = 0; i < items.length; i += DA_ITEM_CHUNK) {
    await ctx.tx
      .insert(daItems)
      .values(items.slice(i, i + DA_ITEM_CHUNK))
      .onConflictDoUpdate({
        target: daItems.sicapItemId,
        set: {
          daId: sql`excluded.da_id`,
          cpvCode: sql`excluded.cpv_code`,
          catalogItemName: sql`excluded.catalog_item_name`,
          quantity: sql`excluded.quantity`,
          unitRaw: sql`excluded.unit_raw`,
          unitCanonical: sql`excluded.unit_canonical`,
          unitFactor: sql`excluded.unit_factor`,
          unitPrice: sql`excluded.unit_price`,
          closingPrice: sql`excluded.closing_price`,
        },
      });
  }
  return true;
}

// ── registry ────────────────────────────────────────────────────────────────
export const PARSERS: Record<string, Parser> = {
  [DA_AWARD_LIST_VERSION]: { schema: daAwardListSchema, load: loadDaAwardList },
  "tender-list:v1": {
    schema: tenderListSchema,
    load: (ctx, rawId, payload) =>
      loadNoticeLike(ctx, rawId, tenderListSchema.parse(payload)),
  },
  "award-list:v1": {
    schema: awardListSchema,
    load: (ctx, rawId, payload) => {
      const p = awardListSchema.parse(payload);
      return loadNoticeLike(
        ctx,
        rawId,
        // award-list shares the notice shape but keys on caNoticeId
        { ...p, cNoticeId: p.caNoticeId } as z.infer<typeof tenderListSchema>,
        {
          ronContractValue: p.ronContractValue ?? null,
          lowest: p.lowestOfferValue ?? null,
          highest: p.highestOfferValue ?? null,
          procedureType: labelText(p.sysProcedureType),
        },
        awards,
      );
    },
  },
  "award-contracts:v1": {
    schema: awardContractsSchema,
    load: (ctx, rawId, payload) =>
      loadAwardContracts(ctx, rawId, awardContractsSchema.parse(payload)),
  },
  "da-list:v1": {
    schema: daListSchema,
    load: (ctx, rawId, payload) =>
      loadDaList(ctx, rawId, daListSchema.parse(payload)),
  },
  "da-detail:v1": {
    schema: daDetailSchema,
    load: (ctx, rawId, payload) =>
      loadDaDetail(ctx, rawId, daDetailSchema.parse(payload)),
  },
  // TED eForms: payload is `{ xml }`; the loader parses + validates the tree
  // itself (no zod shape to assert), so the schema is a permissive placeholder.
  "ted-eforms:v1": {
    schema: z.object({ xml: z.string() }).passthrough(),
    load: (ctx, rawId, payload) => loadTedNotice(ctx, rawId, payload),
  },
  // Legacy TED (pre-2023, TED_EXPORT R2.0.9 F03 award form). Same core tables.
  "ted-fforms:v1": {
    schema: z.object({ xml: z.string() }).passthrough(),
    load: (ctx, rawId, payload) => loadF03Notice(ctx, rawId, payload),
  },
};
