-- Owner, 21 December 2026: whatever stays out of the totals is still listed on the institution's and the firm's page,
-- in „În afara totalurilor”, with the reason in a column of its own. The contracts have their rows already
-- (marts.contracts_outside_totals, marts.contract_transactions_held); this table holds the direct acquisitions:
--   * an accepted catalogue offer or a published notice without a value above zero ('no_value');
--   * one above 2,000,000 lei, while that bound stands ('over_bound'), or, once an administrator has taken it out,
--     the kind of evidence of the decision ('corrected', 'republished', 'aberrant'; app.da_value_decisions);
--   * a notice that repeats a catalogue acquisition ('catalog_twin', 'catalog_list') or a contract from a procedure
--     ('contract_twin'): until now such a notice appeared on no entity page.
-- One row per acquisition, written again by every processing run in the marts stage. `ref_da_id` is the public id of
-- the acquisition it repeats or that corrects it, `ref_contract_nat_id` the public id of the contract it repeats;
-- `note` is the administrator's written reason.
CREATE TABLE "marts"."da_outside_totals" (
	"sicap_da_id" bigint PRIMARY KEY NOT NULL,
	"authority_id" bigint NOT NULL,
	"supplier_id" bigint,
	"authority_name" text,
	"supplier_name" text,
	"title" text,
	"cpv_code" text,
	"cpv_name" text,
	"acquisition_type" text,
	"value_ron" numeric,
	"record_date" text,
	"offline" boolean NOT NULL,
	"reason" text NOT NULL,
	"ref_da_id" bigint,
	"ref_contract_nat_id" bigint,
	"note" text,
	CONSTRAINT "da_outside_totals_reason" CHECK ("marts"."da_outside_totals"."reason" in ('no_value','over_bound','corrected','republished','aberrant','catalog_twin','catalog_list','contract_twin'))
);--> statement-breakpoint
CREATE INDEX "dot_authority_idx" ON "marts"."da_outside_totals" USING btree ("authority_id","record_date");--> statement-breakpoint
CREATE INDEX "dot_supplier_idx" ON "marts"."da_outside_totals" USING btree ("supplier_id","record_date");
