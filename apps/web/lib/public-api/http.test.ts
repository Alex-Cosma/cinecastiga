import { beforeEach, describe, expect, it } from "vitest";
import { apiKeyHash, newApiKey, type ApiCaller, type ApiKeyStore } from "./keys";
import { apiRoute, forgetApiCallers, type ApiDeps, type ApiEndpointHandler } from "./http";
import { ApiBusyError } from "./gate";
import { ApiError } from "./params";
import { resetLimits } from "./limiter";
import { pendingUsage, resetUsage } from "./usage";

const key = newApiKey();
const caller: ApiCaller = { id: "11111111-1111-4111-8111-111111111111", name: "Test", prefix: key.slice(0, 11), perMinute: 3, perDay: 100, expiresAt: null };

function setup(over: Partial<ApiCaller> = {}) {
  const finds: string[] = [], seeds: string[] = [], failures: unknown[] = [];
  let version = { version: "20261209-aaaaaaaa", updatedAt: "2026-12-09T05:51:49.000Z" }, now = new Date("2026-12-09T10:00:00Z"), known = true, usedToday = 0;
  const store = {
    find: async (hash: string) => { finds.push(hash); return known && hash === apiKeyHash(key) ? { ...caller, ...over } : null; },
    usedToday: async (id: string) => { seeds.push(id); return usedToday; },
    addUsage: async () => {},
  } as unknown as ApiKeyStore;
  const deps = (): ApiDeps => ({ store, version: async () => version, now: () => now, log: (e) => failures.push(e) });
  return { deps, finds, seeds, failures, setVersion: (v: string) => { version = { ...version, version: v }; }, setNow: (iso: string) => { now = new Date(iso); },
    revoke: () => { known = false; }, setUsedToday: (n: number) => { usedToday = n; } };
}
const get = (headers: Record<string, string> = {}, url = "https://cinecastiga.ro/api/v1/x?a=1") => new Request(url, { headers: { authorization: `Bearer ${key}`, ...headers } });

beforeEach(() => { resetLimits(); resetUsage(); forgetApiCallers(true); });

