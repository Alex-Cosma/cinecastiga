-- Owner, 19 December 2026: a ticket is a conversation. The administrator can answer more than once and the author can
-- answer back; until now a ticket held one answer, which a new one replaced. Every answer is a row here, in the order
-- written. `author`: 'admin' for the administrator, 'author' for whoever sent the ticket (proved by the ticket's key
-- or account, as for reading it).
--
-- "feedback"."reply" stays as the administrator's latest answer: the notice by e-mail tells that one. "author_at" is
-- when the author last wrote in the thread, so the administrator sees which tickets wait for an answer.
CREATE TABLE "app"."feedback_messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY NOT NULL,
	"feedback_id" uuid NOT NULL REFERENCES "app"."feedback"("id") ON DELETE CASCADE,
	"author" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_messages_author_check" CHECK ("author" in ('admin','author')),
	CONSTRAINT "feedback_messages_body_check" CHECK (length("body") between 1 and 3000)
);
--> statement-breakpoint
CREATE INDEX "feedback_messages_ticket_idx" ON "app"."feedback_messages" USING btree ("feedback_id","id");
--> statement-breakpoint
ALTER TABLE "app"."feedback" ADD COLUMN "author_at" timestamp with time zone;
--> statement-breakpoint
-- The answers given so far open their tickets' threads, dated when they were given.
INSERT INTO "app"."feedback_messages"("feedback_id","author","body","created_at")
  SELECT "id",'admin',"reply",coalesce("updated_at","created_at") FROM "app"."feedback" WHERE "reply" is not null;
