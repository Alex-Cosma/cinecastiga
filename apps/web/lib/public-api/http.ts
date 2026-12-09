import { createHash } from "node:crypto";
import { apiKeyHash, bearerKey, type ApiCaller, type ApiKeyStore } from "./keys";
import { needsDaySeed, seedDay, takeRequest, type LimitAnswer } from "./limiter";
import { ApiBusyError } from "./gate";
import { ApiError } from "./params";
import { recordUsage } from "./usage";
import type { DataVersion } from "./data";
import type { ApiEndpoint, ApiOutcome } from "./shared";

/*
 * What every request to the public API goes through, in this order: the key, the key's limits, the data's version,
 * then the answer. An answer that depends only on the address is kept per data version: the next caller of the same
 * address gets it without a read, and a caller who already holds it (If-None-Match) gets „nemodificat”, 304, which
 * costs nothing. The data changes once a day, so most of a day's traffic ends here.
 */

/** What an endpoint decided from the address: `cacheKey` names the answer among the endpoint's answers (null: never kept, it depends on the caller). */
export interface ApiPlan { cacheKey: string | null; produce: () => Promise<Record<string, unknown>> }
export interface ApiContext { url: URL; caller: ApiCaller; version: DataVersion; limit: LimitAnswer }
export type ApiEndpointHandler = (context: ApiContext, params: Record<string, string>) => ApiPlan;

export interface ApiDeps { store: ApiKeyStore; version: () => Promise<DataVersion>; now: () => Date; log: (error: unknown) => void }

const CALLER_TTL_MS = 30_000, UNKNOWN_TTL_MS = 60_000, UNKNOWN_MAX = 2_000;
/** Keys looked up in the database in one second, at most: a flood of made-up keys costs a handful of reads, not one each. */
export const KEY_LOOKUPS_PER_SECOND = 20;
const g = globalThis as unknown as { __seapApiHttp?: { callers: Map<string, { at: number; caller: ApiCaller | null }>; answers: AnswerCache; lookups: { second: number; n: number } } };

/** Answers kept for the current data version: a few hundred, at most 64 MB; the oldest go first, all go when the version changes. */
class AnswerCache {
  private version = "";
  private bytes = 0;
  private kept = new Map<string, { etag: string; body: string }>();
  constructor(private maxEntries = 300, private maxBytes = 64 * 1024 * 1024) {}
  get(version: string, name: string) { return this.version === version ? this.kept.get(name) : undefined; }
  set(version: string, name: string, value: { etag: string; body: string }) {
    if (this.version !== version) { this.kept.clear(); this.bytes = 0; this.version = version; }
    if (value.body.length > this.maxBytes / 8) return;
    this.kept.set(name, value);
    this.bytes += value.body.length;
    for (const [oldest, v] of this.kept) {
      if (this.kept.size <= this.maxEntries && this.bytes <= this.maxBytes) break;
      this.kept.delete(oldest);
      this.bytes -= v.body.length;
    }
  }
  clear() { this.kept.clear(); this.bytes = 0; this.version = ""; }
}
const box = () => {
  const b = g.__seapApiHttp ??= { callers: new Map(), answers: new AnswerCache(), lookups: { second: 0, n: 0 } };
  // A module reloaded in development may find a box made before this field existed.
  b.lookups ??= { second: 0, n: 0 };
  return b;
};

/** A key just changed or revoked by the administrator is read again at its next request; forgets kept answers too (tests). */
export function forgetApiCallers(answers = false): void {
  box().callers.clear();
  if (answers) { box().answers.clear(); box().lookups = { second: 0, n: 0 }; }
}

async function callerOf(deps: ApiDeps, hash: string): Promise<ApiCaller | null> {
  const callers = box().callers, kept = callers.get(hash), now = deps.now().getTime();
  if (kept && now - kept.at < (kept.caller ? CALLER_TTL_MS : UNKNOWN_TTL_MS)) return kept.caller;
  const lookups = box().lookups, second = Math.floor(now / 1000);
  if (lookups.second !== second) { lookups.second = second; lookups.n = 0; }
  if (++lookups.n > KEY_LOOKUPS_PER_SECOND) throw new ApiBusyError();
  const caller = await deps.store.find(hash);
  // Unknown keys are remembered too, a bounded number of them: guessing keys does not become a read each time.
  if (!caller && callers.size >= UNKNOWN_MAX) for (const [h, c] of callers) { if (!c.caller) { callers.delete(h); break; } }
  callers.set(hash, { at: now, caller });
  return caller;
}

const BASE_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-cache", "X-Robots-Tag": "noindex" };
const errorBody = (code: string, message: string) => JSON.stringify({ error: { code, message } });

