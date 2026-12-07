CREATE SCHEMA IF NOT EXISTS lab;
SET search_path = lab;
DROP TABLE IF EXISTS audit_events;
CREATE TABLE audit_events (event_id bigint NOT NULL, tenant_id int NOT NULL, occurred_at timestamptz NOT NULL, actor text NOT NULL,
  action text NOT NULL, detail text NOT NULL, PRIMARY KEY (tenant_id, occurred_at, event_id));
INSERT INTO audit_events SELECT g,
  CASE WHEN mod((('x'||substr(md5(g::text||'a'),1,8))::bit(32)::bigint),100) < 30 THEN 7 ELSE 8 + mod((('x'||substr(md5(g::text||'b'),1,8))::bit(32)::bigint), 199)::int END,
  timestamptz '2026-09-01 00:00:00+00' + make_interval(secs => mod((('x'||substr(md5(g::text||'o'),1,8))::bit(32)::bigint), 2000000)::int),
  'user' || mod(g,500), (ARRAY['login','export','role_change','key_rotate'])[1+mod(g,4)], md5(g::text)
  FROM generate_series(1,200000) g;
ANALYZE audit_events;
