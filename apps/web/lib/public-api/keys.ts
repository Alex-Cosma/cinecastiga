import { createHash, randomBytes } from "node:crypto";
import { createDb, type DbSql } from "@seap/db";
import { romanianDayStart } from "./limiter";
import { API_KEY_PATTERN, API_KEY_PREFIX_LENGTH, apiKeyState, type ApiEndpoint, type ApiKeyEntry, type ApiKeyInput, type ApiOutcome, type ApiUsageDay } from "./shared";

/*
 * The keys' store. A key is random and long, so its SHA-256 is enough to keep: nobody can go from the stored hash
 * back to the key, and a lookup by hash needs no slow comparison. The key leaves this module once, from `create`.
 */

const globalDb = globalThis as unknown as { __seapApiKeySql?: DbSql };
/** The shared pool: these are a few tiny reads and writes, not the API's data reads (those have a pool of their own). */
export const apiKeyDb = () => globalDb.__seapApiKeySql ??= createDb().sql;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
/** A new key. Each character is drawn without bias: a byte over the largest multiple of 62 is thrown away. */
export function newApiKey(random: (n: number) => Uint8Array = randomBytes): string {
  let out = "";
  while (out.length < 40) for (const byte of random(64)) { if (byte < 248 && out.length < 40) out += ALPHABET[byte % 62]; }
  return `cc_${out}`;
}
export const apiKeyHash = (key: string): string => createHash("sha256").update(key).digest("hex");
export const apiKeyPrefix = (key: string): string => key.slice(0, API_KEY_PREFIX_LENGTH);

/** The key a request carries: `Authorization: Bearer cc_…`. Null when the header is missing or is not a key's shape. */
export function bearerKey(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return m && API_KEY_PATTERN.test(m[1]!) ? m[1]! : null;
}

/** A key as a request needs it: who it is and its limits. */
export interface ApiCaller { id: string; name: string; prefix: string; perMinute: number; perDay: number; expiresAt: string | null }

const iso = (v: unknown) => v === null || v === undefined ? null : new Date(v as string).toISOString();
/** Outcomes that count against the day's limit: every request that was let through. */
const COUNTED = ["ok", "not_modified", "bad_request", "not_found", "busy", "error"] as const;

export interface UsageDelta { keyId: string; hour: Date; endpoint: ApiEndpoint; outcome: ApiOutcome; requests: number; ms: number }

