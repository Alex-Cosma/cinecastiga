import { sql } from "drizzle-orm";
import { bigint, check, index, integer, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { appSchema } from "./app.js";
import { authUsers } from "./auth.js";

/**
 * The keys of the public API (owner, 9 December 2026): an administrator makes one for a developer who asked. The key
 * itself is shown once and never stored: `key_hash` is its SHA-256, `prefix` its first characters, by which the
 * administrator tells keys apart. `per_minute` and `per_day` are the key's own request limits. A revoked or expired key
 * answers nothing; its row and its traffic stay.
 */
export const apiKeys = appSchema.table("api_keys", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  contact: text("contact"),
  prefix: text("prefix").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  perMinute: integer("per_minute").notNull(),
  perDay: integer("per_day").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  createdBy: text("created_by").references(() => authUsers.id, { onDelete: "set null" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
}, t => [
  check("api_keys_name_check", sql`length(${t.name}) between 2 and 80`),
  check("api_keys_contact_check", sql`${t.contact} is null or length(${t.contact}) between 3 and 200`),
  check("api_keys_prefix_check", sql`${t.prefix} ~ '^cc_[A-Za-z0-9]{8}$'`),
  check("api_keys_hash_check", sql`${t.keyHash} ~ '^[0-9a-f]{64}$'`),
  check("api_keys_limits_check", sql`${t.perMinute} between 1 and 600 and ${t.perDay} between 1 and 200000`),
]);

/**
 * A key's traffic, as counters: one row per key, hour (its start, UTC), endpoint and outcome. No request is kept on
 * its own and nothing about the caller's network. `ms_total` is the time the answers took, for an average.
 */
export const apiUsage = appSchema.table("api_usage", {
  keyId: uuid("key_id").notNull().references(() => apiKeys.id, { onDelete: "cascade" }),
  hour: timestamp("hour", { withTimezone: true }).notNull(),
  endpoint: text("endpoint").notNull(),
  outcome: text("outcome").notNull(),
  requests: integer("requests").notNull(),
  msTotal: bigint("ms_total", { mode: "number" }).notNull(),
}, t => [
  primaryKey({ columns: [t.keyId, t.hour, t.endpoint, t.outcome] }),
  index("api_usage_hour_idx").on(t.hour),
  check("api_usage_outcome_check", sql`${t.outcome} in ('ok','not_modified','bad_request','not_found','limited','busy','error')`),
  check("api_usage_counts_check", sql`${t.requests} > 0 and ${t.msTotal} >= 0`),
]);
