import { describe, expect, it } from "vitest";
import { noted } from "./csv-note";
import { unknownSeatWords, type NetworkData } from "../../lib/ask/network-shared";
import type { SankeyData } from "../../lib/ask/sankey-shared";
import type { AskSpec } from "../../lib/ask/spec";
import { decodeSpec } from "../../lib/ask/permalink";
import { answerCsv } from "./answer-csv";
import { appliedAfterNetwork, appliedAfterSankeyShown, sankeyDeeperSpec, threadHref } from "./answer-state";
import { networkButtons, networkEmpty, networkPage, networkRowView, networkSummary, networkWatch, networkWatchNote, orderedRows, rowFacts, yearBand, yearsWords } from "./network-answer";
import { flowGeometry, partnerDomainsWords, sankeySuggestion, sankeyView, shownOptions } from "./sankey-answer";
import { patchDraft } from "./builder/view";
import { answerListGroup, listGroupHeader } from "./drawer-group";
import type { BlockData } from "../../lib/ask/compile";
import { ESTIMATED_SHARES_TIP, WITH_OTHERS_TIP } from "../../lib/consortium";

/*
 * F4, the relations' answers as words (network-answer.ts, sankey-answer.ts):
 * the network's buttons, rows, orders, rest and empty groups; the flow's
 * folding at 6 · 10 · 15, its rests, suggestion and geometry; the strip's
 * changes on the applied question and the draft; the shown CSV.
 */

const row = (entityId: string, value: number, count = 1, joint = 0) => ({ entityId, value, count, joint });
const partner = (entityId: string, name: string, first: number, last: number, years: number[], extra: Partial<NetworkData["partners"][string]> = {}) =>
  ({ entityId, name, county: "Buzau", employees: 12, first, last, years, signals: [], firmShare: null, ...extra });
const list = (rows: ReturnType<typeof row>[], partners = rows.length) =>
  ({ partners, value: rows.reduce((t, r) => t + r.value, 0), count: rows.reduce((t, r) => t + r.count, 0), oneOff: rows.filter((r) => r.count === 1).length, joint: rows.reduce((t, r) => t + r.joint, 0), rows });
const NETWORK: NetworkData = {
  block: "network", focal: { entityId: "1", name: "MUNICIPIUL BUZAU", role: "authority" }, since: 2025, complete: 2025, list: "all",
  lists: {
    all: { ...list([row("10", 332_540_727, 14), row("11", 146_131_789, 2, 146_131_789), row("12", 51_111_529, 58), row("13", 900)], 282), value: 1_570_558_148 },
    new: list([row("11", 146_131_789, 2, 146_131_789)], 28),
    continuing: list([row("10", 332_540_727, 14), row("12", 51_111_529, 58)], 37),
    gone: list([], 0),
  },
  partners: {
    10: partner("10", "RER SUD", 2019, 2025, [2019, 2020, 2021, 2022, 2023, 2024, 2025], { employees: 388, firmShare: 0.654 }),
    11: partner("11", "CONCELEX", 2025, 2025, [2025], { county: "Bucuresti", employees: 910 }),
    12: partner("12", "URBAN SCOPE", 2018, 2026, [2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026], { signals: ["da_split", "net_shared_admin"] }),
    13: partner("13", "KARSAN", 2024, 2024, [2024], { county: "Străinătate", employees: null }),
  },
  lastNew: 2023, streams: { da: { value: 81_803_975, count: 782 }, contracts: { value: 1_488_754_172, count: 201 } },
};
const spec: AskSpec = { block: "network", dim: "authority", measure: "value", filters: { authorityId: 1, authorityName: "MUNICIPIUL BUZAU" } };

