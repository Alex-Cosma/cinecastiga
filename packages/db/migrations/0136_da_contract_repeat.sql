-- Owner, 24 December 2026: a published notice of a direct acquisition that has the same institution, firm and value
-- as a contract from a procedure, but lies further from it than the 30 days of the automatic rule (migration 0131),
-- comes in front of the administrator in Admin → Valori. Decided record by record, it leaves the totals with a reason
-- of its own, 'contract_repeat' („Repetă un contract din procedură”), and the contract stays counted.
-- The review keeps the contract found (its public id and the days between the two) beside the other evidence.
ALTER TABLE "app"."da_value_decisions" DROP CONSTRAINT "da_value_reason";--> statement-breakpoint
ALTER TABLE "app"."da_value_decisions" ADD CONSTRAINT "da_value_reason" CHECK ("app"."da_value_decisions"."reason" in ('corrected','republished','aberrant','contract_repeat'));--> statement-breakpoint
ALTER TABLE "marts"."da_value_review" DROP CONSTRAINT "da_value_review_reason";--> statement-breakpoint
ALTER TABLE "marts"."da_value_review" ADD CONSTRAINT "da_value_review_reason" CHECK ("marts"."da_value_review"."reason" in ('corrected','republished','aberrant','contract_repeat'));--> statement-breakpoint
ALTER TABLE "marts"."da_value_review" ADD COLUMN "contract_twin_nat_id" bigint;--> statement-breakpoint
ALTER TABLE "marts"."da_value_review" ADD COLUMN "contract_twin_days" integer;--> statement-breakpoint
ALTER TABLE "marts"."da_outside_totals" DROP CONSTRAINT "da_outside_totals_reason";--> statement-breakpoint
ALTER TABLE "marts"."da_outside_totals" ADD CONSTRAINT "da_outside_totals_reason" CHECK ("marts"."da_outside_totals"."reason" in ('no_value','over_bound','corrected','republished','aberrant','contract_repeat','catalog_twin','catalog_list','contract_twin'));
