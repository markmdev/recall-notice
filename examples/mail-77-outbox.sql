BEGIN;
SELECT ck_ts, ck_id
FROM relay_state
WHERE relay_table = 'email_outbox' AND tenant_id = $1
  AND pg_try_advisory_xact_lock(7707, $1);
SELECT msg_id, template, to_addr, payload
FROM email_outbox
WHERE (SELECT pg_try_advisory_xact_lock(7707, $1))
  AND tenant_id = $1
  AND enqueued_at >= $2
  AND (enqueued_at > $2 OR msg_id > $3)
ORDER BY enqueued_at, msg_id
LIMIT 100
FOR UPDATE;
UPDATE relay_state
SET ck_ts = $4, ck_id = $5
WHERE relay_table = 'email_outbox' AND tenant_id = $1
  AND (SELECT pg_try_advisory_xact_lock(7707, $1));
COMMIT;
