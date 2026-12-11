-- Disposable benchmark: 10,000 synthetic passages. Run on a test disk with psql -v ON_ERROR_STOP=1.
BEGIN;
SELECT gen_random_uuid() AS owner, gen_random_uuid() AS meeting, gen_random_uuid() AS source \gset
INSERT INTO local_knowledge.source VALUES (:'source', :'owner');
INSERT INTO local_knowledge.meeting_source VALUES (:'owner', :'meeting', :'source');
INSERT INTO local_knowledge.passage (source_id, document_id, ordinal, body)
SELECT :'source', i::text, 0, 'Project ' || i || ' discount and purchase order details.'
FROM generate_series(1,10000) i;
ANALYZE local_knowledge.passage;
ANALYZE local_knowledge.meeting_source;
CREATE TEMP TABLE timings(ms double precision);
SELECT set_config('bench.owner', :'owner', true), set_config('bench.meeting', :'meeting', true);
DO $$
DECLARE
  started timestamptz;
  found text;
  owner uuid := current_setting('bench.owner')::uuid;
  meeting uuid := current_setting('bench.meeting')::uuid;
BEGIN
  FOR i IN 1..101 LOOP
    started := clock_timestamp();
    SELECT document_id INTO STRICT found FROM local_knowledge.search(owner, meeting, 'discount ' || i);
    IF found <> i::text THEN RAISE EXCEPTION 'Wrong result'; END IF;
    IF i > 1 THEN INSERT INTO timings VALUES (1000 * extract(epoch FROM clock_timestamp() - started)); END IF;
  END LOOP;
END $$;
SELECT round((percentile_cont(.95) WITHIN GROUP (ORDER BY ms))::numeric,2) AS lexical_p95_ms FROM timings;
ROLLBACK;
