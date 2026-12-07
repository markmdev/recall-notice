# Approved lesson CNT-5: hot counter row under concurrent writers

Approved by the billing maintainer on 7 Dec 2026 after a verified run on the YugabyteDB 2026.1.3.2 lab.

Rule: do not keep a per-tenant usage counter in one row that every request increments. Concurrent writers queue on that row. Spread it over shard rows, key ((tenant_id, shard) HASH) with 16 shards, increment a random shard, and read the total with sum(n).

Measured: 4 writers, 150 autocommit increments each, tenant 7. One counter row: 148.8 updates per second, p50 3.01 ms, p99 202.7 ms. 16 shard rows: 1,831.8 updates per second, p50 1.38 ms, p99 7.82 ms. Both ended at exactly 600, so nothing was lost either way.