describe("the network's answer (final network §3.1, §3.5, §3.7, §4)", () => {
  it("has four buttons with their partners and sums, an empty group disabled with its reason", () => {
    expect(networkButtons(NETWORK).map((b) => [b.value, b.name, b.count, b.disabled ?? null])).toEqual([
      ["all", "Toți", "282 · 1,6 mld.", null], ["new", "Noi", "28 · 146,1 mil.", null], ["continuing", "Continuă", "37 · 383,7 mil.", null],
      ["gone", "Nu mai apar", "0 · 0 lei", "Toți partenerii au înregistrări și din 2025."],
    ]);
    expect(networkEmpty({ ...NETWORK, lists: { ...NETWORK.lists, new: list([], 0) } }, "new")).toBe("Niciun furnizor nou din 2025. Cel mai recent nou: 2023.");
  });

  it("heads the records of a group, of „Cu semnale” and of a ranking's band with both figures (S4 review, plan §6.3)", () => {
    const group = (list?: "new", signals = false) => answerListGroup(NETWORK, { ...spec, network: { ...(list ? { partners: list, since: 2025 } : {}), ...(signals ? { signals } : {}) } });
    expect(group()).toBeNull();
    expect(listGroupHeader(group("new")!, "146131789")).toBe("Grupa „Noi din 2025”: 28 de firme · 146,1 mil. lei din 1,6 mld. lei");
    expect(listGroupHeader(group(undefined, true)!, "900")).toBe("„Cu semnale”: 282 de firme · 900 lei");
    const ranking = { block: "table", rows: [], totals: { value: 102e9, count: 900_000, entities: 41_000 }, group: { value: 8.1e9, count: 52_000, entities: 412 } } as unknown as BlockData;
    const firms: AskSpec = { block: "table", dim: "supplier", measure: "value", filters: { minEmployees: 1, maxEmployees: 9 } };
    expect(listGroupHeader(answerListGroup(ranking, firms)!, "8100000000")).toBe("Înregistrările celor 412 firme din listă · 8,1 mld. lei din 102 mld. lei");
    expect(answerListGroup(ranking, { ...firms, dim: "authority" })).toBeNull();
  });

  it("keeps a bounded answer's groups and bands waiting on its whole relation („Toți” on one channel or in a period)", () => {
    const bounded: NetworkData = { ...NETWORK, relation: "pending", lists: { ...NETWORK.lists, new: list([], 0), continuing: list([], 0), gone: list([], 0) } };
    expect(networkButtons(bounded, "loading").map((b) => [b.value, b.count, b.disabled ?? null])).toEqual([
      ["all", "282 · 1,6 mld.", null], ["new", "…", "Se calculează pe toată relația."], ["continuing", "…", "Se calculează pe toată relația."], ["gone", "…", "Se calculează pe toată relația."],
    ]);
    expect(networkButtons(bounded, "failed")[1]).toMatchObject({ count: "—", disabled: "Nu au putut fi calculate acum." });
    const view = networkRowView(bounded.lists.all.rows[0]!, bounded, "all", 2025);
    expect([view.band, view.yearsText, view.bandLabel, view.value]).toEqual([[], "", "", "332.540.727 lei"]);
  });

  it("orders the rows it holds by value, records or years, and folds the rest", () => {
    expect(orderedRows(NETWORK, "all", "count").map((r) => r.entityId)).toEqual(["12", "10", "11", "13"]);
    expect(orderedRows(NETWORK, "all", "years").map((r) => r.entityId)).toEqual(["12", "10", "11", "13"]);
    const page = networkPage(NETWORK, { network: { show: 10 } }, "all");
    // The rest's share of the value is the summary's complement („primii 4 au 33,7%”): not said twice (owner, 17 November 2026).
    expect([page.shown, page.held, page.more, page.rest]).toEqual([4, 4, null, "alți 278 de parteneri"]);
    // An old link shows 14; „Arată încă” adds rows the answer holds.
    expect(networkPage(NETWORK, {}, "continuing", 0).rows.map((r) => r.entityId)).toEqual(["10", "12"]);
  });

  it("draws a row with its place, its facts, its share and its band of years", () => {
    const view = networkRowView(NETWORK.lists.all.rows[2]!, NETWORK, "all", 2026);
    expect([view.name, view.place, view.facts.map((f) => [f.text, f.tone ?? "neutral"]), view.share, view.records, view.yearsText]).toEqual([
      "URBAN SCOPE", "Buzău · 12 angajați", [["adunate, trec de plafon +1", "signal"]], "3,3% din total", "58 de înregistrări", "≤2018–2026 · 9 ani",
    ]);
    expect(view.band.map((c) => `${c.label}${c.on ? "+" : "-"}${c.partial ? "~" : ""}${c.gap ? "|" : ""}`).join(" "))
      .toBe("≤2018+ 2019+ 2020+ 2021+ 2022+ 2023+ 2024+ 2025+| 2026+~");
    expect(view.scope).toEqual({ role: "supplier", entityIds: ["12"] });
    // Around an institution a firm's value that holds equal shares of contracts with several winners is an estimate, said on its row.
    expect(rowFacts(NETWORK.lists.all.rows[1]!, NETWORK.partners["11"]!).map((f) => [f.text, f.tip])).toEqual([["estimat", ESTIMATED_SHARES_TIP]]);
    expect(rowFacts(NETWORK.lists.all.rows[0]!, NETWORK.partners["10"]!).map((f) => f.text)).toEqual(["65,4% din ce a câștigat firma"]);
    // The estimate is never the fact left out: a signal, the mark and the firm's share all show.
    expect(rowFacts(row("12", 100, 2, 1), { ...NETWORK.partners["12"]!, firmShare: 0.7 }).map((f) => f.text)).toEqual(["adunate, trec de plafon +1", "estimat", "70,0% din ce a câștigat firma"]);
    expect(networkRowView(NETWORK.lists.all.rows[3]!, NETWORK, "all", 2026).place).toBe("Străinătate");
    expect([yearsWords(NETWORK.partners["11"]!, "new"), yearsWords(NETWORK.partners["13"]!, "gone")]).toEqual(["2025 · nou", "ultima: 2024"]);
    expect(yearBand({ years: [] }, NETWORK, 2025).every((c) => !c.on)).toBe(true);
  });

  it("reads a firm in the centre as its own numbers: the part won with other winners, in the words of the firm's page", () => {
    // The firm's records at each institution, each contract at its whole value: `joint` is what it won there with other winners.
    const all = list([row("20", 1000, 4, 775), row("21", 500, 1, 500), row("22", 200, 3)], 40);
    const own: NetworkData = { ...NETWORK, own: true, focal: { entityId: "9", name: "CONSTRUCTII SA", role: "supplier" }, lists: { ...NETWORK.lists, all },
      partners: { 20: partner("20", "CNI", 2019, 2025, [2019, 2025]), 21: partner("21", "SECTOR 4", 2025, 2025, [2025]), 22: partner("22", "MUNICIPIUL IASI", 2024, 2025, [2024, 2025]) } };
    const facts = (id: string) => networkRowView(all.rows.find((r) => r.entityId === id)!, own, "all", 2026).facts.map((f) => [f.text, f.tip]);
    expect(facts("20")).toEqual([["77,5% cu alți câștigători", WITH_OTHERS_TIP]]);
    expect(facts("21")).toEqual([["cu alți câștigători", WITH_OTHERS_TIP]]);
    expect(facts("22")).toEqual([]);
    expect(networkSummary(all, 1700, 3, true)).toMatchObject({ parts: ["primii 3 au 100,0% din valoare"], joint: "75,0% cu alți câștigători" });
    // An institution's list, an answer stored before: sums of shares, no part of a firm's own total to name.
    expect(networkSummary(all, 1700, 3).joint).toBeNull();
    expect(networkSummary(list([row("22", 200, 3)]), 200, 1, true).joint).toBeNull();
    // Drawn adjusted, the tags are still decided on the source's reading of the same list.
    const adjusted: NetworkData = { ...own, lists: { ...own.lists, all: list([row("20", 1300, 4, 1100), row("21", 600, 1, 600), row("22", 250, 3)], 40) } };
    expect(networkRowView(adjusted.lists.all.rows[0]!, adjusted, "all", 2026, own).facts.map((f) => f.text)).toEqual(["77,5% cu alți câștigători"]);
    const csv = answerCsv(own, { block: "network", dim: "supplier", measure: "value", filters: { supplierId: 9, supplierName: "CONSTRUCTII SA" } }, "Cu cine lucrează?").text.trim().split("\r\n").map(noted);
    expect(csv[0]!.replace(/^\uFEFF/, "")).toBe("partener,judet,valoare_lei,inregistrari,grupa,primul_an,ultimul_an,ani,procent_din_total,cu_alti_castigatori_lei,pondere_in_castigurile_firmei,semnale");
    expect(csv[1]).toContain(",58.82,775,,");
  });

  it("switches group, order and year on the applied question; the draft gets the same", () => {
    const period: AskSpec = { ...spec, filters: { ...spec.filters, yearFrom: 2023, yearTo: 2024 }, network: { show: 15 } };
    const group = appliedAfterNetwork(period, { list: "new" }, 2023);
    expect(group).toEqual({ spec: { ...spec, network: { show: 15, partners: "new", since: 2023 } }, dropPeriod: true });
    expect(appliedAfterNetwork(group.spec, { order: "count" }, 2023).spec.network).toEqual({ show: 15, partners: "new", since: 2023, order: "count" });
    expect(appliedAfterNetwork({ ...group.spec, network: { ...group.spec.network, order: "count" } }, { order: "value" }, 2023).spec.network).toEqual({ show: 15, partners: "new", since: 2023 });
    expect(appliedAfterNetwork(group.spec, { since: 2021 }, 2023).spec.network?.since).toBe(2021);
    const draft = patchDraft(period as never, { path: "network", value: "new", network: group.spec.network!, dropPeriod: true });
    expect([draft.filters.yearFrom, draft.network]).toEqual([undefined, { show: 15, partners: "new", since: 2023 }]);
  });

  it("exports the rows on screen with their group, years, share, association and signals", () => {
    const { text, filename } = answerCsv(NETWORK, { ...spec, network: { partners: "continuing", since: 2025 } }, "Cu cine a continuat să lucreze MUNICIPIUL BUZAU din 2025?");
    const lines = text.trim().split("\r\n").map(noted);
    expect(lines[0]).toBe("partener,judet,valoare_lei,inregistrari,grupa,primul_an,ultimul_an,ani,procent_din_total,parti_estimate_lei,pondere_in_castigurile_firmei,semnale");
    expect(lines.slice(1)).toEqual([
      `"RER SUD","Buzău",332540727,14,"Continuă din 2025",2019,2025,"2019 2020 2021 2022 2023 2024 2025",86.68,0,65.4,""`,
      `"URBAN SCOPE","Buzău",51111529,58,"Continuă din 2025",2018,2026,"2018 2019 2020 2021 2022 2023 2024 2025 2026",13.32,0,,"adunate, trec de plafon; reprezentant comun"`,
    ]);
    expect(filename).toMatch(/\.csv$/);
    // With the strip's group (AskPanel's band): one „grupa” column, the file named after the group (S4 tests: it was twice).
    const banded = answerCsv(NETWORK, { ...spec, network: { partners: "continuing", since: 2025 } }, "Cu cine a continuat?", { stream: "all", group: "Continuă din 2025", groupFile: "continua" });
    const head = banded.text.trim().split("\r\n")[0]!.split(",");
    expect(head.filter((name) => name === "grupa")).toHaveLength(1);
    // The strip's column, then the caveat column, last (the rows carry signals).
    expect(head.slice(-2)).toEqual(["canal", "nota"]);
    expect(banded.filename).toBe("cu-cine-a-continuat-toate-continua.csv");
  });

  it("says how many firms the seat cannot place (final network §3.4)", () => {
    expect(unknownSeatWords(19)).toBe("19 firme fără sediu cunoscut nu intră în răspuns.");
    expect(unknownSeatWords(1)).toBe("1 firmă fără sediu cunoscut nu intră în răspuns.");
    expect(unknownSeatWords(20)).toBe("20 de firme fără sediu cunoscut nu intră în răspuns.");
  });

  it("offers „Urmărește grupa” on a group, which fixes its partners at activation (F4n-members-watch)", () => {
    const group = (partners: "new" | "continuing" | "gone") => ({ network: { partners, since: 2025 } });
    expect(networkWatch(NETWORK, group("new"))).toEqual({ label: "Urmărește grupa", blocked: null });
    expect(networkWatch(NETWORK, group("gone"))).toEqual({ label: "Urmărește grupa", blocked: "Grupa nu are niciun membru în această selecție." });
    // „Toți” is the plain live watch; the bounded answer waits for its whole relation.
    expect(networkWatch(NETWORK, {})).toBeNull();
    expect(networkWatch({ ...NETWORK, relation: "pending" }, group("new"))).toBeNull();
    const spec = { block: "network", filters: { authorityId: 1, authorityName: "MUNICIPIUL BUZAU" }, ...group("new") } as Pick<AskSpec, "block" | "filters" | "network">;
    expect(networkWatchNote(spec)).toBe("Firmele grupei „Noi din 2025” se fixează la activare; cele care intră sau ies din grupă apar doar ca notă.");
    expect(networkWatchNote({ ...spec, filters: { supplierId: 3 } })).toMatch(/^Instituțiile grupei/);
    expect(networkWatchNote({ ...spec, network: { since: 2025 } })).toBeNull();
  });
});

