-- Owner, 21 December 2026: a direct acquisition of any size counts in the totals, from the catalogue or offline alike;
-- one leaves them only by an administrator's decision, with very good evidence that its value is wrong, and is then
-- still listed on the institution's and the firm's page with the reason. Until now a bound of 2,000,000 lei kept 360
-- of them out (26.5 bn lei), real ones included (loans, energy, social services).
--
-- This migration brings the decisions and each run's review; the bound itself is lifted by a later change, after the
-- owner has decided on the acquisitions it holds today.
--
-- app.da_value_decisions: the decisions, by the acquisition's public id (the one in /achizitii/<id>; negative for an
-- award notice). Operator data: read live by the nightly build, never copied or swapped.
--   proposal / decision  'exclude' (out of the totals) or 'keep' (looked at, stays); a row may carry only a proposal;
--   reason               why it is out: 'corrected' (the institution published a correction), 'republished' (the same
--                        institution and firm also published it at another value), 'aberrant' (the amount cannot be
--                        real for the object, for what the pair trades and for the institution's size);
--   note                 the written reason, shown on the site;
--   evidence_da_id       the public id of the acquisition that corrects or repeats this one, if any;
--   source_url           an outside source, if any.
CREATE TABLE "app"."da_value_decisions" (
	"sicap_da_id" bigint PRIMARY KEY NOT NULL,
	"proposal" text,
	"decision" text,
	"reason" text,
	"note" text NOT NULL,
	"evidence_da_id" bigint,
	"source_url" text,
	"proposed_by" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	CONSTRAINT "da_value_decision" CHECK ("app"."da_value_decisions"."decision" in ('exclude','keep')),
	CONSTRAINT "da_value_proposal" CHECK ("app"."da_value_decisions"."proposal" in ('exclude','keep')),
	CONSTRAINT "da_value_reason" CHECK ("app"."da_value_decisions"."reason" in ('corrected','republished','aberrant')),
	CONSTRAINT "da_value_some_answer" CHECK ("app"."da_value_decisions"."decision" is not null or "app"."da_value_decisions"."proposal" is not null),
	CONSTRAINT "da_value_excluded_reason" CHECK (coalesce("app"."da_value_decisions"."decision", "app"."da_value_decisions"."proposal") <> 'exclude' or "app"."da_value_decisions"."reason" is not null)
);--> statement-breakpoint
-- marts.da_value_review: every otherwise counted direct acquisition above 2,000,000 lei and every one with a decision
-- or a proposal, as the last processing run saw it, with what speaks for or against its value: what the same
-- institution and firm trade otherwise, the institution's best year, the firm's best turnover, the estimate, the same
-- pair's record at a value 10, 100, ... times smaller, and a notice of the institution that names this one. One run
-- has one answer: a decision takes effect at the next run. Never emptied between runs (`first_seen_at`).
CREATE TABLE "marts"."da_value_review" (
	"sicap_da_id" bigint PRIMARY KEY NOT NULL,
	"value_ron" numeric NOT NULL,
	"held" boolean NOT NULL,
	"decision" text,
	"reason" text,
	"pair_n" integer DEFAULT 0 NOT NULL,
	"pair_max" numeric,
	"authority_best_year" numeric,
	"supplier_best_turnover" numeric,
	"estimate_ron" numeric,
	"twin_da_id" bigint,
	"twin_factor" integer,
	"correction_da_id" bigint,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "da_value_review_decision" CHECK ("marts"."da_value_review"."decision" in ('exclude','keep')),
	CONSTRAINT "da_value_review_reason" CHECK ("marts"."da_value_review"."reason" in ('corrected','republished','aberrant')),
	CONSTRAINT "da_value_review_held" CHECK ("marts"."da_value_review"."held" = coalesce("marts"."da_value_review"."decision" = 'exclude', false))
);
