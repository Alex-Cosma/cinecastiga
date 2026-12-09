import { describe, expect, it } from "vitest";
import { endpoints } from "./endpoints";
import { buildInstitutions } from "./institutions";
import { ApiError } from "./params";
import type { SignalFilter } from "./signals";
import type { ApiContext } from "./http";

const profile = (id: string, cui: string, county: string, siruta: number | null) => ({ id, cui, name: `I ${id}`, county, uat_siruta: siruta, n_contracts: 0, n_das: 0, total: 0,
  first_activity: null, last_activity: null, score: null, n_flags: null, flags: null });
const snapshot = buildInstitutions([profile("10", "4305857", "Dolj", 69900), profile("11", "111", "Dolj", null), profile("12", "222", "Gorj", null)], []);

function setup() {
  const asked: SignalFilter[] = [];
  const api = endpoints({ institutions: async () => snapshot, signals: async (filter) => { asked.push(filter); return { data: [], next_cursor: null }; } });
  const context = (query = ""): ApiContext => ({ url: new URL(`https://cinecastiga.ro/api/v1/x${query}`), version: { version: "v1", updatedAt: null },
    caller: { id: "k", name: "Test", prefix: "cc_abcdefgh", perMinute: 60, perDay: 5000, expiresAt: null }, limit: { ok: true, by: null, retryAfter: 0, minuteLeft: 59, dayLeft: 4990 } });
  return { api, asked, context };
}

describe("the endpoints of version 1", () => {
  it("status tells the caller its own limits and is never kept", async () => {
    const { api, context } = setup(), plan = api.status(context(), {});
    expect(plan.cacheKey).toBeNull();
    expect(await plan.produce()).toMatchObject({ methodology_version: expect.stringMatching(/^rf-/), documentation: "https://cinecastiga.ro/api",
      key: { name: "Test", prefix: "cc_abcdefgh", per_minute: 60, per_day: 5000, used_today: 10, expires_at: null } });
  });

  it("localities are filtered by county, and one answer serves every spelling of the same request", async () => {
    const { api, context } = setup();
    const a = api.localities(context("?county=valcea,Dolj"), {}), b = api.localities(context("?county=Dolj&county=V%C3%A2lcea"), {});
    expect(a.cacheKey).toBe(b.cacheKey);
    const answer = await a.produce() as { total: number; data: { county: string }[] };
    expect(answer.total).toBe(answer.data.length);
    expect(new Set(answer.data.map((l) => l.county))).toEqual(new Set(["Dolj", "Vâlcea"]));
    expect((await api.localities(context(), {}).produce() as { total: number }).total).toBe(3186);
  });

  it("institutions are paged and filtered; one is found by its CUI", async () => {
    const { api, context } = setup();
    const page = await api.institutions(context("?county=Dolj&limit=1"), {}).produce() as { total: number; data: { id: string }[]; next_cursor: string | null };
    expect([page.total, page.data.map((i) => i.id), page.next_cursor]).toEqual([2, ["10"], "10"]);
    expect(await api.institution(context(), { cui: "RO4305857" }).produce()).toMatchObject({ data: { id: "10", cui: "4305857" } });
    await expect(api.institution(context(), { cui: "999" }).produce()).rejects.toMatchObject({ status: 404 });
    expect(() => api.institution(context(), { cui: "abc" })).toThrow(ApiError);
  });

  it("signals turn a locality or an institution into the institutions to ask about", async () => {
    const { api, asked, context } = setup();
    await api.signals(context("?county=Dolj,Gorj&type=da_split,da_round&subject=institution&limit=50&cursor=7"), {}).produce();
    expect(asked[0]).toEqual({ counties: ["Dolj", "Gorj"], institutionIds: null, types: ["da_round", "da_split"], subject: "institution", cursor: "7", limit: 50 });
    await api.signals(context("?locality=69900"), {}).produce();
    expect(asked[1]!.institutionIds).toEqual(["10"]);
    await api.signals(context("?institution=222"), {}).produce();
    expect(asked[2]!.institutionIds).toEqual(["12"]);
    // a locality nothing is placed in: an empty answer, nothing read
    expect(await api.signals(context("?locality=125347"), {}).produce()).toEqual({ data: [], next_cursor: null });
    expect(asked).toHaveLength(3);
    await expect(api.signals(context("?institution=999"), {}).produce()).rejects.toMatchObject({ status: 404 });
  });

  it("a wrong request is told before anything is read", () => {
    const { api, asked, context } = setup();
    for (const query of ["?type=net_shared_admin", "?type=nimic", "?county=Atlantida", "?locality=69900&institution=4305857", "?subject=person", "?limit=501", "?judet=Dolj"])
      expect(() => api.signals(context(query), {})).toThrow(ApiError);
    expect(() => api.status(context("?x=1"), {})).toThrow(ApiError);
    expect(() => api.signalTypes(context("?x=1"), {})).toThrow(ApiError);
    expect(asked).toHaveLength(0);
  });

  it("signal types carry the methodology's version", async () => {
    const { api, context } = setup(), answer = await api.signalTypes(context(), {}).produce() as { data: unknown[]; methodology: string };
    expect([answer.data.length, answer.methodology]).toEqual([17, "https://cinecastiga.ro/metodologie"]);
  });
});
