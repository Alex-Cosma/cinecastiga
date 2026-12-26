-- Owner, 23 December 2026 (contract-reporting-9): frameworks recorded as contracts in notices whose call-offs carry
-- no mark either. The total SEAP writes on an award notice leaves the frameworks out; where it equals, to the leu,
-- the publications other than the first and largest of each lot, and the notice's offers agree, those are the
-- frameworks (packages/db/src/contract-reporting.ts buildNoticeFrameworks, rule 'notice_others'). The table gains
-- that rule; its rows are written again by every run's marts stage, and the first run after this migration is a full one.
ALTER TABLE "marts"."contract_notice_frameworks" DROP CONSTRAINT "contract_notice_frameworks_rule";--> statement-breakpoint
ALTER TABLE "marts"."contract_notice_frameworks" ADD CONSTRAINT "contract_notice_frameworks_rule" CHECK ("marts"."contract_notice_frameworks"."rule" in ('notice_total','title','notice_others'));
