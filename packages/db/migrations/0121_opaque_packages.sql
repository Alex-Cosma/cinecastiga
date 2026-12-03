-- Owner, 3 December 2026: „pachet fără detalii”. A direct purchase of goods written in SEAP as packages (every line
-- has the quantity 1 and is a „pachet” or a „lot”, by its name or its unit) shows neither its products nor their
-- prices. The site says so on the purchase, in the lists, and as a share on the institution's and the firm's page.
-- A description of the record, not a signal: no score reads it, and the value stays in every total.
--
-- marts.da_transactions.package: set by every processing run (packages/db/src/opaque-packages.ts); false until the
-- first run after this migration.
-- marts.entity_packages: by institution or firm and year, the counted direct purchases of goods and the packages among
-- them; written again by every run, empty until the first one.
ALTER TABLE "marts"."da_transactions" ADD COLUMN "package" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE TABLE "marts"."entity_packages" (
	"entity_id" bigint NOT NULL,
	"role" text NOT NULL,
	"year" integer NOT NULL,
	"goods_n" integer NOT NULL,
	"goods_value" numeric NOT NULL,
	"package_n" integer NOT NULL,
	"package_value" numeric NOT NULL,
	CONSTRAINT "entity_packages_entity_id_role_year_pk" PRIMARY KEY("entity_id","role","year")
);
