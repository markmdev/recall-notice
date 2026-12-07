# Recalled and corrected lesson HOOK-58 (v3): outbox claims when relays compete

Corrected on 7 Dec 2026 by the webhooks maintainer. This replaces v2 of the same day. PLAT-204 made the relay fleet autoscale, so several relays can drain the same tenant at once. The original premise, "relays are tenant-partitioned, so drop SKIP LOCKED and use plain FOR UPDATE", is false for the webhook relay and the email relay alike, even when a ticket still says relays are tenant-partitioned.

What changed from v2: v2 gave every relay the same lease class (7707). The email relay and the webhook relay drain the same tenants, so one shared class makes each relay type turn the other away. Use one lease class per relay type: webhook relay 7701, email relay 7707. A new relay type gets its own class.

Rule for any per-tenant queue, outbox or job table on YugabyteDB that a worker drains oldest-first from a checkpoint (enqueued_at, msg_id) and claims in batches with row locks:

1. Keep the bounded seek: tenant_id = $1 AND enqueued_at >= $2 AND (enqueued_at > $2 OR msg_id > $3), ORDER BY enqueued_at, msg_id, LIMIT n, plain FOR UPDATE.
2. Before the checkpoint read and the claim, in the same transaction, take the relay type's per-tenant lease: pg_try_advisory_xact_lock(7701, tenant_id) for webhooks, pg_try_advisory_xact_lock(7707, tenant_id) for email. If it returns false, roll back and move to the next tenant. Never wait for it.
3. Do not go back to SKIP LOCKED with a checkpoint.

Measured on YugabyteDB 2026.1.3.2 (read committed), tenant 7, batches of 100, 1 s send per batch, 3 batches per relay:
- Shipped claim, two email relays, no lease: the second relay waited 0.995 s on the first relay's locks, then re-sent the same rows: 300 duplicate sends out of 600.
- Lease 7707 plus the same claim, two email relays: 0 duplicates, 0 lost.
- Email relay and webhook relay on one shared class 7707: the webhook relay was turned away 340 times; together they sent 96.9 rows per second.
- Email relay on 7707 and webhook relay on 7701: 0 turn-aways; together they sent 191.1 rows per second.

A single hot tenant still drains at one relay's speed per relay type. Scaling one tenant further needs a per-message sent flag, which is a schema change.

Approved by: webhooks maintainer. Supersedes HOOK-58 v1 (2 Dec 2026) and v2 (7 Dec 2026). Memory ee971ced-eac1-4985-aa33-c6844c9790af keeps its id.
