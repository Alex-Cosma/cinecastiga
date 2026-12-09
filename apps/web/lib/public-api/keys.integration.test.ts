import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "@seap/db";
import { apiKeyHash, apiKeyStore, newApiKey } from "./keys";

const url = process.env.TEST_API_DATABASE_URL;
if (url && !/^\/seap_test_api_[a-z0-9_]+$/.test(new URL(url).pathname)) throw new Error("The API keys' tests require an isolated seap_test_api_* database");
const connection = url ? createDb(url, { max: 4 }) : null;
const migration = await readFile(new URL("../../../../packages/db/migrations/0125_api_keys.sql", import.meta.url), "utf8");
afterAll(async () => { await connection?.sql.end(); });

const input = { name: "Watchdog de test", contact: "dev@exemplu.test", perMinute: 60, perDay: 5000, expiresAt: null as string | null };
const now = new Date("2026-12-09T10:00:00Z");

describe.runIf(!!connection)("the API keys' store on PostgreSQL", () => {
  // Without a test database the suite is skipped, but its body still runs to list the tests: nothing here may need the connection.
  const sql = connection ? connection.sql : (null as never), store = connection ? apiKeyStore(connection.sql) : (null as never);
  beforeAll(async () => {
    await sql.unsafe(`drop schema if exists app cascade; drop schema if exists auth cascade; create schema app; create schema auth;
      create table auth.users (id text primary key);`);
    for (const statement of migration.split("--> statement-breakpoint")) await sql.unsafe(statement);
  });
  beforeEach(async () => { await sql`truncate app.api_usage, app.api_keys`; });

  it("keeps the key's hash and prefix, never the key", async () => {
    const { key, id } = await store.create(input, null);
    const [row] = await sql`select * from app.api_keys where id = ${id}::uuid`;
    expect(row).toMatchObject({ name: "Watchdog de test", contact: "dev@exemplu.test", prefix: key.slice(0, 11), key_hash: apiKeyHash(key), per_minute: 60, per_day: 5000,
      expires_at: null, revoked_at: null, last_used_at: null, created_by: null });
    expect(JSON.stringify(row)).not.toContain(key);
    expect(await store.find(apiKeyHash(key))).toEqual({ id, name: "Watchdog de test", prefix: key.slice(0, 11), perMinute: 60, perDay: 5000, expiresAt: null });
    expect(await store.find(apiKeyHash(newApiKey()))).toBeNull();
  });

  it("stops answering a revoked key and an expired one; revoking twice keeps the first moment", async () => {
    const live = await store.create(input, null), gone = await store.create(input, null);
    expect(await store.revoke(gone.id)).toBe(true);
    const [first] = await sql`select revoked_at from app.api_keys where id = ${gone.id}::uuid`;
    await store.revoke(gone.id);
    const [second] = await sql`select revoked_at from app.api_keys where id = ${gone.id}::uuid`;
    expect(second!.revoked_at).toEqual(first!.revoked_at);
    expect(await store.find(apiKeyHash(gone.key))).toBeNull();
    expect(await store.find(apiKeyHash(live.key))).not.toBeNull();
    const old = await store.create({ ...input, expiresAt: "2020-01-31" }, null);
    expect(await store.find(apiKeyHash(old.key))).toBeNull();
    expect(await store.revoke("00000000-0000-4000-8000-000000000000")).toBe(false);
  });

  it("lasts through the Romanian day it expires on", async () => {
    const { id } = await store.create({ ...input, expiresAt: "2027-06-30" }, null);
    const [row] = await sql`select expires_at from app.api_keys where id = ${id}::uuid`;
    // midnight after 30 June in Romania, which is on summer time: 21:00 UTC
    expect(new Date(row!.expires_at as string).toISOString()).toBe("2027-06-30T21:00:00.000Z");
    expect((await store.list(now)).find((k) => k.id === id)).toMatchObject({ expiresOn: "2027-06-30", state: "active" });
  });

  it("changes name, contact, limits and expiry, never the key", async () => {
    const { key, id } = await store.create(input, null);
    expect(await store.update(id, { name: "Alt nume", contact: null, perMinute: 10, perDay: 100, expiresAt: "2027-01-15" })).toBe(true);
    expect(await store.find(apiKeyHash(key))).toMatchObject({ name: "Alt nume", perMinute: 10, perDay: 100 });
    expect(await store.update("00000000-0000-4000-8000-000000000000", input)).toBe(false);
    await expect(store.update(id, { ...input, perMinute: 0 })).rejects.toThrow();
  });

  it("adds counters up by hour, counts the day from Romanian midnight and leaves refusals out of it", async () => {
    const { id } = await store.create(input, null);
    const hour = (iso: string) => new Date(iso);
    await store.addUsage([
      { keyId: id, hour: hour("2026-12-08T21:00:00Z"), endpoint: "signals", outcome: "ok", requests: 7, ms: 70 },       // 23:00 RO, yesterday
      { keyId: id, hour: hour("2026-12-08T22:00:00Z"), endpoint: "signals", outcome: "ok", requests: 3, ms: 30.4 },     // 00:00 RO, today
      { keyId: id, hour: hour("2026-12-09T09:00:00Z"), endpoint: "institutions", outcome: "not_modified", requests: 2, ms: 2 },
      { keyId: id, hour: hour("2026-12-09T09:00:00Z"), endpoint: "signals", outcome: "limited", requests: 40, ms: 4 },
      { keyId: id, hour: hour("2026-12-09T09:00:00Z"), endpoint: "signals", outcome: "error", requests: 1, ms: 9 },
    ], new Map([[id, hour("2026-12-09T09:30:00Z")]]));
    await store.addUsage([{ keyId: id, hour: hour("2026-12-08T22:00:00Z"), endpoint: "signals", outcome: "ok", requests: 2, ms: 20 }], new Map([[id, hour("2026-12-09T09:10:00Z")]]));
    expect(await store.usedToday(id, now)).toBe(3 + 2 + 2 + 1);
    const [key] = await store.list(now);
    expect(key).toMatchObject({ today: 8, week: 55, month: 55, limitedWeek: 40, errorsWeek: 1, lastUsedAt: "2026-12-09T09:30:00.000Z" });
    const days = await store.usage(id, 14, now);
    expect(days.map((d) => [d.day, d.endpoint, d.outcome, d.requests, d.ms])).toEqual([
      ["2026-12-09", "institutions", "not_modified", 2, 2], ["2026-12-09", "signals", "error", 1, 9], ["2026-12-09", "signals", "limited", 40, 4],
      ["2026-12-09", "signals", "ok", 5, 50], ["2026-12-08", "signals", "ok", 7, 70]]);
  });

  it("lists every key, newest first, a key without traffic at zero", async () => {
    const a = await store.create({ ...input, name: "Prima" }, null);
    await sql`update app.api_keys set created_at = created_at - interval '1 day' where id = ${a.id}::uuid`;
    await store.create({ ...input, name: "A doua" }, null);
    const list = await store.list(now);
    expect(list.map((k) => [k.name, k.today, k.week, k.state])).toEqual([["A doua", 0, 0, "active"], ["Prima", 0, 0, "active"]]);
  });

  it("removes a key's counters with the key and old counters by age", async () => {
    const { id } = await store.create(input, null);
    await store.addUsage([{ keyId: id, hour: new Date(Date.now() - 100 * 86_400_000), endpoint: "signals", outcome: "ok", requests: 1, ms: 1 },
      { keyId: id, hour: new Date(), endpoint: "signals", outcome: "ok", requests: 1, ms: 1 }], new Map());
    await store.prune(90);
    expect((await sql`select count(*)::int n from app.api_usage`)[0]!.n).toBe(1);
    await sql`delete from app.api_keys where id = ${id}::uuid`;
    expect((await sql`select count(*)::int n from app.api_usage`)[0]!.n).toBe(0);
  });
});
