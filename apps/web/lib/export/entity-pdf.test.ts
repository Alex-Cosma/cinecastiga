import { describe, expect, it } from "vitest";
import { buildEntityPdf } from "./entity-pdf";
import type { EntityExportData } from "./entity-data";
import { readExportOptions } from "./options";

const options = (query: string) => { const p = new URLSearchParams(query); return readExportOptions((k) => p.get(k), new Date("2026-12-06T10:00:00Z")); };
const data = (over: Partial<EntityExportData> = {}): EntityExportData => ({
  id: "9100000001", name: "PRIMARIA ORASULUI DE PROBA", cui: "1234567", county: "Gorj", role: "authority",
  summary: { nDa: 40, nCt: 4, nContracts: 4, value: 5_500_000, valueDa: 500_000, valueCt: 5_000_000, partners: 30, alone: 3_500_000, joint: 2_000_000, nJoint: 1 },
  years: [2024, 2025, 2026].map((year) => ({ year, nDa: 10, valueDa: "150000.5", nCt: 2, valueCt: "1500000" })),
  partners: Array.from({ length: 30 }, (_, i) => ({ id: String(i + 1), name: `FURNIZOR DE PROBĂ ${i + 1} SRL`, n: 30 - i, value: 1_000_000 / (i + 1), share: 0.2 / (i + 1), joint: 0, estimated: i % 5 === 0 })),
  records: Array.from({ length: 30 }, (_, i) => ({ date: `2026-0${1 + (i % 9)}-15`, src: i % 4 ? "da" as const : "contract" as const, partner: `FURNIZOR DE PROBĂ ${i + 1} SRL`,
    object: "Servicii de reparare şi de întreţinere a echipamentului", procedure: "Licitatie deschisa", value: 99_000 - i, nWinners: i % 8 ? 1 : 3, others: i % 8 ? [] : ["FIRMA DE PROBĂ B SRL", "FIRMA DE PROBĂ C SA"] })),
  outside: { total: 2, rows: [{ date: "2026-09-02", title: "Acord Cadru", partner: "FURNIZOR DE PROBĂ 1 SRL", nPartners: 1, kind: "contract_framework", value: 760983 },
    { date: null, title: null, partner: "FURNIZOR DE PROBĂ 2 SRL", nPartners: 4, kind: "framework", value: 500 }] },
  signals: [{ label: "Adunate, trec de plafon", short: "Mai multe achiziții mici de la aceeași firmă, pentru același fel de lucru, în același an." }],
  ...over,
});
const pages = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length;

describe("an entity's export", () => {
  it("writes a PDF for the default choices and a longer one when every part is asked", () => {
    const short = buildEntityPdf(data(), options(""));
    expect(short.subarray(0, 5).toString()).toBe("%PDF-");
    const whole = buildEntityPdf(data(), options("cu=rezumat,parteneri,inregistrari,afara,semnale&randuri=50"));
    expect(pages(whole)).toBeGreaterThan(pages(short));
  });
  it("stands with nothing to show: no record in the period, no years, no partners", () => {
    const empty = buildEntityPdf(data({ summary: { nDa: 0, nCt: 0, nContracts: 0, value: 0, valueDa: 0, valueCt: 0, partners: 0, alone: 0, joint: 0, nJoint: 0 }, years: [], partners: [], records: [], outside: { rows: [], total: 0 }, signals: [] }),
      options("cu=rezumat,parteneri,inregistrari,afara,semnale&din=2010&pana=2011"));
    expect(pages(empty)).toBe(1);
  });
  it("gives a firm its two facts: a line under the figures, a third key in the years, no part of a total", () => {
    const firm = data({ role: "supplier", name: "FIRMA DE PROBĂ SA",
      summary: { nDa: 40, nCt: 5, nContracts: 5, value: 9_500_000, valueDa: 500_000, valueCt: 9_000_000, partners: 30, alone: 3_500_000, joint: 6_000_000, nJoint: 2 },
      years: [2024, 2025, 2026].map((year) => ({ year, nDa: 10, valueDa: "150000.5", nCt: 2, valueCt: "1500000", nJoint: 1, jointPart: "500000", jointFull: "2000000" })),
      partners: Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1), name: `PRIMĂRIA DE PROBĂ ${i + 1}`, n: 12 - i, value: 2_000_000 / (i + 1), share: 0, joint: i % 2 ? 0 : 1_500_000 / (i + 1), estimated: false })) });
    const alone = data({ ...firm, summary: { ...firm.summary, value: 3_500_000, joint: 0, nJoint: 0 }, years: firm.years.map((y) => ({ ...y, jointPart: "0", jointFull: "0", nJoint: 0 })), partners: firm.partners.map((p) => ({ ...p, joint: 0 })) });
    const query = "cu=rezumat,parteneri,inregistrari";
    // The two facts and the third key take room the firm that always won alone does not need.
    expect(buildEntityPdf(firm, options(query)).length).toBeGreaterThan(buildEntityPdf(alone, options(query)).length);
  });
  it("carries the document's facts in its metadata, never a person", () => {
    const pdf = buildEntityPdf(data(), options("din=2025")).toString("latin1");
    expect(pdf).toContain("cinecastiga.ro");
    expect(pdf).not.toMatch(/administrator/i);
  });
});
