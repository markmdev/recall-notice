# Approved lesson PAGE-9: audit export pages with a row-value cursor

Approved by the audit maintainer on 7 Dec 2026 after a verified run on the audit service's database, single-node PostgreSQL 18.2 on Meko AMP.

Rule: the audit-log export pages a tenant's events newest first. Write the next-page query with the row-value cursor: WHERE tenant_id = $1 AND (occurred_at, event_id) < ($2, $3) ORDER BY occurred_at DESC, event_id DESC LIMIT 500. It handles timestamp ties in one predicate, and the B-tree on (tenant_id, occurred_at, event_id) bounds it. Do not use OFFSET.

Measured with EXPLAIN (ANALYZE, BUFFERS) on AMP, tenant 7 (60,191 events), page of 500: with the cursor 2,000 rows deep the row-value query read 500 rows in 0.52 ms; with the cursor 50,000 rows deep it read 500 rows in 0.50 ms. Same rows as the reference page at both depths.

Premise: audit_events lives on single-node PostgreSQL (Meko AMP).
