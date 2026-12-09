import type { ApiKeyStore, UsageDelta } from "./keys";
import type { ApiEndpoint, ApiOutcome } from "./shared";

/*
 * The traffic counters, gathered in memory and written every few seconds: a request never waits for a write and the
 * database sees a handful of small upserts however many requests came. What was gathered since the last write is lost
 * if the server stops, a few seconds of counts.
 */

export const USAGE_FLUSH_MS = 10_000;

interface Pending { keyId: string; hour: number; endpoint: ApiEndpoint; outcome: ApiOutcome; requests: number; ms: number }
const g = globalThis as unknown as { __seapApiUsage?: { pending: Map<string, Pending>; lastUsed: Map<string, Date>; timer: ReturnType<typeof setTimeout> | null; flushing: Promise<void> | null } };
const box = () => g.__seapApiUsage ??= { pending: new Map(), lastUsed: new Map(), timer: null, flushing: null };

/** Counts one request. `store` is where the counters go when the timer fires. */
export function recordUsage(store: ApiKeyStore, keyId: string, endpoint: ApiEndpoint, outcome: ApiOutcome, ms: number, now = new Date()): void {
  const b = box(), hour = Math.floor(now.getTime() / 3_600_000) * 3_600_000, name = `${keyId}|${hour}|${endpoint}|${outcome}`;
  const p = b.pending.get(name);
  if (p) { p.requests += 1; p.ms += ms; } else b.pending.set(name, { keyId, hour, endpoint, outcome, requests: 1, ms });
  b.lastUsed.set(keyId, now);
  schedule(store);
}

/** One timer at a time; it never keeps the process alive. */
function schedule(store: ApiKeyStore): void {
  const b = box();
  if (b.timer) return;
  b.timer = setTimeout(() => { b.timer = null; void flushUsage(store); }, USAGE_FLUSH_MS);
  (b.timer as { unref?: () => void }).unref?.();
}

/** Writes what was gathered. A failed write puts the counts back and is tried again after the same wait. */
export function flushUsage(store: ApiKeyStore): Promise<void> {
  const b = box();
  if (b.flushing) return b.flushing;
  const deltas = [...b.pending.values()], lastUsed = new Map(b.lastUsed);
  b.pending.clear();
  b.lastUsed.clear();
  if (!deltas.length && !lastUsed.size) return Promise.resolve();
  const rows: UsageDelta[] = deltas.map((d) => ({ keyId: d.keyId, hour: new Date(d.hour), endpoint: d.endpoint, outcome: d.outcome, requests: d.requests, ms: d.ms }));
  b.flushing = store.addUsage(rows, lastUsed).catch((error: unknown) => {
    console.error("[api] traffic counters not written:", error instanceof Error ? error.message : String(error));
    for (const d of deltas) {
      const name = `${d.keyId}|${d.hour}|${d.endpoint}|${d.outcome}`, p = b.pending.get(name);
      if (p) { p.requests += d.requests; p.ms += d.ms; } else b.pending.set(name, d);
    }
    for (const [id, at] of lastUsed) if (!b.lastUsed.has(id)) b.lastUsed.set(id, at);
    // Tried again by itself: the counts do not wait for the next request.
    schedule(store);
  }).finally(() => { b.flushing = null; });
  return b.flushing;
}

/** Requests gathered and not written yet (tests). */
export const pendingUsage = (): number => [...box().pending.values()].reduce((n, p) => n + p.requests, 0);
/** Forgets what was gathered and stops the timer (tests). */
export function resetUsage(): void {
  const b = box();
  if (b.timer) clearTimeout(b.timer);
  b.timer = null;
  b.pending.clear();
  b.lastUsed.clear();
}
