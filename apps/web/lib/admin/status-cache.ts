/**
 * Slow, slowly changing parts of the administration's status, kept in the web process (owner, 14 November 2026: the
 * admin tabs took ~17 s to load, ~11 s of it the recovery forecast reading every task of the batch).
 *
 * A reader never waits (owner, 5 December 2026: the memory is empty after every restart of the site and after half an
 * hour without a visit, so nearly every visit waited for the slowest read, 12 to 30 s). A value younger than its TTL is
 * served as is; an older one is served while one background read replaces it; with no value, or one too old to show,
 * the reader gets nothing, the read starts in the background and the page asks again. Concurrent readers share a
 * single load. `at` is when the value was read, so a page can say so.
 */
interface Entry { value: unknown; at: number; pending?: Promise<void> }
export interface Cached<T> { value: T; at: number }

const g = globalThis as unknown as { adminStatusCache?: Map<string, Entry> };
const store = () => g.adminStatusCache ??= new Map();

/** Past this many TTLs a stale value is no longer served: yesterday's count must not be read as today's. */
const MAX_STALE_TTLS = 6;

export function cachedPeek<T>(key: string, ttlMs: number, load: () => Promise<T>, now: () => number = Date.now): Cached<T> | undefined {
  const entries = store(), entry = entries.get(key);
  const age = entry && entry.at !== 0 ? now() - entry.at : Infinity;
  if (age <= ttlMs) return { value: entry!.value as T, at: entry!.at };
  if (!entry?.pending) {
    // A failed read leaves what was there; the next reader starts another.
    const pending = load().then(value => { entries.set(key, { value, at: now() }); }, () => {
      const kept = entries.get(key);
      if (kept) delete kept.pending;
    });
    entries.set(key, { value: entry?.value, at: entry?.at ?? 0, pending });
  }
  return age > ttlMs * MAX_STALE_TTLS ? undefined : { value: entry!.value as T, at: entry!.at };
}

/** Tests only. */
export function clearStatusCache() { store().clear(); }
