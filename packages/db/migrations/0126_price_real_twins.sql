-- Owner, 10 December 2026: „Ajustare la inflație”. With the switch on, sums of several records are shown at the prices
-- of the base year („lei 2025”): each record's value times the factor of its own year (INS annual consumer price
-- index, compounded; packages/domain/src/price-index.ts). Where a mart keeps the year the site computes this when it
-- reads. Three marts keep sums of several years without the year, so processing stores the adjusted reading beside
-- each sum, as a twin named `<sum>_real`, with the base year it was computed for in `price_base_year`. The site trusts
-- a twin only while that year equals the base year of its code; otherwise the surface says „neajustat”.
--
-- A twin is our computation, never a source value, and never replaces the sum beside it. Nothing compared with a
-- legal threshold, no signal and no score reads it.
--
-- entity_flags (risk profiles): rebuilt by full runs (weekly). total_ron_real and price_base_year stay null until the
-- first full run after this migration.
-- log_total_ron_real is to total_ron_real what log_total_ron (0085) is to total_ron: Ask's risk scatter bins every
-- profile by the logarithm of its sum, and on numeric that costs ~0.6 s per pass over the 154k supplier profiles
-- (38 ms from the stored column; local copy, 10 December 2026). PostgreSQL computes it on every insert and update,
-- so it cannot drift from the twin; 0 while the twin is null, as log_total_ron is for a null sum. Adding it rewrites
-- the table (~173k rows; 2.3 s on a copy of the local table) under ACCESS EXCLUSIVE inside the deploy transaction,
-- as 0085 did; the three columns go in one statement, so in one rewrite.
ALTER TABLE "marts"."entity_flags"
  ADD COLUMN IF NOT EXISTS "total_ron_real" numeric,
  ADD COLUMN IF NOT EXISTS "price_base_year" integer,
  ADD COLUMN IF NOT EXISTS "log_total_ron_real" numeric GENERATED ALWAYS AS (log(greatest(coalesce(total_ron_real, 0), 1))) STORED;--> statement-breakpoint
COMMENT ON COLUMN "marts"."entity_flags"."total_ron_real" IS 'Our computation, not a source value: the sum beside it at the prices of price_base_year (INS annual consumer price index, compounded; each record by its own year, the year in progress and undated records unadjusted), rounded to 2 decimals.';--> statement-breakpoint
COMMENT ON COLUMN "marts"."entity_flags"."price_base_year" IS 'The base year the *_real sums of this row were computed for. The site trusts them only while it equals the base year of its code.';--> statement-breakpoint
COMMENT ON COLUMN "marts"."entity_flags"."log_total_ron_real" IS 'Generated from total_ron_real, as log_total_ron is from total_ron: our computation, to be read only while price_base_year equals the base year of the code.';--> statement-breakpoint
-- supplier_dependency (the radiography's relations) is not migration-owned: every run drops it and creates it again
-- (apps/ingestion/src/flags/radiografie.ts), from this release on with the twins and their comments. Where the table
-- exists, the columns are added empty so the site can name them between this deploy and the first run after it.
ALTER TABLE IF EXISTS "marts"."supplier_dependency"
  ADD COLUMN IF NOT EXISTS "v_here_real" numeric,
  ADD COLUMN IF NOT EXISTS "da_here_real" numeric,
  ADD COLUMN IF NOT EXISTS "v_all_real" numeric,
  ADD COLUMN IF NOT EXISTS "v_total_real" numeric,
  ADD COLUMN IF NOT EXISTS "v_da_real" numeric,
  ADD COLUMN IF NOT EXISTS "c_frame_real" numeric,
  ADD COLUMN IF NOT EXISTS "c_plain_real" numeric,
  ADD COLUMN IF NOT EXISTS "price_base_year" integer;
-- data_coverage (the inventory) keeps its sums as keys of a JSON observation: its twins (`<key>_real`) and its
-- `price_base_year` are keys too, written by every run; nothing to migrate.