const flowPartner = (entityId: string, value: number, extra = {}) => ({ entityId, name: `Firma ${entityId}`, value, count: 1, domains: 1, joint: 0, ...extra });
const SANKEY: SankeyData = {
  block: "sankey", focal: { entityId: "1", name: "MUNICIPIUL BUZAU", role: "authority" },
  partners: Array.from({ length: 15 }, (_, i) => flowPartner(String(100 + i), 1000 - i * 10)).map((p, i) => i === 1 ? { ...p, with: ["Gama SRL", "Delta SRL", "Epsilon SRL"], withMore: 4, joint: 990 } : p),
  domains: [{ code: "45", name: "Lucrări de construcţii", value: 9000, count: 9, partners: 9 }, { code: "90", name: null, value: 4000, count: 4, partners: 4 }],
  flows: [
    ...Array.from({ length: 15 }, (_, i) => ({ partnerId: String(100 + i), partner: `Firma ${100 + i}`, categoryCode: i % 2 ? "90" : "45", category: null, value: 1000 - i * 10, count: 1 })),
    { partnerId: "_alt", partner: "alți parteneri", categoryCode: "_alt", category: "alte domenii", value: 2000, count: 30 },
  ],
  totals: { value: 16950, count: 45, partners: 40, domains: 9 }, stemLen: 2, joint: 990,
};

