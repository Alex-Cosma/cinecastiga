-- Owner, 5–6 December 2026: a message sent through „Feedback” becomes a ticket. The administrator gives it a state and
-- an answer; only its author reads them: through a key kept in the author's browser (the same key is the private link
-- shown after sending), or in the account when the author was signed in. An e-mail address is optional, serves one
-- purpose (the notice that an answer exists) and is erased when the ticket is closed.
--
-- Messages sent before this migration keep no key: nobody can be shown their answer, as they were told on sending.
ALTER TABLE "app"."feedback"
  ADD COLUMN "status" text NOT NULL DEFAULT 'new',
  ADD COLUMN "reply" text,
  ADD COLUMN "updated_at" timestamp with time zone,
  ADD COLUMN "access_key" text,
  ADD COLUMN "user_id" text REFERENCES "auth"."users"("id") ON DELETE SET NULL,
  ADD COLUMN "notify_email" text,
  ADD COLUMN "notified_at" timestamp with time zone,
  ADD CONSTRAINT "feedback_status_check" CHECK ("status" in ('new','working','resolved','declined')),
  ADD CONSTRAINT "feedback_reply_check" CHECK ("reply" is null or length("reply") between 1 and 3000),
  ADD CONSTRAINT "feedback_key_check" CHECK ("access_key" is null or "access_key" ~ '^[A-Za-z0-9_-]{32}$'),
  ADD CONSTRAINT "feedback_email_check" CHECK ("notify_email" is null or length("notify_email") between 6 and 254);
--> statement-breakpoint
CREATE INDEX "feedback_user_idx" ON "app"."feedback" USING btree ("user_id") WHERE "user_id" is not null;
