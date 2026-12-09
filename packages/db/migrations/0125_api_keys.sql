-- Owner, 9 December 2026: a public API for developers of other watchdog sites, by key. An administrator makes a key
-- for whoever asked; it is shown once and only its SHA-256 is stored. Each key has its own limits per minute and per
-- day, can expire and can be revoked. Its traffic is kept as hourly counters by endpoint and outcome: no request on its
-- own, nothing about the caller's network.
CREATE TABLE "app"."api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"contact" text,
	"prefix" text NOT NULL,
	"key_hash" text NOT NULL,
	"per_minute" integer NOT NULL,
	"per_day" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text REFERENCES "auth"."users"("id") ON DELETE SET NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "api_keys_key_hash_unique" UNIQUE("key_hash"),
	CONSTRAINT "api_keys_name_check" CHECK (length("name") between 2 and 80),
	CONSTRAINT "api_keys_contact_check" CHECK ("contact" is null or length("contact") between 3 and 200),
	CONSTRAINT "api_keys_prefix_check" CHECK ("prefix" ~ '^cc_[A-Za-z0-9]{8}$'),
	CONSTRAINT "api_keys_hash_check" CHECK ("key_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "api_keys_limits_check" CHECK ("per_minute" between 1 and 600 and "per_day" between 1 and 200000)
);
--> statement-breakpoint
CREATE TABLE "app"."api_usage" (
	"key_id" uuid NOT NULL REFERENCES "app"."api_keys"("id") ON DELETE CASCADE,
	"hour" timestamp with time zone NOT NULL,
	"endpoint" text NOT NULL,
	"outcome" text NOT NULL,
	"requests" integer NOT NULL,
	"ms_total" bigint NOT NULL,
	CONSTRAINT "api_usage_key_id_hour_endpoint_outcome_pk" PRIMARY KEY("key_id","hour","endpoint","outcome"),
	CONSTRAINT "api_usage_outcome_check" CHECK ("outcome" in ('ok','not_modified','bad_request','not_found','limited','busy','error')),
	CONSTRAINT "api_usage_counts_check" CHECK ("requests" > 0 and "ms_total" >= 0)
);
--> statement-breakpoint
CREATE INDEX "api_usage_hour_idx" ON "app"."api_usage" USING btree ("hour");
