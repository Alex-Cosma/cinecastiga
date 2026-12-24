import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BRIEF_TERMS, GLOSSARY, glossaryEntry, type GlossaryId } from "./glossary";
import { tipLines } from "./tip-text";
import Term from "../components/Term";

describe("beginner glossary", () => {
  it("has a title and a plain one-to-three sentence text for every term", () => {
    for (const [id, entry] of Object.entries(GLOSSARY)) {
      expect(id).toMatch(/^[a-z]+(-[a-z]+)*$/);
      expect(entry.title.length).toBeGreaterThan(2);
      expect(entry.text.trim()).toBe(entry.text);
      expect(entry.text.endsWith(".")).toBe(true);
      const sentences = entry.text.split(/(?<=\.)\s+(?=[A-ZĂÂÎȘȚ„])/).length;
      expect(sentences, id).toBeLessThanOrEqual(3);
    }
  });

  it("adds to the methodology's Pe scurt the guide's three terms it does not explain", () => {
    expect(BRIEF_TERMS).toEqual(["contract-procedura", "valoare-inregistrata", "consortiu"]);
    for (const id of BRIEF_TERMS) expect(glossaryEntry(id)).toBe(GLOSSARY[id]);
  });

  it("keeps the binding product wording: values are not payments, signals are not accusations", () => {
    expect(GLOSSARY["valoare-inregistrata"].text).toContain("nu dovedește că banii au fost plătiți");
    expect(GLOSSARY.semnal.text).toContain("nu o acuzație");
    expect(GLOSSARY.semnal.text).toContain("nu dovedește o ilegalitate");
    expect(GLOSSARY["contract-procedura"].text).toContain("nu garantează că au existat mai mulți ofertanți");
    expect(GLOSSARY["contract-procedura"].text).toContain("de obicei");
    expect(GLOSSARY["valoare-inregistrata"].text).toContain("pornind de la suma din sursă");
  });

  it("names the legal direct-acquisition thresholds and says the totals have no value limit of their own", () => {
    const text = GLOSSARY["achizitie-directa"].text;
    expect(text).toContain("Pentru majoritatea instituțiilor (Legea 98/2016), din 10.09.2022 plafonul este 270.120 lei pentru produse și servicii și 900.400 lei pentru lucrări");
    expect(text).toContain("pragul legal, numit pe site și plafon");
    expect(text).toContain("fără TVA");
    expect(text).toContain("la orice valoare. Una iese doar prin decizie, când suma e greșită în sursă");
    expect(text).not.toContain("2 milioane");
  });

  it("describes the split-purchase example with the real da_split conditions", () => {
    expect(GLOSSARY.semnal.text).toContain("cel puțin 3 achiziții directe ale aceleiași instituții de la aceeași firmă, în același an, cu aceeași clasă CPV și același tip, fiecare sub plafonul ei de achiziție directă, dar care împreună depășesc cel mai mare plafon aplicabil grupului");
  });

  it("defines the change between two years' terms for the trend's tips (plan §4.7, §8)", () => {
    expect(GLOSSARY["firma-noua"].text).toContain("primul an comparat");
    expect(GLOSSARY["nu-mai-apare"].text).toContain("intră întreg în anul atribuirii");
    expect(GLOSSARY["trend-prima-data"].text).toContain("în datele noastre");
    expect(GLOSSARY["trend-prima-data"].text).toContain("Nu e data înființării.");
    expect(GLOSSARY["aceleasi-luni"].text).toContain("ultima lună completă");
  });

  it("says a contract with several winners in the owner's words (15 December 2026)", () => {
    // A record shows the whole contract, a split between firms is an estimate, and several winners are not an association.
    expect(GLOSSARY.consortiu.title).toBe("Contract cu mai mulți câștigători");
    expect(GLOSSARY.consortiu.text).toContain("valoarea întreagă a contractului");
    expect(GLOSSARY.consortiu.text).toContain("SEAP nu publică partea fiecăruia");
    expect(GLOSSARY.consortiu.text).toContain("se împarte egal: o estimare, marcată „estimat”");
    expect(GLOSSARY.consortiu.text).toContain("nu înseamnă mereu o asociere");
    // A firm's own total: two parts, never added up across firms.
    expect(GLOSSARY["in-asociere"].title).toBe("Cu alți câștigători");
    expect(GLOSSARY["in-asociere"].text).toContain("ce a câștigat singură");
    expect(GLOSSARY["in-asociere"].text).toContain("Totalurile firmelor nu se adună între ele");
    // No entry calls such a contract a consortium or an association, or its share by the words left behind.
    for (const [id, entry] of Object.entries(GLOSSARY)) {
      expect(`${entry.title} ${entry.text}`.replace("nu înseamnă mereu o asociere", ""), id).not.toMatch(/consorți|asocier|cote egale|cotă estimată|parte egală/i);
    }
  });

  it("names a firm's first record «Prima dată», never its first appearance or a start date (kit §4, trusa 6)", () => {
    expect(GLOSSARY["prima-data"].title).toBe("Prima dată");
    expect(GLOSSARY["prima-data"].text).toContain("Prima înregistrare a firmei în datele noastre");
    expect(GLOSSARY["prima-data"].text).not.toMatch(/apariți|aprilie 2018|debut|în arhivă/);
  });
});

describe("<Term>", () => {
  const render = (id: GlossaryId, label?: string) => renderToStaticMarkup(createElement(Term, { id }, label));

  it("renders the word as a real button tied to a closed definition from the dictionary", () => {
    const html = render("achizitie-directa", "achiziții directe acceptate");
    expect(html).toMatch(/^<span class="term"><button type="button" class="term-trigger" aria-expanded="false" aria-controls="([^"]+)">achiziții directe acceptate/);
    const controls = /aria-controls="([^"]+)"/.exec(html)![1];
    expect(html).toContain(`<span id="${controls}" class="term-def" role="note" hidden="">`);
    // Each line of the definition in its own span (components/TipText.tsx).
    for (const line of tipLines(GLOSSARY["achizitie-directa"].text)) expect(html).toContain(`<span class="${line.point ? "tip-li" : "tip-p"}">${line.text}</span>`);
    expect(html).toContain("(ce înseamnă)");
    expect(html).not.toMatch(/onmouse|title=/i);
  });

  it("falls back to the glossary title when no label is given", () => {
    expect(render("semnal")).toContain(">Semnal<span class=\"term-mark\"");
  });

  it("explains a caveat built from page data without a glossary entry", () => {
    const html = renderToStaticMarkup(createElement(Term, { tip: true, title: "Plafon", text: "Suma depășește plafonul." }));
    expect(html).toContain("aria-label=\"Plafon: ce înseamnă\"");
    expect(html).toContain("<b class=\"term-def-t\">Plafon</b>Suma depășește plafonul.");
  });
});
