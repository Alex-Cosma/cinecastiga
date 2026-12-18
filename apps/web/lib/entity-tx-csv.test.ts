import { describe, expect, it } from "vitest";
import { entityCsvName, entityTxCsv } from "./entity-tx-csv";
import type { DaTx } from "./marts";

const row = (over: Partial<DaTx>): DaTx => ({
  src: "da", sicapDaId: "114737259", daCode: "DA123", partnerId: "10", partnerName: "=FIRMA", county: null, cpvCode: "33141110-4",
  cpvName: "Pansamente", estimatedValueRon: null, closingValue: 2430, closingValueExact: "2430.10", finalizationDate: "2021-06-04",
  daFlags: ["da_round"], procedureType: null, caNoticeId: null, singleBidder: null, natId: null, valueSuspect: false, nWinners: null,
  contractValueFull: null, coWinners: [], title: "Comprese sterile", ...over,
});

describe("the entity table's CSV", () => {
  it("writes every row with its exact value, its signals and both links, Excel-safe", () => {
    const csv = entityTxCsv([row({}), row({ src: "contract", sicapDaId: "9", natId: "107767548", caNoticeId: "215", title: null, daFlags: [], singleBidder: true, nWinners: 1, closingValueExact: "7290.30", contractValueFull: 7290.3, contractValueFullExact: "7290.30" })], "https://cinecastiga.ro");
    const [header, da, contract] = csv.replace("\uFEFF", "").trim().split("\r\n");
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(header).toBe("data,tip,partener,id_partener,cod_cpv,domeniu_cpv,titlu,valoare_ron,numar_castigatori,alti_castigatori,id_alti_castigatori,parte_egala_estimata_ron,semnale,numar,link_seap,link_site,in_afara_totalurilor,pachet_fara_detalii");
    expect(da!.endsWith(",")).toBe(true);
    expect(da).toContain('"2021-06-04",achizitie_directa,"\'=FIRMA","10"');
    expect(da).toContain(',"Comprese sterile",2430.10,,"","",,"da_round","DA123"');
    expect(da).toContain('"https://cinecastiga.ro/achizitii/114737259"');
    // One winner: the value is the contract's, and nothing is an estimate.
    expect(contract).toContain(',7290.30,1,"","",,"un_ofertant"');
    expect(contract).toContain('"https://cinecastiga.ro/contracte/107767548"');
  });
  it("gives a contract with several winners its whole value, the other winners and the estimated equal share apart (owner, 15 December 2026)", () => {
    const csv = entityTxCsv([row({ src: "contract", sicapDaId: "9", natId: "107767548", caNoticeId: "215", title: null, daFlags: [], nWinners: 3,
      closingValue: 2430.1, closingValueExact: "2430.10", contractValueFull: 7290.3, contractValueFullExact: "7290.30",
      coWinners: [{ id: "21", name: "ALFA SRL" }, { id: "22", name: 'BETA "CONSTRUCT" SA' }] })], "https://cinecastiga.ro");
    const header = csv.replace("\uFEFF", "").split("\r\n")[0]!.split(",");
    const line = csv.trim().split("\r\n")[1]!;
    expect(line).toContain(',7290.30,3,"ALFA SRL; BETA ""CONSTRUCT"" SA","21; 22",2430.10,');
    expect(header.indexOf("valoare_ron")).toBe(7);
    expect(header.slice(8, 12)).toEqual(["numar_castigatori", "alti_castigatori", "id_alti_castigatori", "parte_egala_estimata_ron"]);
    // The share is never the row's value.
    expect(line).not.toContain('"",2430.10,3');
  });
  it("marks a contract held out of the totals, so a sum over the file can leave it out (owner, 26 November 2026)", () => {
    const csv = entityTxCsv([row({ src: "contract", sicapDaId: "9", natId: "1638720", caNoticeId: "441920", valueHeld: true })], "https://cinecastiga.ro");
    expect(csv.trim().split("\r\n")[1]!.endsWith(',"https://cinecastiga.ro/contracte/1638720",eroare_probabila,')).toBe(true);
  });
  it("marks a direct purchase of goods written as packages (owner, 3 December 2026)", () => {
    const csv = entityTxCsv([row({ package: true }), row({})], "https://cinecastiga.ro");
    const [, packaged, plain] = csv.trim().split("\r\n");
    expect(packaged!.endsWith('"https://cinecastiga.ro/achizitii/114737259",,da')).toBe(true);
    expect(plain!.endsWith('"https://cinecastiga.ro/achizitii/114737259",,')).toBe(true);
  });
  it("types an offline acquisition and links its award notice (owner, 17 December 2026)", () => {
    const csv = entityTxCsv([row({ sicapDaId: "-101718070", daCode: "DAN1" })], "https://cinecastiga.ro");
    const [, line] = csv.trim().split("\r\n");
    expect(line).toContain(",achizitie_directa_offline,");
    expect(line).toContain('"https://e-licitatie.ro/pub/direct-acquisition/award-notice/view/101718070","https://cinecastiga.ro/achizitii/-101718070"');
  });

  it("names the file, and says when it was cut", () => {
    expect(entityCsvName("2146445", 120, 120)).toBe("inregistrari-2146445.csv");
    expect(entityCsvName("2146445", 20000, 31234)).toBe("inregistrari-2146445-primele-20000-din-31234.csv");
  });
});