export function apiKeyStore(q: DbSql = apiKeyDb()) {
  return {
    /** Makes a key and returns it: the only moment it exists outside its owner's hands. It lasts through the Romanian day `expiresAt`. */
    async create(input: ApiKeyInput, createdBy: string | null, key = newApiKey()): Promise<{ key: string; id: string }> {
      const [row] = await q`insert into app.api_keys (name, contact, prefix, key_hash, per_minute, per_day, expires_at, created_by)
        values (${input.name}, ${input.contact}, ${apiKeyPrefix(key)}, ${apiKeyHash(key)}, ${input.perMinute}, ${input.perDay},
          (${input.expiresAt}::date + 1)::timestamp at time zone 'Europe/Bucharest', ${createdBy})
        returning id::text id`;
      return { key, id: String(row!.id) };
    },

    /** Name, contact, limits and expiry of an existing key. The key itself cannot be changed: a new one is made. */
    async update(id: string, input: ApiKeyInput): Promise<boolean> {
      const rows = await q`update app.api_keys set name = ${input.name}, contact = ${input.contact}, per_minute = ${input.perMinute},
        per_day = ${input.perDay}, expires_at = (${input.expiresAt}::date + 1)::timestamp at time zone 'Europe/Bucharest'
        where id = ${id}::uuid returning id`;
      return rows.length === 1;
    },

    /** Final: a revoked key never answers again. Its row and its traffic stay. */
    async revoke(id: string): Promise<boolean> {
      const rows = await q`update app.api_keys set revoked_at = coalesce(revoked_at, now()) where id = ${id}::uuid returning id`;
      return rows.length === 1;
    },

    /** The key with this hash, if it may answer now. */
    async find(hash: string): Promise<ApiCaller | null> {
      const [row] = await q`select id::text id, name, prefix, per_minute, per_day, expires_at from app.api_keys
        where key_hash = ${hash} and revoked_at is null and (expires_at is null or expires_at > now())`;
      return row ? { id: String(row.id), name: String(row.name), prefix: String(row.prefix), perMinute: Number(row.per_minute), perDay: Number(row.per_day), expiresAt: iso(row.expires_at) } : null;
    },

    /** Requests of the Romanian day so far that count against the day's limit. */
    async usedToday(id: string, now = new Date()): Promise<number> {
      const [row] = await q`select coalesce(sum(requests), 0)::int n from app.api_usage
        where key_id = ${id}::uuid and hour >= ${romanianDayStart(now).toISOString()}::timestamptz and outcome = any(${[...COUNTED]}::text[])`;
      return Number(row?.n ?? 0);
    },

    /** Adds counters gathered in memory to the hourly rows, and marks when each key was last used. */
    async addUsage(deltas: readonly UsageDelta[], lastUsed: ReadonlyMap<string, Date>): Promise<void> {
      if (!deltas.length && !lastUsed.size) return;
      await q.begin(async (tx) => {
        for (const d of deltas) {
          await tx`insert into app.api_usage (key_id, hour, endpoint, outcome, requests, ms_total)
            values (${d.keyId}::uuid, ${d.hour.toISOString()}::timestamptz, ${d.endpoint}, ${d.outcome}, ${d.requests}, ${Math.round(d.ms)})
            on conflict (key_id, hour, endpoint, outcome) do update set requests = app.api_usage.requests + excluded.requests,
              ms_total = app.api_usage.ms_total + excluded.ms_total`;
        }
        for (const [id, at] of lastUsed) await tx`update app.api_keys set last_used_at = greatest(last_used_at, ${at.toISOString()}::timestamptz) where id = ${id}::uuid`;
      });
    },

    /** Every key, newest first, with its traffic in short. */
    async list(at = new Date()): Promise<ApiKeyEntry[]> {
      // Moments go to the database as text with a cast: this client does not send a Date as a parameter.
      const dayStart = romanianDayStart(at).toISOString(), now = at.toISOString();
      const rows = await q`
        select k.id::text id, k.name, k.contact, k.prefix, k.per_minute, k.per_day, k.created_at, k.expires_at, k.revoked_at, k.last_used_at,
          to_char((k.expires_at - interval '1 second') at time zone 'Europe/Bucharest', 'YYYY-MM-DD') expires_on,
          coalesce(sum(u.requests) filter (where u.hour >= ${dayStart}::timestamptz and u.outcome = any(${[...COUNTED]}::text[])), 0)::int as today_n,
          coalesce(sum(u.requests) filter (where u.hour >= ${now}::timestamptz - interval '7 days'), 0)::int as week_n,
          coalesce(sum(u.requests), 0)::int as month_n,
          coalesce(sum(u.requests) filter (where u.hour >= ${now}::timestamptz - interval '7 days' and u.outcome = 'limited'), 0)::int limited_week,
          coalesce(sum(u.requests) filter (where u.hour >= ${now}::timestamptz - interval '7 days' and u.outcome in ('error','busy')), 0)::int errors_week
        from app.api_keys k
        left join app.api_usage u on u.key_id = k.id and u.hour >= ${now}::timestamptz - interval '30 days'
        group by k.id order by k.created_at desc, k.id`;
      return rows.map((r) => {
        const row = { id: String(r.id), name: String(r.name), contact: r.contact === null ? null : String(r.contact), prefix: String(r.prefix),
          perMinute: Number(r.per_minute), perDay: Number(r.per_day), createdAt: iso(r.created_at)!, expiresAt: iso(r.expires_at),
          revokedAt: iso(r.revoked_at), lastUsedAt: iso(r.last_used_at), expiresOn: r.expires_on === null ? null : String(r.expires_on) };
        return { ...row, state: apiKeyState(row, at), today: Number(r.today_n), week: Number(r.week_n), month: Number(r.month_n),
          limitedWeek: Number(r.limited_week), errorsWeek: Number(r.errors_week) };
      });
    },

    /** One key's traffic by Romanian day, endpoint and outcome, newest day first. */
    async usage(id: string, days = 14, at = new Date()): Promise<ApiUsageDay[]> {
      const now = at.toISOString();
      const rows = await q`
        select to_char(u.hour at time zone 'Europe/Bucharest', 'YYYY-MM-DD') as day_ro, u.endpoint, u.outcome, sum(u.requests)::int as requests_n, sum(u.ms_total)::bigint as ms_n
        from app.api_usage u where u.key_id = ${id}::uuid and u.hour >= ${now}::timestamptz - make_interval(days => ${days})
        group by 1, 2, 3 order by 1 desc, 2, 3`;
      return rows.map((r) => ({ day: String(r.day_ro), endpoint: r.endpoint as ApiEndpoint, outcome: r.outcome as ApiOutcome, requests: Number(r.requests_n), ms: Number(r.ms_n) }));
    },

    /** Counters older than this many days are removed: the administrator's page shows thirty. */
    async prune(days = 90): Promise<void> {
      await q`delete from app.api_usage where hour < now() - make_interval(days => ${days})`;
    },
  };
}
export type ApiKeyStore = ReturnType<typeof apiKeyStore>;
