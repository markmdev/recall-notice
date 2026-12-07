CREATE SCHEMA IF NOT EXISTS recall;
SET search_path = recall;

CREATE TABLE IF NOT EXISTS lessons (
  lesson_key text PRIMARY KEY,
  meko_memory_id uuid NOT NULL,
  memory_hash text,
  kb_document_key text,
  artifact_id uuid,
  artifact_sha256 text,
  author_agent text NOT NULL,
  approved_by text,
  premise text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','recalled','corrected')),
  created_at timestamptz NOT NULL
);
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS title text;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS team text;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS version int NOT NULL DEFAULT 1;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS provenance text NOT NULL DEFAULT 'agent_session';
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS kb_document_id uuid;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS kb_chunks int;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS trace_conversation_id text;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS usage_test text;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS verifier text;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS evidence jsonb NOT NULL DEFAULT '{}';
DO $$ BEGIN
  ALTER TABLE lessons ADD CONSTRAINT lessons_provenance CHECK (provenance IN ('agent_session','seeded_measurement'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS approvals (
  lesson_key text NOT NULL REFERENCES lessons,
  reviewer text NOT NULL,
  approved_at timestamptz NOT NULL,
  PRIMARY KEY (lesson_key, reviewer)
);

CREATE TABLE IF NOT EXISTS decisions (
  decision_id text PRIMARY KEY,
  ticket text NOT NULL,
  tool text NOT NULL CHECK (tool IN ('claude_code','codex')),
  agent_id text NOT NULL,
  meko_conversation_id text,
  decided_at timestamptz,
  candidate_sql text,
  verdict text NOT NULL CHECK (verdict IN ('approve','hold','reject'))
);
ALTER TABLE decisions ADD COLUMN IF NOT EXISTS pr_url text;
ALTER TABLE decisions ADD COLUMN IF NOT EXISTS memory_hash_seen jsonb NOT NULL DEFAULT '{}';
ALTER TABLE decisions ADD COLUMN IF NOT EXISTS runner_session_id text;
ALTER TABLE decisions ADD COLUMN IF NOT EXISTS original_verdict text;
ALTER TABLE decisions ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE decisions ADD COLUMN IF NOT EXISTS model text;
ALTER TABLE decisions ADD COLUMN IF NOT EXISTS answer_excerpt text;
ALTER TABLE decisions ADD COLUMN IF NOT EXISTS retrieved_ids_reported text[] NOT NULL DEFAULT '{}';
ALTER TABLE decisions ADD COLUMN IF NOT EXISTS search_count int NOT NULL DEFAULT 0;
ALTER TABLE decisions ADD COLUMN IF NOT EXISTS budget text;
ALTER TABLE decisions ADD COLUMN IF NOT EXISTS wall_s numeric;
ALTER TABLE decisions ADD COLUMN IF NOT EXISTS prompt_sha256 text;
UPDATE decisions SET original_verdict = verdict WHERE original_verdict IS NULL;
UPDATE decisions SET runner_session_id = decision_id WHERE runner_session_id IS NULL;
ALTER TABLE decisions ALTER COLUMN original_verdict SET NOT NULL;
ALTER TABLE decisions ALTER COLUMN runner_session_id SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS decisions_runner_session ON decisions (runner_session_id);
DO $$ BEGIN
  ALTER TABLE decisions ADD CONSTRAINT decisions_original_verdict CHECK (original_verdict IN ('approve','hold','reject'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS lineage (
  decision_id text NOT NULL REFERENCES decisions,
  search_seq int NOT NULL,
  query text NOT NULL,
  match_quality text,
  item_kind text NOT NULL CHECK (item_kind IN ('memory','kb_chunk','conversation_hits','conversation_thread')),
  item_id text NOT NULL,
  kb_document_id text,
  meko_conversation_id text,
  lesson_key text,
  lesson_from text,
  rank int NOT NULL,
  score double precision,
  PRIMARY KEY (decision_id, search_seq, item_kind, rank)
);
ALTER TABLE lineage ADD COLUMN IF NOT EXISTS memory_hash text;
ALTER TABLE lineage ADD COLUMN IF NOT EXISTS used boolean;
CREATE INDEX IF NOT EXISTS lineage_lesson ON lineage (lesson_key, decision_id);
CREATE INDEX IF NOT EXISTS lineage_item ON lineage (item_id);

CREATE TABLE IF NOT EXISTS recalls (
  recall_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lesson_key text NOT NULL REFERENCES lessons,
  reason text NOT NULL,
  premise_change text NOT NULL,
  corrected_memory_hash text,
  replacement_kb_document_key text,
  recalled_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE recalls ADD COLUMN IF NOT EXISTS version int;
ALTER TABLE recalls ADD COLUMN IF NOT EXISTS memory_hash_before text;
ALTER TABLE recalls ADD COLUMN IF NOT EXISTS kb_document_id uuid;
ALTER TABLE recalls ADD COLUMN IF NOT EXISTS kb_chunks int;
ALTER TABLE recalls ADD COLUMN IF NOT EXISTS superseded_kb_document_id uuid;
ALTER TABLE recalls ADD COLUMN IF NOT EXISTS trace_message_id text;
ALTER TABLE recalls ADD COLUMN IF NOT EXISTS recalled_by text;
ALTER TABLE recalls ADD COLUMN IF NOT EXISTS steps jsonb NOT NULL DEFAULT '[]';

CREATE TABLE IF NOT EXISTS verifications (
  verification_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  recall_id bigint REFERENCES recalls,
  decision_id text REFERENCES decisions,
  verifier text NOT NULL,
  scenario text NOT NULL,
  engine text NOT NULL,
  engine_version text,
  params jsonb NOT NULL DEFAULT '{}',
  metrics jsonb NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('pass','fail','not_applicable')),
  ran_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS verifications_recall ON verifications (recall_id, decision_id);

CREATE TABLE IF NOT EXISTS reruns (
  recall_id bigint NOT NULL REFERENCES recalls,
  decision_id text NOT NULL REFERENCES decisions,
  used_lesson boolean NOT NULL,
  evidence jsonb NOT NULL,
  old_verdict text NOT NULL,
  new_verdict text NOT NULL,
  PRIMARY KEY (recall_id, decision_id)
);
ALTER TABLE reruns ADD COLUMN IF NOT EXISTS verification_id bigint REFERENCES verifications;
ALTER TABLE reruns ADD COLUMN IF NOT EXISTS read_corrected boolean NOT NULL DEFAULT false;
ALTER TABLE reruns ADD COLUMN IF NOT EXISTS rerun_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS selflearning_checks (
  check_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  recall_id bigint REFERENCES recalls,
  phase text NOT NULL CHECK (phase IN ('baseline','before','after')),
  tool text NOT NULL,
  log_id text,
  query text,
  band_before text,
  band_after text,
  score_before double precision,
  score_after double precision,
  outcome text,
  raw jsonb NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS meko_calls (
  call_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  tool text NOT NULL,
  http_status int,
  ms double precision,
  is_error boolean NOT NULL,
  counts_search boolean NOT NULL,
  budget text,
  actor text NOT NULL
);
CREATE INDEX IF NOT EXISTS meko_calls_budget ON meko_calls (budget) WHERE counts_search;

CREATE OR REPLACE VIEW search_budget AS
SELECT b.budget,
       coalesce((SELECT count(*) FROM meko_calls m WHERE m.budget = b.budget AND m.counts_search), 0)
     + coalesce((SELECT sum(d.search_count) FROM decisions d WHERE d.budget = b.budget), 0) AS searches_used
FROM (SELECT budget FROM meko_calls WHERE budget IS NOT NULL
      UNION SELECT budget FROM decisions WHERE budget IS NOT NULL) b;
