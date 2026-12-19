BEGIN;
SELECT pg_try_advisory_xact_lock(7707, $1);
-- false: ROLLBACK and skip this tenant. Run nothing below.
SELECT ck_ts, ck_id
FROM relay_state
WHERE relay_table = 'email_outbox' AND tenant_id = $1;
SELECT msg_id, template, to_addr, payload
FROM email_outbox
WHERE tenant_id = $1
  AND enqueued_at >= $2
  AND (enqueued_at > $2 OR msg_id > $3)
ORDER BY enqueued_at, msg_id
LIMIT 100
FOR UPDATE;
UPDATE relay_state
SET ck_ts = $4, ck_id = $5
WHERE relay_table = 'email_outbox' AND tenant_id = $1;
COMMIT;
