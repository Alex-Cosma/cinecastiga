import { describe, expect, it } from "vitest";
import { exportFilename, exportHref, periodLabel, readExportOptions } from "./options";

const now = new Date("2026-12-06T10:00:00Z");
const read = (query: string) => { const p = new URLSearchParams(query); return readExportOptions((k) => p.get(k), now); };

describe("the entity export's choices", () => {
  it("exports the summary and the partners, 25 rows, all years, by value, when nothing is asked", () => {
    expect(read("")).toEqual({ sections: ["rezumat", "parteneri"], rows: 25, allRows: false, from: null, to: null, order: "valoare" });
  });
  it("keeps the sections in the document's order and drops what it does not know", () => {
    expect(read("cu=semnale,ceva,inregistrari,rezumat").sections).toEqual(["rezumat", "inregistrari", "semnale"]);
    expect(read("cu=ceva").sections).toEqual(["rezumat", "parteneri"]);
  });
  it("caps „toate” and falls back on an unknown number of rows", () => {
    expect(read("randuri=toate")).toMatchObject({ rows: 1000, allRows: true });
    expect(read("randuri=50").rows).toBe(50);
    expect(read("randuri=999999").rows).toBe(25);
  });
  it("reads a period, turns it the right way round and refuses years outside the archive", () => {
    expect(read("din=2025&pana=2021")).toMatchObject({ from: 2021, to: 2025 });
    expect(read("din=1990&pana=2031")).toMatchObject({ from: null, to: null });
    expect(read("din=2024")).toMatchObject({ from: 2024, to: null });
  });
  it("writes an address with only what differs from the default, and reads it back", () => {
    expect(exportHref("2146501", "autoritate", { sections: ["rezumat", "parteneri"], rows: 25, from: null, to: null, order: "valoare" })).toBe("/api/entity-export?id=2146501&rol=autoritate");
    const href = exportHref("2146501", "autoritate", { sections: ["parteneri", "inregistrari"], rows: "toate", from: 2021, to: 2025, order: "data" });
    expect(href).toBe("/api/entity-export?id=2146501&rol=autoritate&cu=parteneri,inregistrari&randuri=toate&din=2021&pana=2025&ordine=data");
    expect(read(href.split("?")[1]!)).toEqual({ sections: ["parteneri", "inregistrari"], rows: 1000, allRows: true, from: 2021, to: 2025, order: "data" });
  });
  it("names the period and the file", () => {
    expect([periodLabel(null, null), periodLabel(2025, 2025), periodLabel(2021, 2025), periodLabel(2021, null), periodLabel(null, 2025)])
      .toEqual(["toți anii", "2025", "2021–2025", "din 2021", "până în 2025"]);
    expect(exportFilename("Primăria Municipiului Târgu Jiu", null, null)).toBe("cinecastiga-primaria-municipiului-targu-jiu.pdf");
    expect(exportFilename("S.C. „Ș & Ț” S.R.L.", 2021, 2025)).toBe("cinecastiga-s-c-s-t-s-r-l-2021-2025.pdf");
    expect(exportFilename("…", 2024, null)).toBe("cinecastiga-entitate-2024.pdf");
  });
});
