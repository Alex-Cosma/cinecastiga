-- Offline direct acquisitions (owner, 17 December 2026): SEAP's list of award notices for direct acquisitions carries
-- the acquisitions made outside the electronic catalogue, which the catalogue's list never returns. A notice is stored
-- in core.direct_acquisitions beside the catalogue's records, keyed apart from them: `award_notice_id` is the notice's
-- own SEAP id (daAwardNoticeId) and `sicap_da_id` is its negative, so the two SEAP id spaces never collide. `state`
-- keeps the notice's own state ('Publicat'), so every reader that selects accepted catalogue offers
-- (state = 'Oferta acceptata') leaves notices out unless it opts in: signals, score and unit prices do not; totals,
-- tables and pages do.
--
-- Some notices repeat an acquisition already made in the catalogue (the authority published both). Two marks keep
-- those out of the totals: core.da_award_online lists the notice ids SEAP returns under its own filter for catalogue
-- notices (isOnline), and `catalog_twin_da_id` names a catalogue record of the same authority, supplier and value
-- finished at most 60 days before the notice (or 5 days after), for days whose catalogue list is not in yet.
ALTER TABLE "core"."direct_acquisitions"
  ADD COLUMN IF NOT EXISTS "award_notice_id" bigint,
  ADD COLUMN IF NOT EXISTS "contract_object" text,
  ADD COLUMN IF NOT EXISTS "catalog_twin_da_id" bigint;--> statement-breakpoint
COMMENT ON COLUMN "core"."direct_acquisitions"."award_notice_id" IS 'SEAP daAwardNoticeId of an award notice (anunț de atribuire, da-award-list:v1); NULL for a catalogue record. For a notice, sicap_da_id = -award_notice_id.';--> statement-breakpoint
COMMENT ON COLUMN "core"."direct_acquisitions"."contract_object" IS 'Award notices only: the notice''s object (contractObject), as published. A catalogue record''s title stays in its raw document.';--> statement-breakpoint
COMMENT ON COLUMN "core"."direct_acquisitions"."catalog_twin_da_id" IS 'Award notices only: sicap_da_id of an accepted catalogue record of the same authority, supplier and value finished between 60 days before and 5 days after the notice. Such a notice stays out of totals.';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "direct_acquisitions_award_notice_uq" ON "core"."direct_acquisitions" ("award_notice_id") WHERE "award_notice_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "core"."da_award_online" (
  "notice_id" bigint PRIMARY KEY,
  "raw_id" bigint NOT NULL,
  "publication_day" date
);--> statement-breakpoint
COMMENT ON TABLE "core"."da_award_online" IS 'Award notice ids that SEAP lists under its filter for notices of catalogue acquisitions (isOnline = true). Such a notice stays out of totals: the catalogue record is counted.';--> statement-breakpoint
ALTER TABLE "marts"."da_transactions" ADD COLUMN IF NOT EXISTS "award_notice_id" bigint;--> statement-breakpoint
COMMENT ON COLUMN "marts"."da_transactions"."award_notice_id" IS 'Set for an offline direct acquisition (an award notice outside the catalogue): its SEAP notice id; sicap_da_id is its negative. NULL for a catalogue record.';
