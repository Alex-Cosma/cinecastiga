-- Owner, 15 December 2026: contracts with several winners. A firm's own total is two facts: what it won alone and the
-- whole value of the contracts it won with other winners. The equal split (`closing_value`, and every sum of it:
-- `total_ron_split`, `total_ron_full`, `total_ron`) keeps its meaning and its values: it is what makes parts add up to
-- a whole, and what signals and the score read. The new columns stand beside those sums; nothing is repurposed.
--
-- For a firm row: won alone = total_ron_split - joint_ron_part, won with other winners = joint_ron_full, both
-- together = total_ron_split - joint_ron_part + joint_ron_full. Firm numbers are not additive across firms: the whole
-- value of one contract is in the row of each of its winners.
--
-- The three tables are truncated and filled by every run (marts stage). Until the first run after this migration the
-- columns read 0, so every total reads as it did before. A constant default adds no rewrite.
ALTER TABLE "marts"."entity_profile"
  ADD COLUMN IF NOT EXISTS "joint_ron_part" numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "joint_ron_full" numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "n_contracts_joint" integer NOT NULL DEFAULT 0;--> statement-breakpoint
COMMENT ON COLUMN "marts"."entity_profile"."joint_ron_part" IS 'The part of total_ron_split that is estimated equal shares of contracts with several winners (SEAP publishes no part per winner). 0 where there is none.';--> statement-breakpoint
COMMENT ON COLUMN "marts"."entity_profile"."joint_ron_full" IS 'The whole value of the contracts with several winners, once per row of the entity: what a firm won with other winners. Not additive across firms; on an institution row a contract is added once per winner, so it means nothing there.';--> statement-breakpoint
COMMENT ON COLUMN "marts"."entity_profile"."n_contracts_joint" IS 'How many of n_contracts have several winners.';--> statement-breakpoint
ALTER TABLE "marts"."entity_top_partners"
  ADD COLUMN IF NOT EXISTS "joint_ron_part" numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "joint_ron_full" numeric NOT NULL DEFAULT 0;--> statement-breakpoint
COMMENT ON COLUMN "marts"."entity_top_partners"."joint_ron_part" IS 'The part of total_ron that is estimated equal shares of contracts with several winners.';--> statement-breakpoint
COMMENT ON COLUMN "marts"."entity_top_partners"."joint_ron_full" IS 'The whole value of the pair''s contracts with several winners, once per row: on a firm row, what it won from this institution with other winners.';--> statement-breakpoint
ALTER TABLE "marts"."top_entities"
  ADD COLUMN IF NOT EXISTS "joint_ron_part" numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "joint_ron_full" numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "n_contracts_joint" integer NOT NULL DEFAULT 0;--> statement-breakpoint
COMMENT ON COLUMN "marts"."top_entities"."rank" IS 'Institutions by total_ron_full. Firms, from the first run after migration 0127, by what they won alone plus the whole value of what they won with other winners (total_ron_full - joint_ron_part + joint_ron_full).';--> statement-breakpoint
-- supplier_dependency (the radiography's relations) is not migration-owned: every run drops it and creates it again
-- (apps/ingestion/src/flags/radiografie.ts), from this release on with the firm's portfolio split the same way: the
-- part of v_total that is shares of contracts with several winners, the whole value of those contracts, and both at
-- the base year's prices (the `_real` practice of 0126: trusted only while price_base_year is the code's). Where the
-- table exists, the columns are added empty so the site can name them between this deploy and the first run after it.
ALTER TABLE IF EXISTS "marts"."supplier_dependency"
  ADD COLUMN IF NOT EXISTS "v_total_joint_part" numeric,
  ADD COLUMN IF NOT EXISTS "v_total_joint_full" numeric,
  ADD COLUMN IF NOT EXISTS "v_total_joint_part_real" numeric,
  ADD COLUMN IF NOT EXISTS "v_total_joint_full_real" numeric;
-- The rollups (marts.agg_*) are created again by every run with their new columns (vj_part, vj_full, nj, nc;
-- packages/db/src/joint-contracts.ts); nothing to migrate. The site probes for the columns before it names them.
