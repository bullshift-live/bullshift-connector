BEGIN;
CREATE EXTENSION IF NOT EXISTS vector;
CREATE SCHEMA IF NOT EXISTS local_knowledge;

-- The local service assigns source IDs and records the sources the user selected for a meeting.
CREATE TABLE IF NOT EXISTS local_knowledge.source (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  UNIQUE (account_id, id)
);
CREATE TABLE IF NOT EXISTS local_knowledge.meeting_source (
  account_id uuid NOT NULL,
  meeting_id uuid NOT NULL,
  source_id uuid NOT NULL,
  PRIMARY KEY (account_id, meeting_id, source_id),
  FOREIGN KEY (account_id, source_id) REFERENCES local_knowledge.source(account_id, id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS local_knowledge.passage (
  source_id uuid NOT NULL REFERENCES local_knowledge.source ON DELETE CASCADE,
  document_id text NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  embedding_model text,
  embedding vector,
  CHECK ((embedding IS NULL) = (embedding_model IS NULL)),
  PRIMARY KEY (source_id, document_id, ordinal)
);
CREATE INDEX IF NOT EXISTS passage_full_text ON local_knowledge.passage USING gin(to_tsvector('simple', body));

-- Query embeddings are optional. Both stored and query vectors must come from the same local model.
CREATE OR REPLACE FUNCTION local_knowledge.search(
  owner uuid, meeting uuid, query_text text, model text DEFAULT NULL, query_vector vector DEFAULT NULL
) RETURNS TABLE (source_id uuid, document_id text, ordinal integer, excerpt text)
LANGUAGE sql STABLE AS $$
  WITH query AS (SELECT plainto_tsquery('simple', left(query_text, 512)) AS terms),
  ranked AS (
    SELECT p.*, ts_rank_cd(to_tsvector('simple', p.body), q.terms) AS lexical,
      CASE WHEN model = p.embedding_model AND vector_dims(query_vector) = vector_dims(p.embedding)
           THEN p.embedding <=> query_vector END AS distance
    FROM local_knowledge.meeting_source AS grant_row
    JOIN local_knowledge.passage AS p USING (source_id)
    CROSS JOIN query AS q
    WHERE grant_row.account_id = owner AND grant_row.meeting_id = meeting
      AND (to_tsvector('simple', p.body) @@ q.terms OR
           (query_vector IS NOT NULL AND p.embedding_model = model))
  )
  SELECT r.source_id, r.document_id, r.ordinal, left(r.body, 700)
  FROM ranked r WHERE lexical > 0 OR distance <= 0.75
  ORDER BY (lexical > 0) DESC, lexical DESC, distance ASC NULLS LAST, r.source_id, r.document_id, r.ordinal
  LIMIT 3
$$;
CREATE TABLE IF NOT EXISTS local_knowledge.hint (
  account_id uuid NOT NULL,
  meeting_id uuid NOT NULL,
  id uuid NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 700),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, meeting_id, id)
);
CREATE INDEX IF NOT EXISTS hint_history ON local_knowledge.hint(account_id, meeting_id, created_at DESC);

CREATE TABLE IF NOT EXISTS local_knowledge.memory_thread (
  account_id uuid NOT NULL,
  id uuid NOT NULL,
  first_turn_id uuid NOT NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 110),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (account_id, id)
);
CREATE INDEX IF NOT EXISTS memory_thread_recent
  ON local_knowledge.memory_thread(account_id, updated_at DESC, id);

CREATE TABLE IF NOT EXISTS local_knowledge.memory_turn (
  account_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  question text NOT NULL CHECK (char_length(question) BETWEEN 1 AND 512),
  claims jsonb NOT NULL,
  sources jsonb NOT NULL,
  PRIMARY KEY (account_id, thread_id, id),
  FOREIGN KEY (account_id, thread_id) REFERENCES local_knowledge.memory_thread(account_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS memory_turn_history
  ON local_knowledge.memory_turn(account_id, thread_id, seq DESC);
COMMIT;
