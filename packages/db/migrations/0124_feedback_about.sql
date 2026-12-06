-- Owner, 6 December 2026: an author can write again about a message that was answered or closed („Scrie din nou despre
-- asta”). The new message keeps which one it follows, so the administrator sees the two together. The tie is made
-- only when the sender proves the earlier message is theirs (its key, or the same account).
ALTER TABLE "app"."feedback" ADD COLUMN "about_id" uuid REFERENCES "app"."feedback"("id") ON DELETE SET NULL;
