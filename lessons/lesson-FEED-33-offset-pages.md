# Approved lesson FEED-33: OFFSET pagination reads every skipped row

Approved by the feeds maintainer on 7 Dec 2026 after a verified run on the YugabyteDB 2026.1.3.2 lab.

Rule: never page a tenant's feed with OFFSET. YugabyteDB reads and discards every skipped row, so cost grows with page depth. Page with a keyset cursor on the key's sort columns, written as an expanded seek: ts <= $ts AND (ts < $ts OR id < $id).

Measured with EXPLAIN (ANALYZE, DIST), audit_events keyed ((tenant_id) HASH, occurred_at DESC, event_id DESC), tenant 7, page of 50, 50,000 rows deep: OFFSET 50000 LIMIT 50 scanned 50,176 rows in 49 read requests, 13.8 ms. The keyset page at the same position scanned 51 rows in 1 read request, 0.19 ms.
