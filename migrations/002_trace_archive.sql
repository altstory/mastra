-- Run only in the dedicated Trace database, after native Mastra PG initialization.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL search_path=altflow_trace,pg_catalog;
DO $$ BEGIN
 IF to_regclass('altflow_trace.mastra_span_events') IS NULL OR to_regclass('altflow_content.mastra_threads') IS NOT NULL THEN
   RAISE EXCEPTION 'Expected initialized, isolated Trace database';
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS trace_archive_batch (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  signal text NOT NULL CHECK (signal IN ('span','metric','log','score','feedback')),
  day date NOT NULL, row_count integer NOT NULL CHECK(row_count>0),
  published_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz, retired_at timestamptz
);
ALTER TABLE trace_archive_batch ADD COLUMN IF NOT EXISTS released_at timestamptz;
CREATE INDEX IF NOT EXISTS archive_retirement ON trace_archive_batch(retired_at,day);
CREATE TABLE IF NOT EXISTS trace_archive_ref (
  signal text NOT NULL, sequence bigint NOT NULL, trace_id text, digest text NOT NULL REFERENCES trace_archive_batch,
  PRIMARY KEY(signal,sequence)
);
CREATE INDEX IF NOT EXISTS archive_by_trace ON trace_archive_ref(trace_id,signal);
CREATE INDEX IF NOT EXISTS archive_by_digest ON trace_archive_ref(digest);
CREATE TABLE IF NOT EXISTS trace_erasure(trace_id text PRIMARY KEY, erased_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS trace_retired_partition (
  child text PRIMARY KEY, detached_at timestamptz NOT NULL DEFAULT now(), digests text[] NOT NULL
);
CREATE TABLE IF NOT EXISTS trace_config(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),prefix text NOT NULL);
CREATE TABLE IF NOT EXISTS trace_thread_erasure(resource_id text NOT NULL,thread_id text NOT NULL,erased_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(resource_id,thread_id));
CREATE TABLE IF NOT EXISTS trace_import(source text NOT NULL,signal text NOT NULL,identity_key text NOT NULL,fingerprint text NOT NULL,PRIMARY KEY(signal,identity_key));
CREATE OR REPLACE FUNCTION trace_event_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,altflow_trace AS $$
BEGIN
 IF TG_OP='DELETE' THEN
   DELETE FROM trace_archive_ref WHERE signal=TG_ARGV[0] AND sequence=OLD."cursorId";
   RETURN OLD;
 END IF;
 IF NEW."threadId" IS NOT NULL AND NEW."resourceId" IS NOT NULL THEN
   PERFORM pg_advisory_xact_lock_shared(hashtextextended(NEW."threadId",7193));
   IF EXISTS(SELECT FROM trace_thread_erasure WHERE resource_id=NEW."resourceId" AND thread_id=NEW."threadId") THEN RETURN NULL; END IF;
 END IF;
 IF NEW."traceId" IS NOT NULL THEN
   PERFORM pg_advisory_xact_lock_shared(hashtextextended(NEW."traceId",7192));
   IF EXISTS(SELECT FROM trace_erasure WHERE trace_id=NEW."traceId") THEN RETURN NULL; END IF;
 END IF;
 IF TG_OP='UPDATE' THEN
   DELETE FROM trace_archive_ref WHERE signal=TG_ARGV[0] AND sequence=OLD."cursorId";
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION trace_event_guard() FROM PUBLIC;
DO $$ DECLARE s text; tbl text; col text;
BEGIN
 FOREACH s IN ARRAY ARRAY['span','metric','log','feedback','score'] LOOP
  tbl:='mastra_'||s||'_events';
  col:=CASE WHEN s='span' THEN 'endedAt' ELSE 'timestamp' END;
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tbl);
  EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I (%I,"cursorId")',tbl||'_archive_scan',tbl,col);
  IF NOT EXISTS(SELECT FROM pg_policy WHERE polrelid=tbl::regclass AND polname='live_events') THEN
    EXECUTE format('CREATE POLICY live_events ON %I USING (%I >= now() - interval ''90 days'') WITH CHECK (true)',tbl,col);
  END IF;
  IF NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid=tbl::regclass AND tgname='trace_guard') THEN
    EXECUTE format('CREATE TRIGGER trace_guard BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION trace_event_guard(%L)',tbl,s);
  END IF;
 END LOOP;
END $$;
COMMIT;
