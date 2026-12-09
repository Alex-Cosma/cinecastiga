/*
 * A key's two request limits, kept in the server's memory. Per minute: a bucket that holds `perMinute` requests and
 * refills evenly, so a caller may burst up to the limit and then goes at the limit's pace. Per day: a count that starts
 * again at midnight, Romanian time; after a restart it is read back from the traffic counters (`seedDay`).
 */

export interface KeyLimits { perMinute: number; perDay: number }
export interface LimitAnswer {
  ok: boolean;
  /** Which limit refused, when one did. */
  by: "minute" | "day" | null;
  /** Seconds until a request can pass again. */
  retryAfter: number;
  minuteLeft: number; dayLeft: number;
}

interface Bucket { tokens: number; at: number; day: string; used: number; seeded: boolean }
const state = new Map<string, Bucket>();

const RO_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Bucharest", year: "numeric", month: "2-digit", day: "2-digit" });
/** The Romanian calendar day of a moment, `YYYY-MM-DD`. */
export const romanianDay = (now: Date): string => RO_DAY.format(now);

/** The moment the Romanian day of `now` began. Romania's offset is whole hours, so the search goes hour by hour. */
export function romanianDayStart(now: Date): Date {
  const day = romanianDay(now);
  const start = new Date(now);
  start.setUTCMinutes(0, 0, 0);
  while (romanianDay(new Date(start.getTime() - 3_600_000)) === day) start.setTime(start.getTime() - 3_600_000);
  return start;
}
/** Seconds until the next Romanian midnight. */
export function secondsToRomanianMidnight(now: Date): number {
  const day = romanianDay(now);
  const next = new Date(now);
  next.setUTCMinutes(0, 0, 0);
  do next.setTime(next.getTime() + 3_600_000); while (romanianDay(next) === day);
  return Math.max(1, Math.ceil((next.getTime() - now.getTime()) / 1000));
}

function bucket(keyId: string, limits: KeyLimits, now: Date): Bucket {
  const day = romanianDay(now);
  let b = state.get(keyId);
  if (!b) { b = { tokens: limits.perMinute, at: now.getTime(), day, used: 0, seeded: false }; state.set(keyId, b); }
  if (b.day !== day) { b.day = day; b.used = 0; b.seeded = true; }
  // A limit the administrator lowered takes effect at once; a raised one fills as time passes.
  b.tokens = Math.min(limits.perMinute, b.tokens + ((now.getTime() - b.at) / 60_000) * limits.perMinute);
  b.at = now.getTime();
  return b;
}

/** Does the day's count of this key still have to be read from the traffic counters? True once after a restart. */
export const needsDaySeed = (keyId: string): boolean => !state.get(keyId)?.seeded;
/** Sets today's count from the counters, unless requests counted meanwhile already passed it. */
export function seedDay(keyId: string, limits: KeyLimits, used: number, now = new Date()): void {
  const b = bucket(keyId, limits, now);
  if (!b.seeded) { b.used = Math.max(b.used, used); b.seeded = true; }
}

/** Counts one request against both limits, or refuses it and counts nothing. */
export function takeRequest(keyId: string, limits: KeyLimits, now = new Date()): LimitAnswer {
  const b = bucket(keyId, limits, now);
  const left = () => ({ minuteLeft: Math.max(0, Math.floor(b.tokens)), dayLeft: Math.max(0, limits.perDay - b.used) });
  if (b.used >= limits.perDay) return { ok: false, by: "day", retryAfter: secondsToRomanianMidnight(now), ...left() };
  if (b.tokens < 1) return { ok: false, by: "minute", retryAfter: Math.max(1, Math.ceil(((1 - b.tokens) * 60) / limits.perMinute)), ...left() };
  b.tokens -= 1;
  b.used += 1;
  return { ok: true, by: null, retryAfter: 0, ...left() };
}

/** Forgets every count (tests) or one key's (a key made anew). */
export function resetLimits(keyId?: string): void {
  if (keyId) state.delete(keyId); else state.clear();
}
