import { and, asc, eq, gt, lte, isNull } from "drizzle-orm";
import {
  normalizeWatermarks,
  quarantine,
  rawDocuments,
  type Db,
  type DbSql,
} from "@seap/db";
import {
  loadCpvCatalog,
  loadCpvPrefixMap,
  loadUnitMap,
  type NormalizeCtx,
} from "./context.js";
import { PARSERS, loadDaDetailBatch } from "./parsers.js";
import { applyReviewedEntityNames, applyReviewedTownHallNames } from "./reviewed-entity-names.js";
import { applyNutsCounties } from "./nuts-county.js";
import { applyRegistryCounties } from "./registry-county.js";
import { applyDaSupplierVatIdentities } from "./da-supplier-vat.js";
import { applyForeignCountrySpellings } from "./foreign-country-spelling.js";
import { applyReviewedSupplierMerges } from "./reviewed-supplier-merges.js";
import { applyReviewedForeignTwinMerges } from "./reviewed-foreign-twin-merges.js";
import { applyRegistryRomanianCountries } from "./registry-country.js";
import { reopenFixedQuarantine } from "./quarantine-reopen.js";
import { clearCopiedAwardEstimates } from "./award-estimate.js";
import { DA_AWARD_LIST_VERSION, linkDaAwardCatalogTwins } from "./da-award-notices.js";

/**
 * Replayable raw→core runner (core-layer DEC-004). Processes each
 * endpoint_version stream in id order from its watermark; a parse failure
 * quarantines the record and advances past it (never loops on bad data).
 * Idempotent: natural-key upserts mean re-running is a no-op.
 *
 * Order matters for linkage quality: list streams run before their detail
 * streams so entities resolve (by CUI) before detail attaches SICAP ids.
 */
const TRANSFORM_ORDER = [
  "tender-list:v1",
  "award-list:v1",
  "award-contracts:v1",
  "da-list:v1",
  "da-detail:v1",
  // Award notices of direct acquisitions (offline ones included): after the catalogue's lists, whose entities they reuse.
  "da-award-list:v1",
  "ted-eforms:v1",
  "ted-fforms:v1",
] as const;

const BATCH = 200;

export interface TransformReport {
  transform: string;
  processed: number;
  quarantined: number;
}

export interface NormalizeReport {
  perTransform: TransformReport[];
  processed: number;
  quarantined: number;
  /** Entities renamed now by a reviewed name rule (0 once applied). */
  reviewedNames: number;
  /** Romanian entities given a county from their NUTS-3 code now (0 once applied). */
  nutsCounties: number;
  /** Suppliers given the county of their ONRC registered office now (0 once applied). */
  onrcCounties: number;
  /** Authorities given the county of a strict UAT link now (0 once applied). */
  authorityUatCounties: number;
  /** Key-less DA supplier fragments redirected to their VAT-number entity now (0 once applied). */
  daSupplierVat: number;
  /** Foreign entities redirected to the same firm under another spelling of its country code now (0 once applied). */
  foreignCountrySpelling: number;
  /** Key-less Romanian supplier profiles redirected now to the valid-CUI firm a reviewed list names (0 once applied). */
  reviewedSupplierMerges: number;
  /** Reviewed foreign firms under country RO redirected now to their twin under the firm's country (0 once applied). */
  reviewedForeignTwinMerges: number;
  /** Valid-CUI firms stored with a foreign country that ONRC corroborates, set to RO now (0 once applied). */
  registryCountries: number;
  /** Award "estimates" that were a copy of the awarded value, emptied now (0 once applied). */
  awardEstimates: number;
  /** Award notices whose catalogue twin link changed now (set or cleared). */
  daAwardTwins: number;
}

async function getCursor(db: Db, transform: string): Promise<bigint> {
  const rows = await db
    .select({ lastRawId: normalizeWatermarks.lastRawId })
    .from(normalizeWatermarks)
    .where(eq(normalizeWatermarks.transform, transform))
    .limit(1);
  return rows[0]?.lastRawId ?? 0n;
}