function limitHeaders(caller: ApiCaller, limit: LimitAnswer): Record<string, string> {
  return { "X-RateLimit-Limit-Minute": String(caller.perMinute), "X-RateLimit-Remaining-Minute": String(limit.minuteLeft),
    "X-RateLimit-Limit-Day": String(caller.perDay), "X-RateLimit-Remaining-Day": String(limit.dayLeft) };
}

/** The route handler of one endpoint. */
export function apiRoute(endpoint: ApiEndpoint, handler: ApiEndpointHandler, deps: () => ApiDeps) {
  return async (request: Request, extra?: { params?: Promise<Record<string, string>> }): Promise<Response> => {
    const d = deps(), started = performance.now();
    const key = bearerKey(request);
    const refused = () => new Response(errorBody("unauthorized", "Lipsește cheia sau nu e validă. Trimite antetul „Authorization: Bearer <cheie>”. Cheile se cer la cinecastiga.ro/api."),
      { status: 401, headers: { ...BASE_HEADERS, "WWW-Authenticate": "Bearer" } });
    if (!key) return refused();
    let caller: ApiCaller | null;
    try { caller = await callerOf(d, apiKeyHash(key)); } catch (error) {
      if (!(error instanceof ApiBusyError)) d.log(error);
      return new Response(errorBody("error", "Cheia nu a putut fi verificată acum. Încearcă din nou peste puțin."), { status: 503, headers: { ...BASE_HEADERS, "Retry-After": "5" } });
    }
    if (!caller) return refused();

    const done = (outcome: ApiOutcome, response: Response) => { recordUsage(d.store, caller.id, endpoint, outcome, performance.now() - started, d.now()); return response; };
    const limits = { perMinute: caller.perMinute, perDay: caller.perDay };
    // After a restart the day's count starts from the traffic counters, so a restart never hands out a second day's worth.
    if (needsDaySeed(caller.id)) {
      try { seedDay(caller.id, limits, await d.store.usedToday(caller.id, d.now()), d.now()); } catch (error) { d.log(error); seedDay(caller.id, limits, 0, d.now()); }
    }
    const limit = takeRequest(caller.id, limits, d.now());
    const headers: Record<string, string> = { ...BASE_HEADERS, ...limitHeaders(caller, limit) };
    if (!limit.ok) {
      const message = limit.by === "day"
        ? `Ai atins limita de ${caller.perDay.toLocaleString("ro-RO")} de cereri pe zi. Numărătoarea reîncepe la miezul nopții, ora României.`
        : `Ai atins limita de ${caller.perMinute} de cereri pe minut. Încearcă din nou peste ${limit.retryAfter} s.`;
      return done("limited", new Response(errorBody("rate_limited", message), { status: 429, headers: { ...headers, "Retry-After": String(limit.retryAfter) } }));
    }

    try {
      const version = await d.version();
      headers["X-Data-Version"] = version.version;
      const url = new URL(request.url);
      const plan = handler({ url, caller, version, limit }, (await extra?.params) ?? {});
      const name = plan.cacheKey === null ? null : `${endpoint}?${plan.cacheKey}`;
      const etag = name === null ? null : `"${version.version}.${createHash("sha256").update(name).digest("hex").slice(0, 16)}"`;
      if (etag) {
        headers.ETag = etag;
        const held = (request.headers.get("if-none-match") ?? "").split(",").map((t) => t.trim().replace(/^W\//, ""));
        if (held.includes(etag)) return done("not_modified", new Response(null, { status: 304, headers }));
      }
      const kept = name === null ? undefined : box().answers.get(version.version, name);
      if (kept) return done("ok", new Response(kept.body, { status: 200, headers }));
      const body = JSON.stringify({ data_version: version.version, updated_at: version.updatedAt, ...(await plan.produce()) });
      if (name !== null && etag) box().answers.set(version.version, name, { etag, body });
      return done("ok", new Response(body, { status: 200, headers }));
    } catch (error) {
      if (error instanceof ApiError) return done(error.code, new Response(errorBody(error.code, error.message), { status: error.status, headers }));
      // A read the database stopped at its time limit (57014) is the same answer as a full gate: come back shortly.
      if (error instanceof ApiBusyError || (error as { code?: string } | null)?.code === "57014") return done("busy", new Response(errorBody("busy", "Serverul e ocupat. Încearcă din nou peste câteva secunde."), { status: 503, headers: { ...headers, "Retry-After": "3" } }));
      d.log(error);
      return done("error", new Response(errorBody("error", "Răspunsul nu a putut fi pregătit. Încearcă din nou peste puțin."), { status: 500, headers }));
    }
  };
}
