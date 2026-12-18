-- SEAP's filter for award notices "from the catalogue" (isOnline) returned no notice for any of the 2,602 publication
-- days asked (18 December 2026), so those lists are no longer planned (collection/advance.ts, da-award-backfill.ts).
-- The ones still waiting, never started, leave the queue. The answered ones stay as they are, with their results and
-- archived answers.
DELETE FROM app.collection_tasks t
WHERE t.kind = 'da-award' AND t.status = 'pending' AND t.params->>'awardOnline' = 'true' AND t.started_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM app.collection_retries r WHERE r.task_id = t.id);
