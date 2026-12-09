/*
 * The public API (owner, 9 December 2026): data for developers of other watchdog sites, by key. What the server, the
 * administrator's page and the documentation share. Decisions: keys are made by hand for whoever asks; every key sees
 * the whole country; 60 requests a minute and 5.000 a day unless the administrator sets other limits; no natural
 * persons in any answer.
 */

export const API_VERSION = "v1";
export const API_BASE = `/api/${API_VERSION}`;

export const API_ENDPOINTS = ["status", "localities", "institutions", "institution", "signals", "signal-types"] as const;
export type ApiEndpoint = (typeof API_ENDPOINTS)[number];
/** The endpoint as its address writes it, for the documentation and the administrator's table. */
export const API_ENDPOINT_PATH: Record<ApiEndpoint, string> = {
  status: "/status", localities: "/localities", institutions: "/institutions", institution: "/institutions/{cui}",
  signals: "/signals", "signal-types": "/signal-types",
};

/** How a request ended, as the traffic counters keep it. `limited` and the two refusals before it never reach the data. */
export const API_OUTCOMES = ["ok", "not_modified", "bad_request", "not_found", "limited", "busy", "error"] as const;
export type ApiOutcome = (typeof API_OUTCOMES)[number];
export const API_OUTCOME_LABEL: Record<ApiOutcome, string> = {
  ok: "Răspunsuri", not_modified: "Nemodificate", bad_request: "Cereri greșite", not_found: "Negăsite",
  limited: "Peste limită", busy: "Ocupat", error: "Erori",
};

export const API_DEFAULT_PER_MINUTE = 60;
export const API_DEFAULT_PER_DAY = 5000;
export const API_MAX_PER_MINUTE = 600;
export const API_MAX_PER_DAY = 200_000;

export const API_PAGE_DEFAULT = 100;
export const API_PAGE_MAX = 500;

/** A key: `cc_` and 40 letters and digits (about 238 bits). Its first eleven characters are the prefix the administrator sees. */
export const API_KEY_PATTERN = /^cc_[A-Za-z0-9]{40}$/;
export const API_KEY_PREFIX_LENGTH = 11;

export type ApiKeyState = "active" | "expired" | "revoked";
/** A key as the administrator's page lists it. The key itself is never here: it is shown once, when made. */
export interface ApiKeyEntry {
  id: string; name: string; contact: string | null; prefix: string; perMinute: number; perDay: number;
  createdAt: string; expiresAt: string | null; revokedAt: string | null; lastUsedAt: string | null; state: ApiKeyState;
  /** The last Romanian day the key works, `YYYY-MM-DD`, as the form shows it. */
  expiresOn: string | null;
  /** Requests counted against the day's limit today (Romanian day), and all requests of the last 7 and 30 days. */
  today: number; week: number; month: number;
  /** Requests refused for the limit, and answers that failed, in the last 7 days. */
  limitedWeek: number; errorsWeek: number;
}
export interface ApiUsageDay { day: string; endpoint: ApiEndpoint; outcome: ApiOutcome; requests: number; ms: number }
export interface ApiKeyInput { name: string; contact: string | null; perMinute: number; perDay: number; expiresAt: string | null }

const FORM_ERROR = { error: "Verifică formularul și încearcă din nou." };
const limit = (raw: unknown, max: number): number | null => typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= max ? raw : null;

/** What the administrator's form sends for a new key, or for a change of an existing one. */
export function apiKeyInput(raw: unknown): ApiKeyInput | { error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return FORM_ERROR;
  const v = raw as Record<string, unknown>;
  const name = typeof v.name === "string" ? v.name.trim().replace(/\s+/g, " ") : "";
  if (name.length < 2 || name.length > 80) return { error: "Scrie al cui e cheia, în 2–80 de caractere." };
  const contact = typeof v.contact === "string" ? v.contact.trim().replace(/\s+/g, " ") : "";
  if (contact && (contact.length < 3 || contact.length > 200)) return { error: "Contactul are 3–200 de caractere, sau rămâne gol." };
  const perMinute = limit(v.perMinute, API_MAX_PER_MINUTE), perDay = limit(v.perDay, API_MAX_PER_DAY);
  if (perMinute === null) return { error: `Limita pe minut e un număr între 1 și ${API_MAX_PER_MINUTE}.` };
  if (perDay === null) return { error: `Limita pe zi e un număr între 1 și ${API_MAX_PER_DAY.toLocaleString("ro-RO")}.` };
  if (perDay < perMinute) return { error: "Limita pe zi nu poate fi sub cea pe minut." };
  let expiresAt: string | null = null;
  if (v.expiresAt !== undefined && v.expiresAt !== null && v.expiresAt !== "") {
    if (typeof v.expiresAt !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v.expiresAt) || Number.isNaN(Date.parse(`${v.expiresAt}T00:00:00Z`))) return { error: "Data expirării e o zi, sau rămâne goală." };
    expiresAt = v.expiresAt;
  }
  return { name, contact: contact || null, perMinute, perDay, expiresAt };
}

export function apiKeyState(row: { revokedAt: string | null; expiresAt: string | null }, now = new Date()): ApiKeyState {
  if (row.revokedAt) return "revoked";
  return row.expiresAt && new Date(row.expiresAt) <= now ? "expired" : "active";
}
