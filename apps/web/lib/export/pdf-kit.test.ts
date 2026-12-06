import { beforeAll, describe, expect, it } from "vitest";
import { fit, font, Layout, PAGE, registerExportFonts, render, table, textWidth, wrap, type Column } from "./pdf-kit";

const TEXT = font("text", 9, 400);
beforeAll(() => registerExportFonts());

describe("the export's page engine", () => {
  it("measures with the site's fonts: Romanian letters have a width, and a heavier weight is wider", () => {
    expect(textWidth("ș ț ă î â", TEXT)).toBeGreaterThan(10);
    expect(textWidth("Furnizori, după valoare", font("text", 9, 700))).toBeGreaterThan(textWidth("Furnizori, după valoare", TEXT));
  });
  it("cuts a text that does not fit and leaves one that does", () => {
    const long = "Servicii de reparare şi de întreţinere a echipamentului de securitate";
    expect(fit("Papetărie", TEXT, 200)).toBe("Papetărie");
    const cut = fit(long, TEXT, 120);
    expect(cut.endsWith("…")).toBe(true);
    expect(textWidth(cut, TEXT)).toBeLessThanOrEqual(120);
    expect(long.startsWith(cut.slice(0, -1))).toBe(true);
  });
  it("wraps at spaces and cuts the last allowed line", () => {
    const text = "Lucrări de construcţii de tuneluri pentru pietoni și de linii electrice";
    const lines = wrap(text, TEXT, 110);
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.join(" ")).toBe(text);
    for (const line of lines) expect(textWidth(line, TEXT)).toBeLessThanOrEqual(110);
    const two = wrap(text, TEXT, 110, 2);
    expect(two).toHaveLength(2);
    expect(two[1]!.endsWith("…")).toBe(true);
  });
  it("continues a table on new pages with its head, and never draws under the foot", () => {
    const l = new Layout();
    const columns: Column<number>[] = [{ label: "Nr.", width: 60, text: (n) => String(n) }, { label: "Valoare", width: l.width - 60, align: "right", text: (n) => `${n} lei` }];
    table(l, columns, Array.from({ length: 120 }, (_, i) => i + 1));
    expect(l.pages.length).toBeGreaterThan(2);
    expect(l.y).toBeLessThanOrEqual(PAGE.h - PAGE.bottom);
    // Every page draws the head's two labels again.
    const texts = (page: number) => { const seen: string[] = []; const ctx = new Proxy({}, { get: (_t, k) => k === "fillText" ? (s: string) => seen.push(s) : () => {}, set: () => true }); for (const d of l.pages[page]!) d(ctx as never); return seen; };
    for (let p = 0; p < l.pages.length; p++) expect(texts(p).slice(0, 2)).toEqual(["NR.", "VALOARE"]);
    expect(texts(0)).toContain("1 lei");
    expect(texts(l.pages.length - 1)).toContain("120 lei");
  });
  it("writes a PDF whose pages know their number", () => {
    const l = new Layout();
    l.paragraph("Prima pagină.", TEXT, "#000");
    l.newPage();
    l.paragraph("A doua pagină.", TEXT, "#000");
    const seen: string[] = [];
    const pdf = render(l, (_ctx, page, pages) => { seen.push(`${page}/${pages}`); }, { title: "Probă" });
    expect(seen).toEqual(["1/2", "2/2"]);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(1000);
  });
});
