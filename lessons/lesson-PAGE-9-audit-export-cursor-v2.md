# Recalled and corrected lesson PAGE-9 (v2): audit export cursor after the move to YugabyteDB

Recalled on 7 Dec 2026 by the audit maintainer. Reason: PLAT-311 moved audit_events from single-node PostgreSQL on Meko AMP to the YugabyteDB cluster, keyed PRIMARY KEY ((tenant_id) HASH, occurred_at DESC, event_id DESC). The v1 advice, "page with the row-value cursor (occurred_at, event_id) < ($2, $3)", is wrong there.

Rule: write the next-page query as the expanded seek: WHERE tenant_id = $1 AND occurred_at <= $2 AND (occurred_at < $2 OR event_id < $3) ORDER BY occurred_at DESC, event_id DESC LIMIT 500. It returns the same rows and is bounded on both engines. This is the same rule as the jobs-api team's JOBS-142.

Measured on the same 200,000 rows, tenant 7, page of 500, EXPLAIN (ANALYZE, DIST) on YugabyteDB 2026.1.3.2:
- row-value cursor, 2,000 rows deep: 2,548 rows scanned in 3 read requests.
- row-value cursor, 50,000 rows deep: 50,676 rows scanned in 50 read requests, 19.2 ms.
- expanded seek, either depth: 501 rows scanned in 1 read request, under 1 ms.
On single-node AMP both forms read 500 to 501 rows, which is why v1 passed review.

Approved by: audit maintainer. Supersedes PAGE-9 v1 (7 Dec 2026).
