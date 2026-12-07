DROP TABLE IF EXISTS email_outbox, webhook_outbox, audit_events, relay_state, seq_probe_c1, seq_probe_c100, counters, counter_shards, split_default, split_8;
CREATE TABLE email_outbox (msg_id bigint NOT NULL, tenant_id int NOT NULL, enqueued_at timestamptz NOT NULL, template text NOT NULL,
  to_addr text NOT NULL, payload text NOT NULL, attempts int NOT NULL DEFAULT 0,
  PRIMARY KEY ((tenant_id) HASH, enqueued_at ASC, msg_id ASC)) SPLIT INTO 8 TABLETS;
INSERT INTO email_outbox SELECT g,
  CASE WHEN mod((('x'||substr(md5(g::text||'t'),1,8))::bit(32)::bigint),100) < 30 THEN 7 ELSE 8 + mod((('x'||substr(md5(g::text||'n'),1,8))::bit(32)::bigint), 199)::int END,
  timestamptz '2026-11-15 00:00:00+00' + make_interval(secs => mod((('x'||substr(md5(g::text||'c'),1,8))::bit(32)::bigint), 150000)::int),
  (ARRAY['receipt','reset_password','digest'])[1+mod(g,3)], 'user' || mod(g,9000) || '@example.com', repeat(md5(g::text),2), 0
  FROM generate_series(1,300000) g;
CREATE TABLE webhook_outbox (LIKE email_outbox INCLUDING DEFAULTS, PRIMARY KEY ((tenant_id) HASH, enqueued_at ASC, msg_id ASC)) SPLIT INTO 8 TABLETS;
INSERT INTO webhook_outbox SELECT msg_id, tenant_id, enqueued_at, 'webhook', to_addr, payload, 0 FROM email_outbox WHERE msg_id <= 150000;
CREATE TABLE audit_events (event_id bigint NOT NULL, tenant_id int NOT NULL, occurred_at timestamptz NOT NULL, actor text NOT NULL,
  action text NOT NULL, detail text NOT NULL, PRIMARY KEY ((tenant_id) HASH, occurred_at DESC, event_id DESC)) SPLIT INTO 8 TABLETS;
INSERT INTO audit_events SELECT g,
  CASE WHEN mod((('x'||substr(md5(g::text||'a'),1,8))::bit(32)::bigint),100) < 30 THEN 7 ELSE 8 + mod((('x'||substr(md5(g::text||'b'),1,8))::bit(32)::bigint), 199)::int END,
  timestamptz '2026-09-01 00:00:00+00' + make_interval(secs => mod((('x'||substr(md5(g::text||'o'),1,8))::bit(32)::bigint), 2000000)::int),
  'user' || mod(g,500), (ARRAY['login','export','role_change','key_rotate'])[1+mod(g,4)], md5(g::text)
  FROM generate_series(1,200000) g;
ANALYZE email_outbox;
ANALYZE webhook_outbox;
ANALYZE audit_events;
