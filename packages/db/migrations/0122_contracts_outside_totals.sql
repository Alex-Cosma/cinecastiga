-- Owner, 6 December 2026: „În afara totalurilor”. A visitor did not find an award notice in a firm's list: the lists on
-- an institution's and a firm's page show only what the totals count (contracts and call-offs). A framework agreement
-- is a ceiling, not a purchase; a publication whose SEAP type and title contradict each other is not guessed. Both
-- stay out of every total, as before, and are now listed in a list of their own, each saying why.
--
-- marts.contracts_outside_totals: one row per publication and winner, the value as declared (never a share); written
-- again by every processing run (packages/db/src/contracts-outside.ts), empty until the first one.
CREATE TABLE "marts"."contracts_outside_totals" (
	"contract_id" bigint NOT NULL,
	"supplier_id" bigint NOT NULL,
	"nat_id" bigint,
	"ca_notice_id" bigint,
	"notice_no" text,
	"authority_id" bigint NOT NULL,
	"authority_name" text,
	"supplier_name" text,
	"title" text,
	"cpv_code" text,
	"cpv_name" text,
	"procedure_type" text,
	"value_ron" numeric NOT NULL,
	"n_winners" integer DEFAULT 1 NOT NULL,
	"contract_date" text,
	"kind" text NOT NULL,
	CONSTRAINT "contracts_outside_totals_contract_id_supplier_id_pk" PRIMARY KEY("contract_id","supplier_id")
);--> statement-breakpoint
CREATE INDEX "cot_authority_idx" ON "marts"."contracts_outside_totals" USING btree ("authority_id","contract_date");--> statement-breakpoint
CREATE INDEX "cot_supplier_idx" ON "marts"."contracts_outside_totals" USING btree ("supplier_id","contract_date");