describe("a request to the public API", () => {
  it("is refused without a key, with a wrong one and with one in the address, before anything is counted", async () => {
    const s = setup(), route = apiRoute("status", () => ({ cacheKey: null, produce: async () => ({}) }), s.deps);
    for (const request of [new Request("https://x.test/api/v1/status"), new Request("https://x.test/api/v1/status", { headers: { authorization: `Bearer ${newApiKey()}` } }),
      new Request(`https://x.test/api/v1/status?key=${key}`)]) {
      const r = await route(request);
      expect(r.status).toBe(401);
      expect(r.headers.get("www-authenticate")).toBe("Bearer");
      expect((await r.json()).error.code).toBe("unauthorized");
    }
    expect(pendingUsage()).toBe(0);
  });

  it("answers with the data's version, the limits left and an ETag, and counts the request", async () => {
    const s = setup(), route = apiRoute("institutions", () => ({ cacheKey: "a=1", produce: async () => ({ data: [1, 2] }) }), s.deps);
    const r = await route(get());
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ data_version: "20261209-aaaaaaaa", updated_at: "2026-12-09T05:51:49.000Z", data: [1, 2] });
    expect(Object.fromEntries(r.headers)).toMatchObject({ "cache-control": "private, no-cache", "x-robots-tag": "noindex", "x-data-version": "20261209-aaaaaaaa",
      "x-ratelimit-limit-minute": "3", "x-ratelimit-remaining-minute": "2", "x-ratelimit-limit-day": "100", "x-ratelimit-remaining-day": "99" });
    expect(r.headers.get("etag")).toMatch(/^"20261209-aaaaaaaa\.[0-9a-f]{16}"$/);
    expect(pendingUsage()).toBe(1);
  });

  it("makes an answer once per data version: the next caller gets it kept, the one who holds it gets 304", async () => {
    const s = setup({ perMinute: 100 });
    let made = 0;
    const route = apiRoute("institutions", () => ({ cacheKey: "a=1", produce: async () => ({ made: ++made }) }), s.deps);
    const first = await route(get()), etag = first.headers.get("etag")!;
    expect((await (await route(get())).json()).made).toBe(1);
    const held = await route(get({ "if-none-match": etag }));
    expect([held.status, await held.text(), held.headers.get("etag")]).toEqual([304, "", etag]);
    expect((await route(get({ "if-none-match": `W/${etag}, "other"` }))).status).toBe(304);
    expect(made).toBe(1);
    // new data: the held answer is no longer current and is made again
    s.setVersion("20261210-bbbbbbbb");
    const next = await route(get({ "if-none-match": etag }));
    expect([next.status, (await next.json()).made]).toEqual([200, 2]);
  });

  it("never keeps an answer that depends on the caller", async () => {
    const s = setup({ perMinute: 100 });
    let made = 0;
    const route = apiRoute("status", () => ({ cacheKey: null, produce: async () => ({ made: ++made }) }), s.deps);
    const r = await route(get());
    expect(r.headers.get("etag")).toBeNull();
    await route(get());
    expect(made).toBe(2);
  });

  it("refuses past the minute's limit with the wait, and past the day's until midnight", async () => {
    const s = setup(), route = apiRoute("signals", () => ({ cacheKey: "", produce: async () => ({}) }), s.deps);
    for (let i = 0; i < 3; i++) expect((await route(get())).status).toBe(200);
    const limited = await route(get());
    expect([limited.status, limited.headers.get("retry-after"), (await limited.json()).error.code]).toEqual([429, "20", "rate_limited"]);
    s.setNow("2026-12-09T10:00:20Z");
    expect((await route(get())).status).toBe(200);

    resetLimits(); forgetApiCallers();
    const day = setup({ perMinute: 600, perDay: 2 }), dayRoute = apiRoute("signals", () => ({ cacheKey: "", produce: async () => ({}) }), day.deps);
    await dayRoute(get()); await dayRoute(get());
    const spent = await dayRoute(get());
    expect([spent.status, spent.headers.get("retry-after"), spent.headers.get("x-ratelimit-remaining-day")]).toEqual([429, String(12 * 3600), "0"]);
  });

  it("starts the day's count from the counters after a restart, once per key", async () => {
    const s = setup({ perMinute: 600, perDay: 10 });
    s.setUsedToday(9);
    const route = apiRoute("signals", () => ({ cacheKey: "", produce: async () => ({}) }), s.deps);
    expect((await route(get())).headers.get("x-ratelimit-remaining-day")).toBe("0");
    expect((await route(get())).status).toBe(429);
    expect(s.seeds).toEqual([caller.id]);
  });

  it("looks a key up once in half a minute, and an unknown one once a minute", async () => {
    const s = setup({ perMinute: 100 }), route = apiRoute("status", () => ({ cacheKey: null, produce: async () => ({}) }), s.deps);
    await route(get()); await route(get());
    expect(s.finds).toHaveLength(1);
    s.setNow("2026-12-09T10:00:31Z");
    await route(get());
    expect(s.finds).toHaveLength(2);
    const stranger = () => new Request("https://x.test/api/v1/status", { headers: { authorization: `Bearer cc_${"z".repeat(40)}` } });
    await route(stranger()); await route(stranger());
    expect(s.finds).toHaveLength(3);
  });

  it("looks up only so many keys a second: a flood of made-up keys is told to wait, not read one by one", async () => {
    const s = setup(), route = apiRoute("status", () => ({ cacheKey: null, produce: async () => ({}) }), s.deps);
    const madeUp = (i: number) => new Request("https://x.test/api/v1/status", { headers: { authorization: `Bearer cc_${String(i).padStart(40, "0")}` } });
    const answers = await Promise.all(Array.from({ length: 30 }, (_, i) => route(madeUp(i))));
    expect(answers.filter((r) => r.status === 401)).toHaveLength(20);
    expect(answers.filter((r) => r.status === 503 && r.headers.get("retry-after") === "5")).toHaveLength(10);
    expect(s.finds).toHaveLength(20);
    expect(s.failures).toHaveLength(0);
    // the next second the count starts again, and a key already known never waits
    s.setNow("2026-12-09T10:00:01Z");
    expect((await route(get())).status).toBe(200);
  });

  it("stops answering a revoked key as soon as the administrator's change clears what was kept", async () => {
    const s = setup({ perMinute: 100 }), route = apiRoute("status", () => ({ cacheKey: null, produce: async () => ({}) }), s.deps);
    expect((await route(get())).status).toBe(200);
    s.revoke(); forgetApiCallers();
    expect((await route(get())).status).toBe(401);
  });

  it("tells what is wrong with a request, says when it is busy, and hides what failed inside", async () => {
    const s = setup({ perMinute: 100 });
    const plan = (produce: () => Promise<Record<string, unknown>>): ApiEndpointHandler => () => ({ cacheKey: null, produce });
    const bad = await apiRoute("signals", () => { throw new ApiError(400, "bad_request", "Județ necunoscut."); }, s.deps)(get());
    expect([bad.status, (await bad.json()).error]).toEqual([400, { code: "bad_request", message: "Județ necunoscut." }]);
    const missing = await apiRoute("institution", plan(async () => { throw new ApiError(404, "not_found", "Nu există."); }), s.deps)(get());
    expect(missing.status).toBe(404);
    const busy = await apiRoute("signals", plan(async () => { throw new ApiBusyError(); }), s.deps)(get());
    expect([busy.status, busy.headers.get("retry-after"), (await busy.json()).error.code]).toEqual([503, "3", "busy"]);
    const stopped = await apiRoute("signals", plan(async () => { throw Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }); }), s.deps)(get());
    expect(stopped.status).toBe(503);
    const failed = await apiRoute("signals", plan(async () => { throw new Error("relation marts.signal_lookup does not exist"); }), s.deps)(get());
    const body = await failed.text();
    expect(failed.status).toBe(500);
    expect(body).not.toContain("signal_lookup");
    expect(s.failures).toHaveLength(1);
    expect(pendingUsage()).toBe(5);
  });

  it("passes the address's own part to the endpoint", async () => {
    const s = setup();
    const route = apiRoute("institution", (_context, params) => ({ cacheKey: `cui=${params.cui}`, produce: async () => ({ cui: params.cui }) }), s.deps);
    expect((await (await route(get(), { params: Promise.resolve({ cui: "4305857" }) })).json()).cui).toBe("4305857");
  });
});
