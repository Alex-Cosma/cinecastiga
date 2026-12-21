-- An offline direct acquisition that repeats a contract from a procedure (owner, 20 December 2026). Some institutions
-- publish an award notice of a direct acquisition for a contract they also published under its procedure (own norms,
-- simplified procedure, negotiation without publication): the same institution, the same firm and exactly the same
-- value, days apart. The contract is the one counted; `contract_twin_id` names it on the notice, which then stays out
-- of totals like a notice that repeats a catalogue record (catalog_twin_da_id). The marts stage sets it each run, from
-- the contracts it counts (linkDaAwardContractTwins). No index: the links are a few hundred among the notices, which
-- their own partial index (direct_acquisitions_award_notice_uq) already finds, and an index build would lock the
-- acquisitions of the open site.
ALTER TABLE "core"."direct_acquisitions" ADD COLUMN IF NOT EXISTS "contract_twin_id" bigint;--> statement-breakpoint
COMMENT ON COLUMN "core"."direct_acquisitions"."contract_twin_id" IS 'Award notices only: the id (table contracts) of a counted contract of the same authority and supplier whose value equals the notice''s (at least 1,000 lei), dated at most 30 days from the notice''s publication. Such a notice stays out of totals.';
