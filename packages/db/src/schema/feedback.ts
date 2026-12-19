import { sql } from "drizzle-orm";
import { bigint, check, index, integer, text, timestamp, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { appSchema } from "./app.js";
import { authUsers } from "./auth.js";

/**
 * Messages sent through „Feedback”, as tickets (owner, 5–6 December 2026): the administrator gives each a state and
 * an answer, and only the author reads them. The author is known by `access_key` (kept in the author's browser and in
 * the private link shown after sending) or by `user_id` when signed in; no network identity is kept. `notify_email` is
 * optional, serves the notice that an answer exists and is erased when the ticket is closed. `updated_at` is when the
 * state or the answer last changed. `about_id`: the author's earlier message this one follows („Scrie din nou despre
 * asta”), set only when the sender proved the earlier one is theirs. Since 19 December 2026 a ticket is a conversation
 * (`feedback_messages`): `reply` is the administrator's latest answer, `author_at` when the author last answered back.
 */
export const feedback = appSchema.table("feedback", {
  id: uuid("id").primaryKey(),
  category: text("category").notNull(),
  message: text("message").notNull(),
  sourcePath: text("source_path"),
  createdAt: timestamp("created_at", { withTimezone:true }).notNull().defaultNow(),
  status: text("status").notNull().default("new"),
  reply: text("reply"),
  updatedAt: timestamp("updated_at", { withTimezone:true }),
  accessKey: text("access_key"),
  userId: text("user_id").references(() => authUsers.id, { onDelete:"set null" }),
  notifyEmail: text("notify_email"),
  notifiedAt: timestamp("notified_at", { withTimezone:true }),
  aboutId: uuid("about_id").references(():AnyPgColumn => feedback.id, { onDelete:"set null" }),
  authorAt: timestamp("author_at", { withTimezone:true }),
}, t => [index("feedback_created_idx").on(t.createdAt, t.id),
  index("feedback_user_idx").on(t.userId).where(sql`${t.userId} is not null`),
  check("feedback_category_check", sql`${t.category} in ('data','bug','idea','other')`),
  check("feedback_message_check", sql`length(${t.message}) between 20 and 3000`),
  check("feedback_path_check", sql`${t.sourcePath} is null or (length(${t.sourcePath}) <= 400 and ${t.sourcePath} like '/%')`),
  check("feedback_status_check", sql`${t.status} in ('new','working','resolved','declined')`),
  check("feedback_reply_check", sql`${t.reply} is null or length(${t.reply}) between 1 and 3000`),
  check("feedback_key_check", sql`${t.accessKey} is null or ${t.accessKey} ~ '^[A-Za-z0-9_-]{32}$'`),
  check("feedback_email_check", sql`${t.notifyEmail} is null or length(${t.notifyEmail}) between 6 and 254`)]);

/** A ticket's conversation after its first message (owner, 19 December 2026): the administrator's answers and the
 *  author's, in the order written. */
export const feedbackMessages = appSchema.table("feedback_messages", {
  id: bigint("id", { mode:"bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  feedbackId: uuid("feedback_id").notNull().references(() => feedback.id, { onDelete:"cascade" }),
  author: text("author").notNull(),
  body: text("body").notNull(),
  createdAt: timestamp("created_at", { withTimezone:true }).notNull().defaultNow(),
}, t => [index("feedback_messages_ticket_idx").on(t.feedbackId, t.id),
  check("feedback_messages_author_check", sql`${t.author} in ('admin','author')`),
  check("feedback_messages_body_check", sql`length(${t.body}) between 1 and 3000`)]);

/** Short-lived HMAC buckets, separate from reports; no link to individual messages. */
export const feedbackLimits = appSchema.table("feedback_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone:true }).notNull(),
}, t => [index("feedback_limits_expiry_idx").on(t.expiresAt)]);
