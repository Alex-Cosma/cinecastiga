import { describe, expect, it } from "vitest";
import { LOCALITIES, buildInstitutions, institutionsPage, localityOf, snapshotKeeper } from "./institutions";
import hospitalsRef from "../reference/hospitals-cnas-2025.json" with { type: "json" };
import schoolsRef from "../reference/schools-me-2025.json" with { type: "json" };
import institutionsRef from "../reference/local-institutions-2026.json" with { type: "json" };

const profile = (id: string, over: Record<string, unknown> = {}) => ({ id, cui: null as string | null, name: `INSTITUTIA ${id}`, county: "Dolj", uat_siruta: null as number | null,
  n_contracts: 2, n_das: 10, total: 150.5, first_activity: "2018-04-12", last_activity: "2026-12-08", score: null as number | null, n_flags: null as number | null,
  flags: null as string[] | null, ...over });

describe("the localities the API gives", () => {
  it("are the map's UATs, with the county as the site names it and the census population", () => {
    expect(LOCALITIES).toHaveLength(3186);
    expect(LOCALITIES.find((l) => l.siruta === 69900)).toEqual({ siruta: 69900, name: "Craiova", kind: "municipiu", county: "Dolj", population: 234140 });
    expect(new Set(LOCALITIES.map((l) => l.county)).size).toBe(42);
    expect(LOCALITIES.filter((l) => !/^[A-ZĂÂÎȘȚ]/.test(l.county))).toEqual([]);
    expect(localityOf(179132)).toEqual({ siruta: 179132, name: "București" });
    expect(localityOf(5)).toBeNull();
  });
});

describe("the institutions' snapshot", () => {
  it("gives each institution its totals, its years by channel and its page", () => {
    const { list } = buildInstitutions([profile("2146445", { cui: "4305857", county: "Valcea", score: 26, n_flags: 2, flags: ["da_split", "net_shared_admin", "da_round"] })], [
      { id: "2146445", y: "2025", src: "da", v: 100.25, n: 4 }, { id: "2146445", y: "2025", src: "contracts", v: 50.25, n: 9 },
      { id: "2146445", y: "2024", src: "da", v: 0.1, n: 1 }, { id: "2146445", y: "2024", src: "da", v: 0.2, n: 1 }, { id: "9", y: "2024", src: "da", v: 7, n: 1 }]);
    expect(list).toEqual([{
      id: "2146445", cui: "4305857", name: "INSTITUTIA 2146445", county: "Vâlcea", locality: null, kind: "other",
      first_activity: "2018-04-12", last_activity: "2026-12-08",
      totals: { value_ron: 150.5, contracts: { count: 2, value_ron: 50.25 }, direct_acquisitions: { count: 10, value_ron: 100.55 } },
      years: [{ year: 2024, contracts_value_ron: 0, direct_acquisitions_value_ron: 0.3, direct_acquisitions_count: 2 },
        { year: 2025, contracts_value_ron: 50.25, direct_acquisitions_value_ron: 100.25, direct_acquisitions_count: 4 }],
      // the type that names a person is not listed
      risk_score: 26, signals_count: 2, signal_types: ["da_split", "da_round"], url: "https://cinecastiga.ro/entitati/2146445",
    }]);
  });

  it("places an institution only by a list that names its CUI, the most specific first", () => {
    const hospital = (hospitalsRef as unknown as { hospitals: { siruta: number | null; cuis: string[] }[] }).hospitals.find((h) => h.siruta && h.cuis.length)!;
    const school = (schoolsRef as unknown as { schools: [string, string, string, number, number, string[]][] }).schools.find((s) => s[5].length && !hospital.cuis.includes(s[5][0]!))!;
    const local = (institutionsRef as unknown as { institutions: { cui: string; parent: string }[] }).institutions[0]!;
    const { byCui } = buildInstitutions([
      profile("1", { cui: local.parent, uat_siruta: 69900 }), profile("2", { cui: local.cui }), profile("3", { cui: hospital.cuis[0] }),
      profile("4", { cui: school[5][0] }), profile("5", { cui: "999999" }), profile("6"),
    ], []);
    expect(byCui.get(local.parent)).toMatchObject({ kind: "town_hall", locality: { siruta: 69900, name: "Craiova" } });
    expect(byCui.get(local.cui)).toMatchObject({ kind: "local_institution", locality: { siruta: 69900, name: "Craiova" } });
    expect(byCui.get(hospital.cuis[0]!)).toMatchObject({ kind: "hospital", locality: { siruta: hospital.siruta } });
    expect(byCui.get(school[5][0]!)).toMatchObject({ kind: "school", locality: { siruta: school[3] } });
    expect(byCui.get("999999")).toMatchObject({ kind: "other", locality: null });
    expect(byCui.size).toBe(5);
  });

  it("pages in the order of the ids, as numbers, and says how many pass the filters", () => {
    const snapshot = buildInstitutions([profile("1000", { county: "Gorj" }), profile("9"), profile("100"), profile("20", { county: null }), profile("30", { uat_siruta: 69900 })], []);
    expect(snapshot.list.map((i) => i.id)).toEqual(["9", "20", "30", "100", "1000"]);
    const all = { counties: [] as string[], locality: null, cursor: null as string | null, limit: 2 };
    const first = institutionsPage(snapshot, all);
    expect([first.total, first.data.map((i) => i.id), first.next_cursor]).toEqual([5, ["9", "20"], "20"]);
    const second = institutionsPage(snapshot, { ...all, cursor: first.next_cursor });
    expect([second.data.map((i) => i.id), second.next_cursor]).toEqual([["30", "100"], "100"]);
    const last = institutionsPage(snapshot, { ...all, cursor: second.next_cursor });
    expect([last.data.map((i) => i.id), last.next_cursor]).toEqual([["1000"], null]);
    expect(institutionsPage(snapshot, { ...all, cursor: "1000" })).toEqual({ total: 5, data: [], next_cursor: null });
    expect(institutionsPage(snapshot, { ...all, counties: ["Dolj", "Gorj"], limit: 500 }).data.map((i) => i.id)).toEqual(["9", "30", "100", "1000"]);
    expect(institutionsPage(snapshot, { ...all, locality: 69900 }).data.map((i) => i.id)).toEqual(["30"]);
    expect(institutionsPage(snapshot, { ...all, counties: ["Cluj"] })).toEqual({ total: 0, data: [], next_cursor: null });
  });

  it("is read once per data version, shared by concurrent callers, and again after a failure", async () => {
    let reads = 0, fail = true;
    const keep = snapshotKeeper(async () => { reads++; if (fail) throw new Error("db"); return buildInstitutions([], []); });
    await expect(keep("v1")).rejects.toThrow("db");
    fail = false;
    const [a, b] = await Promise.all([keep("v1"), keep("v1")]);
    expect(a).toBe(b);
    await keep("v1");
    expect(reads).toBe(2);
    await keep("v2");
    expect(reads).toBe(3);
  });
});
