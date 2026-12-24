-- Owner, 21 December 2026: a direct acquisition of any size counts in the totals, from the catalogue or offline alike;
-- one leaves them only by an administrator's decision on its value (app.da_value_decisions, migration 0132). With this
-- change the bound of 2,000,000 lei is lifted. As with the contracts held for their value, an acquisition taken out
-- is not written to the read model (marts.da_transactions); it is listed in marts.da_outside_totals with the reason.
-- So every reader counts with `closing_value > 0` alone.
--
-- Until the first publication built by the new code, the read model keeps the reading its totals were built with:
-- the acquisitions above 2,000,000 lei leave it here (they are already listed in marts.da_outside_totals, as
-- 'over_bound' or with the decision's reason). The site's live sums then agree with that publication's rollups.
DELETE FROM "marts"."da_transactions" WHERE (- "closing_value") < -2000000;
