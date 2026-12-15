import { describe, expect, it } from "vitest";
import { buildInstitutions } from "./institutions";
import { isIndividual, signalOf } from "./signals";
import { FLAG_META, flagLabel } from "../flags";
import { API_SIGNAL_CODES, signalSubject, SIGNAL_TYPES } from "./signal-types";

const snapshot = buildInstitutions([{ id: "2134170", cui: "21331333", name: "SCOALA GIMNAZIALA NR.1 SLATINA", county: "Olt", uat_siruta: 125347, n_contracts: 0, n_das: 12,
  total: 1, first_activity: null, last_activity: null, score: null, n_flags: null, flags: null }], []);
const row = (over: Record<string, unknown> = {}) => ({ id: "63515989", flag_code: "da_round", subject_type: "da", entity_id: "2134170", partner_id: "2098451", total: 130000, period: "2019",
  evidence: { closing: "130000", ceiling: "135060", acquisition_type: "produse / servicii" } as Record<string, unknown>, methodology_version: "rf-2026.26",
  e_cui: "21331333", e_name: "SCOALA GIMNAZIALA NR.1 SLATINA", e_county: "Olt", e_form: null, p_cui: "27036642", p_name: "NANOTERRA", p_county: "Dolj", p_form: "srl", ...over });

describe("the signal types the API gives", () => {
  it("are all of the site's but the one that names a person", () => {
    expect(API_SIGNAL_CODES.has("net_shared_admin")).toBe(false);
    expect(SIGNAL_TYPES).toHaveLength(17);
    expect(SIGNAL_TYPES.find((t) => t.code === "da_split")).toEqual({ code: "da_split", name: "Adunate, trec de plafon", subject: "institution",
      description: "Mai multe achiziții mici de la aceeași firmă, pentru același fel de lucru, în același an: fiecare sub plafon, împreună peste.", uses_estimated_shares: false });
    expect(SIGNAL_TYPES.find((t) => t.code === "fin_tiny_staff")!.subject).toBe("firm");
    for (const t of SIGNAL_TYPES) expect(t.description.length).toBeGreaterThan(20);
  });
  it("say which types count a contract with several winners as estimated equal parts, beside the fields they had (15 December 2026)", () => {
    expect(SIGNAL_TYPES.filter((t) => t.uses_estimated_shares).map((t) => t.code).sort()).toEqual(["award_concentration", "award_dependence", "fin_public_reliance", "fin_tiny_staff", "fin_young_reliance"]);
    // Additive: without the new field a row is what the API gave before.
    for (const { uses_estimated_shares: _added, ...before } of SIGNAL_TYPES)
      expect(before).toEqual({ code: before.code, name: flagLabel(before.code), description: FLAG_META[before.code]!.short, subject: signalSubject(FLAG_META[before.code]!.subject) });
  });
});

describe("a signal as the API gives it", () => {
  it("names the institution and the firm, says what was measured and links to the case", () => {
    expect(signalOf(row(), snapshot)).toEqual({
      id: "63515989", type: "da_round", type_name: "Multe sume imediat sub plafon", subject: "institution",
      institution: { id: "2134170", cui: "21331333", name: "SCOALA GIMNAZIALA NR.1 SLATINA", county: "Olt", locality: { siruta: 125347, name: "Slatina" }, url: "https://cinecastiga.ro/entitati/2134170" },
      firm: { id: "2098451", cui: "27036642", name: "NANOTERRA", county: "Dolj", url: "https://cinecastiga.ro/entitati/2098451" },
      period: "2019", value_ron: 130000, summary: expect.stringContaining("sub pragul de 135.060 lei"), methodology_version: "rf-2026.26",
      url: "https://cinecastiga.ro/entitati/2134170/semnale?tip=da_round&rol=autoritate#caz-63515989",
      uses_estimated_shares: false,
    });
    expect(signalOf(row({ flag_code: "award_dependence", subject_type: "supplier", entity_id: "2098451", partner_id: "2134170", period: "all", evidence: { total: 130000, authorities: 3, top_authority_pct: 0.9 } }), snapshot))
      .toMatchObject({ value_ron: 130000, uses_estimated_shares: true });
  });

  it("puts a firm's signal on the firm, with its main client as the institution", () => {
    const s = signalOf(row({ flag_code: "da_dependence", subject_type: "supplier", entity_id: "2098451", partner_id: "2134170", period: "all",
      e_cui: "27036642", e_name: "NANOTERRA", e_county: "Dolj", e_form: "srl", p_cui: "21331333", p_name: "SCOALA", p_county: "Olt", p_form: null }), snapshot)!;
    expect([s.subject, s.institution?.id, s.institution?.locality, (s.firm as { id: string }).id, s.period]).toEqual(["firm", "2134170", { siruta: 125347, name: "Slatina" }, "2098451", null]);
    expect(s.url).toBe("https://cinecastiga.ro/entitati/2098451/semnale?tip=da_dependence&rol=furnizor#caz-63515989");
  });

  it("opens a procedure's signal as the institution's", () => {
    const s = signalOf(row({ flag_code: "award_single_bid", subject_type: "award", partner_id: null, p_cui: null, p_name: null, p_county: null, p_form: null }), snapshot)!;
    expect([s.firm, s.url]).toEqual([null, "https://cinecastiga.ro/entitati/2134170/semnale?tip=award_single_bid&rol=autoritate#caz-63515989"]);
  });

  it("never names one person's practice: said beside an institution's signal, left out when the signal is its own", () => {
    for (const [name, form] of [["PFA POPESCU ION", null], ["POPESCU ION", "pfa"], ["CABINET INDIVIDUAL DE PSIHOLOGIE POPESCU ION", null], ["Popescu Ion Intreprindere Individuala", null]] as const) {
      expect(isIndividual(name, form)).toBe(true);
      const beside = signalOf(row({ p_name: name, p_form: form }), snapshot)!;
      expect(beside.firm).toEqual({ individual_practice: true });
      expect(JSON.stringify(beside)).not.toMatch(/popescu/i);
      expect(signalOf(row({ subject_type: "supplier", flag_code: "da_capacity", entity_id: "5", partner_id: null, e_name: name, e_form: form }), snapshot)).toBeNull();
    }
    expect(isIndividual("NANOTERRA SRL", "srl")).toBe(false);
  });

  it("gives an institution outside the snapshot from the row itself", () => {
    const s = signalOf(row({ entity_id: "77", e_cui: null, e_name: "RO123456 CONSILIUL X", e_county: "Valcea" }), snapshot)!;
    expect(s.institution).toEqual({ id: "77", cui: null, name: "CONSILIUL X", county: "Vâlcea", url: "https://cinecastiga.ro/entitati/77" });
  });
});