describe("the flow's answer (final sankey §3.2–§3.4, §3.10)", () => {
  it("folds the partners past „Arată” into one dotted node and the domains past five into another", () => {
    const six = sankeyView(SANKEY, {});
    expect(six.partners.map((p) => p.id)).toEqual(["100", "101", "102", "103", "104", "105", "_alt"]);
    expect(six.partners.at(-1)).toMatchObject({ rest: true, name: "alte 34 de firme", value: 16950 - 5850, scope: { role: "supplier", excludeEntityIds: ["100", "101", "102", "103", "104", "105"] } });
    expect(six.domains.map((d) => [d.id, d.name, d.rest])).toEqual([["45", "Construcții", false], ["90", "Salubritate, mediu", false], ["_alt", "alte 7 domenii", true]]);
    expect(six.links.find((l) => l.partner === "_alt" && l.domain === "45")?.value).toBe(940 + 920 + 900 + 880 + 860);
    expect(sankeyView(SANKEY, { sankey: { shown: 15 } }).partners).toHaveLength(16);
    // An institution's firms: a value that holds equal shares is an estimate, with the firms the contracts are shared with (as a record names them).
    expect([six.partners[1]!.joint, six.partners[1]!.estimated, six.partners[0]!.estimated]).toEqual(["cu Delta SRL și încă 6", true, undefined]); // named in the order of their names (lib/consortium.ts)
    expect(sankeyView({ ...SANKEY, partners: SANKEY.partners.map((p, i) => i === 1 ? { ...p, with: ["Gama SRL", "Delta SRL"], withMore: 0 } : p) }, {}).partners[1]!.joint).toBe("cu Delta SRL și Gama SRL");
    expect(six.partners[1]!.jointNames).toBeUndefined();
    expect(sankeyView({ ...SANKEY, partners: SANKEY.partners.map((p, i) => i === 1 ? { ...p, withIds: ["7", "8", "9"] } : p) }, {}).partners[1]!.jointNames).toEqual([{ id: "7", name: "Gama SRL" }, { id: "8", name: "Delta SRL" }, { id: "9", name: "Epsilon SRL" }]);
    expect(six.joint).toBeNull();
    expect(partnerDomainsWords(six, "100")).toBe("Construcții 100%");
    expect(shownOptions({ totals: { ...SANKEY.totals, partners: 8 } }).map((o) => o.disabled ?? null)).toEqual([null, null, "Selecția are mai puțini parteneri."]);
  });

  it("counts a contract once in the rest of an institution's firms, from the answer's own figures per length", () => {
    // 45 records in all; the six firms drawn have one each, the rest 34 firms 36 (three contracts are shared with a firm drawn).
    const counted: SankeyData = { ...SANKEY, rest: { 6: { count: 36, flows: { "45": 4, "90": 3, _alt: 29 } }, 10: { count: 33, flows: { "45": 2, "90": 2, _alt: 29 } } } };
    const six = sankeyView(counted, {});
    expect(six.partners.at(-1)).toMatchObject({ rest: true, count: 36, facts: "36 de înregistrări" });
    expect(six.links.filter((l) => l.partner === "_alt").map((l) => [l.domain, l.count]).sort()).toEqual([["45", 4], ["90", 3], ["_alt", 29]]);
    expect(sankeyView(counted, { sankey: { shown: 10 } }).partners.at(-1)!.count).toBe(33);
    // Fifteen has no figure here (an answer stored before, a firm in the centre): the total less the firms drawn, as before.
    expect(sankeyView(counted, { sankey: { shown: 15 } }).partners.at(-1)!.count).toBe(30);
    expect(sankeyView(SANKEY, {}).partners.at(-1)!.count).toBe(39);
  });

  it("draws a firm's own flow in two parts: alone, and the whole value won with other winners", () => {
    const own: SankeyData = { ...SANKEY, own: true, focal: { entityId: "9", name: "CONSTRUCTII SA", role: "supplier" }, joint: 990 + 500,
      partners: SANKEY.partners.map((p, i) => i === 1 ? { entityId: p.entityId, name: p.name, value: p.value, count: 1, domains: 1, joint: 990 } : i === 2 ? { ...p, joint: 500 } : p) };
    const view = sankeyView(own, {});
    expect(view.partners.slice(0, 3).map((p) => [p.withOthers ?? null, p.estimated ?? null, p.joint ?? null])).toEqual([[null, null, null], [990, null, null], [500, null, null]]);
    expect(view.joint).toBe("8,8% cu alți câștigători");
    expect(sankeyView({ ...own, joint: own.totals.value }, {}).joint).toBe("cu alți câștigători");
    expect(sankeyView({ ...own, joint: 0, partners: SANKEY.partners.map((p) => ({ ...p, joint: 0 })) }, {}).joint).toBeNull();
  });

  it("says what a domain's one record is: a contract, a direct acquisition, or a record on an answer stored before", () => {
    const one = (single?: "da" | "contracts") => sankeyView({ ...SANKEY, domains: [{ ...SANKEY.domains[1]!, count: 1, ...(single ? { single } : {}) }] }, {}).domains[0]!.single;
    expect([one("da"), one("contracts"), one()]).toEqual(["O singură achiziție directă.", "Un singur contract.", "O singură înregistrare."]);
    expect(sankeyView(SANKEY, {}).domains[0]!.single).toBeUndefined();
  });

  it("suggests the domain that holds 90% of the value, never at eight digits", () => {
    expect(sankeySuggestion(SANKEY)).toBeNull();
    const one = { ...SANKEY, domains: [{ ...SANKEY.domains[0]!, value: 16_000 }], totals: { ...SANKEY.totals, value: 16_950 } };
    expect(sankeySuggestion(one)).toEqual({ code: "45", name: "Construcții", text: "94,4% e Construcții" });
    expect(sankeySuggestion({ ...one, domains: [{ ...one.domains[0]!, code: "45233140" }] })).toBeNull();
    const deeper = sankeyDeeperSpec({ block: "sankey", measure: "value", filters: { authorityId: 1, purchaseKind: "lucrari" } }, "45");
    expect(deeper).toEqual({ block: "sankey", measure: "value", filters: { authorityId: 1, cpvTerm: "45" } });
    const href = new URL(threadHref(deeper, "4523", { root: null, steps: [{ code: "45", name: "Construcții" }, { code: "4523", name: "Drumuri" }] }), "http://x");
    expect([decodeSpec(href.searchParams.get("spec")!), href.searchParams.get("fir")]).toEqual([{ ...deeper, filters: { ...deeper.filters, cpvTerm: "4523" } }, "45.4523"]);
  });

  it("stacks each side with room for its labels, the bands as thick as their share of each node", () => {
    const geo = flowGeometry(sankeyView(SANKEY, {}));
    expect(geo.height).toBe(7 * 58);
    for (const side of [geo.left, geo.right]) for (const { h } of side.values()) expect(h).toBeGreaterThanOrEqual(44);
    const lastLeft = [...geo.left.values()].at(-1)!;
    expect(lastLeft.y + lastLeft.h).toBeCloseTo(geo.height, 6);
    expect(geo.bands.every((b) => b.h0 > 0 && b.h1 > 0)).toBe(true);
  });

  it("keeps its length on the applied question and the draft (six is the question without the key)", () => {
    const flow: AskSpec = { block: "sankey", dim: "authority", measure: "value", filters: { authorityId: 1 } };
    expect(appliedAfterSankeyShown(flow, 10).sankey).toEqual({ shown: 10 });
    expect(appliedAfterSankeyShown({ ...flow, sankey: { shown: 10 } }, 6)).not.toHaveProperty("sankey");
    expect(patchDraft(flow as never, { path: "sankey", value: "15", sankey: { shown: 15 } }).sankey).toEqual({ shown: 15 });
    const { text } = answerCsv(SANKEY, flow, "Ce cumpără MUNICIPIUL BUZAU și de la cine?");
    expect(text.split("\r\n")[0]!.replace(/^\uFEFF/, "")).toBe("partener,domeniu,cod_cpv,valoare_lei,inregistrari");
  });
});
