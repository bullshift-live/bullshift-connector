-- Run with psql -v ON_ERROR_STOP=1 after schema.sql. All fixture data is rolled back.
BEGIN;
DO $$
DECLARE
  owner uuid := gen_random_uuid();
  other_owner uuid := gen_random_uuid();
  meeting uuid := gen_random_uuid();
  permitted uuid := gen_random_uuid();
  unrelated uuid := gen_random_uuid();
  foreign_source uuid := gen_random_uuid();
  matches integer;
BEGIN
  INSERT INTO local_knowledge.source VALUES (permitted, owner), (unrelated, owner), (foreign_source, other_owner);
  INSERT INTO local_knowledge.meeting_source VALUES (owner,meeting,permitted), (other_owner,meeting,foreign_source);
  INSERT INTO local_knowledge.passage VALUES
    (permitted,'invoice',0,'Discount agreed: 10 percent.', 'fixture', '[1,0]'),
    (unrelated,'private',0,'Discount agreed: 95 percent.', 'fixture', '[1,0]'),
    (foreign_source,'another account',0,'Discount agreed: 50 percent.', 'fixture', '[1,0]');
  SELECT count(*) INTO matches FROM local_knowledge.search(owner, meeting, 'discount');
  IF matches <> 1 OR (SELECT document_id FROM local_knowledge.search(owner, meeting, 'discount')) <> 'invoice'
    THEN RAISE EXCEPTION 'Lexical search escaped scope or missed its result'; END IF;
  IF (SELECT count(*) FROM local_knowledge.search(owner, meeting, 'rebate','fixture','[1,0]')) <> 1
    THEN RAISE EXCEPTION 'Vector search missed an allowed passage'; END IF;
  IF EXISTS(SELECT FROM local_knowledge.search(owner, meeting, 'rebate','other','[1,0]'))
    OR EXISTS(SELECT FROM local_knowledge.search(owner, meeting, 'rebate','fixture','[1,0,0]'))
    THEN RAISE EXCEPTION 'Mixed embedding models or dimensions'; END IF;
  INSERT INTO local_knowledge.passage
    SELECT permitted,'long',i,repeat('discount ',200),NULL,NULL FROM generate_series(1,5) i;
  IF (SELECT count(*) FROM local_knowledge.search(owner, meeting, 'discount')) <> 3
    OR (SELECT max(length(excerpt)) FROM local_knowledge.search(owner,meeting,'discount')) > 700
    THEN RAISE EXCEPTION 'Unbounded search result'; END IF;
  DELETE FROM local_knowledge.source WHERE id = permitted;
  IF EXISTS(SELECT FROM local_knowledge.search(owner, meeting, 'discount','fixture','[1,0]'))
    THEN RAISE EXCEPTION 'Deleted source still visible'; END IF;
END $$;
ROLLBACK;
