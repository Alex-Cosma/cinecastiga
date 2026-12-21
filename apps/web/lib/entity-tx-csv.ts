import { evidenceCsvText } from "./ask/evidence";
import { isConsortium } from "./consortium";
import { awardUrl, daUrl } from "./elicitatie";
import type { DaTx } from "./marts";

/*
 * The entity page's records table as a CSV (UX audit Z5-12, 16 November 2026: „built to be cited”): the selection its
 * funnels show, in its order, with exact values and the official and site links of every row. Excel-safe text cells and
 * a BOM, as Întreabă's exports.
 */

/** The most rows one export carries; the file name says when there were more. */
export const ENTITY_CSV_MAX = 20_000;

/*
 * A row is a record (owner, 15 December 2026): „valoare_ron” is the acquisition's value or the contract's whole value,
 * never one winner's part of it. A contract with several winners says so in three columns of its own:
 *   numar_castigatori         how many winners SEAP publishes
 *   alti_castigatori          the winners beside „partener” (an institution's file) or beside the firm itself (a firm's
 *                             file), separated by „; ”, with „id_alti_castigatori” in the same order
 *   parte_egala_estimata_ron  the contract's value divided equally between its winners: an estimate (SEAP does not
 *                             publish each winner's part), filled only where there are several winners
 * An institution's file holds such a contract once, so a sum of „valoare_ron” over it is the institution's total; a
 * firm's file holds the firm's contracts at their whole value, so its sum is what the firm won alone or with other
 * winners. Values are as recorded, never adjusted for inflation.
 *
 * „in_afara_totalurilor” (owner, 26 November 2026) said „eroare_probabila” on a contract held out of the totals by the
 * value review. Since 21 December 2026 such a contract is not a row of the records table (it is listed under it, in
 * „În afara totalurilor”), so the column stays for the file's shape and is empty: every row of the file is counted.
 * After it (owner, 3 December 2026): „da” on a direct purchase of goods written as packages, without products or prices.
 * „tip” (owner, 17 December 2026): „achizitie_directa_offline” for a direct acquisition made outside the catalogue, known
 * from its award notice; its „data” is the notice's publication day.
 */
export const ENTITY_CSV_HEADER = "data,tip,partener,id_partener,cod_cpv,domeniu_cpv,titlu,valoare_ron,numar_castigatori,alti_castigatori,id_alti_castigatori,parte_egala_estimata_ron,semnale,numar,link_seap,link_site,in_afara_totalurilor,pachet_fara_detalii";

/** `origin`: the site's address as the request reached it, for the rows' own pages. */
export function entityTxCsv(rows: readonly DaTx[], origin: string): string {
  const lines = rows.map((t) => {
    const site = t.src === "da" ? `/achizitii/${t.sicapDaId}` : t.natId ? `/contracte/${t.natId}` : "";
    const seap = t.src === "da" ? daUrl(t.sicapDaId) : t.caNoticeId ? awardUrl(t.caNoticeId) : "";
    const joint = t.src === "contract" && isConsortium(t.nWinners);
    // The record's value: the whole contract's where the row is one winner's share of it.
    const value = t.src === "contract" ? t.contractValueFullExact ?? t.contractValueFull ?? t.closingValueExact ?? t.closingValue ?? "" : t.closingValueExact ?? t.closingValue ?? "";
    return [
      // An offline acquisition (an award notice outside the catalogue; its key is negative, migration 0128): its date is
      // the notice's publication, its number the notice's.
      evidenceCsvText(t.finalizationDate?.slice(0, 10) ?? ""), t.src === "da" ? t.sicapDaId.startsWith("-") ? "achizitie_directa_offline" : "achizitie_directa" : "contract",
      evidenceCsvText(t.partnerName), evidenceCsvText(t.partnerId), evidenceCsvText(t.cpvCode), evidenceCsvText(t.cpvName),
      evidenceCsvText(t.title ?? ""), value, t.nWinners ?? "",
      evidenceCsvText(joint ? t.coWinners.map((m) => m.name).join("; ") : ""), evidenceCsvText(joint ? t.coWinners.map((m) => m.id).join("; ") : ""),
      joint ? t.closingValueExact ?? t.closingValue ?? "" : "",
      evidenceCsvText([...t.daFlags, ...(t.singleBidder ? ["un_ofertant"] : [])].join(" ")), evidenceCsvText(t.daCode?.trim() ?? ""),
      evidenceCsvText(seap), evidenceCsvText(site ? `${origin}${site}` : ""), t.valueHeld ? "eroare_probabila" : "", t.package ? "da" : "",
    ].join(",");
  });
  return "\uFEFF" + [ENTITY_CSV_HEADER, ...lines].join("\r\n") + "\r\n";
}

/** „inregistrari-2146445.csv”, or „inregistrari-2146445-primele-20000-din-31234.csv” when cut. */
export const entityCsvName = (id: string, shown: number, total: number) =>
  total > shown ? `inregistrari-${id}-primele-${shown}-din-${total}.csv` : `inregistrari-${id}.csv`;