async function setCursor(db: Db, transform: string, lastRawId: bigint): Promise<void> {
  await db
    .insert(normalizeWatermarks)
    .values({ transform, lastRawId })
    .onConflictDoUpdate({
      target: normalizeWatermarks.transform,
      set: { lastRawId, updatedAt: new Date() },
    });
}

/** TRUNCATE all derived tables + reset watermarks. Keeps reference data. */
async function rebuildReset(sql: DbSql): Promise<void> {
  await sql`
    truncate
      core.contract_winners, core.contracts, core.da_items,
      core.direct_acquisitions, core.notices, core.awards,
      core.ted_lot_winners, core.ted_lot_results, core.ted_notices, core.da_award_online,
      core.entity_sicap_ids, core.entity_name_suggestions, core.entities,
      core.quarantine
    restart identity cascade
  `;
  await sql`truncate core.normalize_watermarks`;
}

export async function runNormalize(
  db: Db,
  sql: DbSql,
  opts: { rebuild?: boolean; only?: string; log?: (m: string) => void; maxRawId?: bigint } = {},
): Promise<NormalizeReport> {
  const log = opts.log ?? (() => {});
  if (opts.rebuild) {
    await rebuildReset(sql);
    log("rebuild: derived tables truncated, watermarks reset");
  }

  const cpvCatalog = await loadCpvCatalog(db);
  const cpvByPrefix = await loadCpvPrefixMap(db);
  const units = await loadUnitMap(db);
  log(`loaded ${cpvCatalog.size} CPV codes, ${units.size} unit mappings`);

  // Before the retry below reads pending rows: historical failures whose cause
  // the resolver no longer has go back to the ordinary retry (audit F21).
  if (!opts.only || opts.only === "award-contracts:v1") {
    const reopened = await reopenFixedQuarantine(sql);
    if (reopened.length) log(`historical quarantine reopened for retry: ${reopened.length} raw documents`);
  }

  const perTransform: TransformReport[] = [];
  let totalProcessed = 0;
  let totalQuarantined = 0;

  for (const transform of TRANSFORM_ORDER) {
    if (opts.only && opts.only !== transform) continue;
    const parser = PARSERS[transform]!;
    let cursor = await getCursor(db, transform);
    let processed = 0;
    let quarantined = 0;

    // A failed row has already advanced the ordinary cursor. Retry unresolved
    // failures once per run, or tomorrow could publish while silently skipping
    // yesterday's quarantined documents. Preserve the original failure history.
    const pending=await sql`select r.id,r.payload from (select distinct raw_id from core.quarantine where retry_required and resolved_at is null) pending
      join raw.raw_documents r on r.id=pending.raw_id where r.endpoint_version=${transform}
      and (${opts.maxRawId?.toString()??null}::bigint is null or r.id<=${opts.maxRawId?.toString()??null}::bigint)
      order by r.id`;
    const pendingIds=new Set(pending.map(row=>String(row.id)));
    for(const row of pending.filter(row=>BigInt(row.id)<=cursor)){
      try{
        await db.transaction(async tx=>{
          await parser.load({tx,cpvCatalog,cpvByPrefix,units},BigInt(row.id),row.payload);
          await tx.update(quarantine).set({resolvedAt:new Date()}).where(and(eq(quarantine.rawId,BigInt(row.id)),eq(quarantine.retryRequired,true),isNull(quarantine.resolvedAt)));
        });
        processed++;
      }catch(err){
        await db.insert(quarantine).values({rawId:BigInt(row.id),endpointVersion:transform,zodError:errMessage(err),payloadExcerpt:excerpt(row.payload)});
        quarantined++;
      }
    }

    for (;;) {
      const rows = await db
        .select({ id: rawDocuments.id, payload: rawDocuments.payload })
        .from(rawDocuments)
        .where(
          and(
            eq(rawDocuments.endpointVersion, transform),
            gt(rawDocuments.id, cursor),
            opts.maxRawId !== undefined ? lte(rawDocuments.id, opts.maxRawId) : undefined,
          ),
        )
        .orderBy(asc(rawDocuments.id))
        .limit(BATCH);
      if (rows.length === 0) break;

      // Direct-award details in one transaction per batch, cursor included (14 November 2026). A batch that is not
      // the simple case (a document that does not parse, the same acquisition or line twice, a quarantined document
      // retried) or that fails goes document by document below, exactly as before.
      if (transform === "da-detail:v1" && !rows.some((row) => pendingIds.has(String(row.id)))) {
        const last = rows[rows.length - 1]!.id;
        try {
          const loaded = await db.transaction(async (tx) => {
            if (!(await loadDaDetailBatch({ tx, cpvCatalog, cpvByPrefix, units }, rows))) return false;
            await setCursor(tx as unknown as Db, transform, last);
            return true;
          });
          if (loaded) {
            processed += rows.length;
            cursor = last;
            continue;
          }
        } catch (err) {
          log(`${transform}: batch ${rows[0]!.id}-${last} goes one by one (${errMessage(err)})`);
        }
      }

      for (const row of rows) {
        const ctx: NormalizeCtx = { tx: db, cpvCatalog, cpvByPrefix, units };
        try {
          await db.transaction(async (tx) => {
            await parser.load({ ...ctx, tx }, row.id, row.payload);
            if(pendingIds.has(String(row.id)))await tx.update(quarantine).set({resolvedAt:new Date()}).where(and(eq(quarantine.rawId,row.id),eq(quarantine.retryRequired,true),isNull(quarantine.resolvedAt)));
          });
          processed += 1;
        } catch (err) {
          await db.insert(quarantine).values({
            rawId: row.id,
            endpointVersion: transform,
            zodError: errMessage(err),
            payloadExcerpt: excerpt(row.payload),
          });
          quarantined += 1;
        }
        cursor = row.id;
        await setCursor(db, transform, cursor);
      }
    }

    perTransform.push({ transform, processed, quarantined });
    totalProcessed += processed;
    totalQuarantined += quarantined;
    log(`${transform}: processed ${processed}, quarantined ${quarantined}`);
  }

  // After every transform, so the DAs of a foreign supplier created before the
  // list parser read its VAT number reach one entity before the marts (audit F18).
  const daSupplierVat = opts.only ? [] : await sql.begin((q) => applyDaSupplierVatIdentities(q));
  if (daSupplierVat.length) log(`DA suppliers redirected to their VAT-number entity: ${daSupplierVat.length}`);
  // Same placement: one foreign firm under "UK"/"GB", "HKG"/"HK"… is one supplier in the marts (audit F26).
  const countrySpellings = opts.only ? { redirected: [], skipped: [] } : await sql.begin((q) => applyForeignCountrySpellings(q));
  if (countrySpellings.redirected.length) log(`foreign entities redirected across country-code spellings: ${countrySpellings.redirected.length}`);
  for (const s of countrySpellings.skipped) log(`foreign entities with one id under several country-code spellings left for review (${s.reason}): ${s.ids.join(", ")}`);
  // Same placement: the reviewed key-less duplicates of valid-CUI firms (audit F28).
  const supplierMerges = opts.only ? { redirected: [], skipped: [] } : await sql.begin((q) => applyReviewedSupplierMerges(q));
  if (supplierMerges.redirected.length) log(`reviewed key-less supplier profiles redirected to their valid-CUI firm: ${supplierMerges.redirected.join(", ")}`);
  for (const s of supplierMerges.skipped) log(`reviewed supplier merge ${s.sourceId} -> ${s.targetId} not applied (${s.reason})`);
  // Same placement: the reviewed foreign firms stored once under country RO (audit F26 C(i)).
  const foreignTwinMerges = opts.only ? { redirected: [], skipped: [] } : await sql.begin((q) => applyReviewedForeignTwinMerges(q));
  if (foreignTwinMerges.redirected.length) log(`reviewed foreign firms under country RO redirected to their foreign twin: ${foreignTwinMerges.redirected.join(", ")}`);
  for (const s of foreignTwinMerges.skipped) log(`reviewed foreign twin merge ${s.sourceId} -> ${s.targetId} not applied (${s.reason})`);
  // Before the county steps, which fill only Romanian entities: a valid CUI
  // that ONRC registers under the firm's name makes it Romanian (audit F26).
  const registryCountries = opts.only ? [] : await sql.begin((q) => applyRegistryRomanianCountries(q));
  if (registryCountries.length) log(`country set to RO from an ONRC-corroborated CUI: ${registryCountries.map((c) => `${c.id} (was ${c.previous})`).join(", ")}`);
  // After every transform, so an entity created or rebuilt from the source
  // registrations gets its reviewed name before the marts copy it.
  const reviewedNames = opts.only ? [] : await sql.begin((q) => applyReviewedEntityNames(q));
  if (reviewedNames.length) log(`reviewed entity names applied: ${reviewedNames.join(", ")}`);
  // Same placement: the town halls registered under another institution's or a garbled name (owner, 6 November 2026).
  const townHallNames = opts.only ? [] : await sql.begin((q) => applyReviewedTownHallNames(q));
  if (townHallNames.length) log(`reviewed town hall names applied: ${townHallNames.join(", ")}`);
  // Same placement: the marts and search copy core.entities.county (audit F13).
  const nutsCounties = opts.only ? [] : await sql.begin((q) => applyNutsCounties(q));
  if (nutsCounties.length) log(`county filled from NUTS-3 code: ${nutsCounties.length} entities`);
  // Then the ONRC registered office (suppliers) and strict UAT links (authorities); owner decision F13.
  const registryCounties = opts.only ? { onrc: [], authorityUat: [] } : await sql.begin((q) => applyRegistryCounties(q));
  if (registryCounties.onrc.length) log(`county filled from the ONRC registered office: ${registryCounties.onrc.length} suppliers`);
  if (registryCounties.authorityUat.length) log(`county filled from a strict UAT link: ${registryCounties.authorityUat.length} authorities`);
  // The award list's "estimate" is a copy of the awarded value (audit F22).
  const awardEstimates = opts.only ? 0 : await sql.begin((q) => clearCopiedAwardEstimates(q));
  if (awardEstimates) log(`award estimates copied from the awarded value cleared: ${awardEstimates}`);
  // Last, after every entity redirect: a notice and its catalogue twin are matched by their parties' final ids. A
  // night that loaded many notices (the first one, a rebuild) matches them all; otherwise the last 90 days.
  const awardDocs = perTransform.find((t) => t.transform === DA_AWARD_LIST_VERSION)?.processed ?? 0;
  const daAwardTwins = opts.only && opts.only !== DA_AWARD_LIST_VERSION ? 0
    : await sql.begin((q) => linkDaAwardCatalogTwins(q as unknown as DbSql, opts.rebuild || awardDocs > 1000 ? null
      : new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10)));
  if (daAwardTwins) log(`award notices whose catalogue twin link changed: ${daAwardTwins}`);

  return {
    perTransform,
    processed: totalProcessed,
    quarantined: totalQuarantined,
    reviewedNames: reviewedNames.length,
    nutsCounties: nutsCounties.length,
    onrcCounties: registryCounties.onrc.length,
    authorityUatCounties: registryCounties.authorityUat.length,
    daSupplierVat: daSupplierVat.length,
    foreignCountrySpelling: countrySpellings.redirected.length,
    reviewedSupplierMerges: supplierMerges.redirected.length,
    reviewedForeignTwinMerges: foreignTwinMerges.redirected.length,
    registryCountries: registryCountries.length,
    awardEstimates,
    daAwardTwins,
  };
}

/** Flatten an error + its cause chain (drizzle wraps the real PG error in `.cause`). */
function errMessage(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  let msg = err.message;
  let cause: unknown = (err as { cause?: unknown }).cause;
  while (cause instanceof Error) {
    msg += ` | cause: ${cause.message}`;
    cause = (cause as { cause?: unknown }).cause;
  }
  return msg;
}

/** Keep a small, bounded slice of the payload for quarantine debugging. */
function excerpt(payload: unknown): unknown {
  const s = JSON.stringify(payload);
  return s.length <= 2000 ? payload : { truncated: s.slice(0, 2000) };
}
