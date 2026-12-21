-- Business database only. Install after the Mastra memory tables exist.
BEGIN;
SET LOCAL lock_timeout='2s';
CREATE TABLE IF NOT EXISTS altflow_content.trace_deletions (
 resource_id text NOT NULL, thread_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(resource_id, thread_id)
);
CREATE OR REPLACE FUNCTION altflow_content.trace_thread_deleted() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF OLD."resourceId" IS NULL THEN RETURN OLD; END IF;
 INSERT INTO altflow_content.trace_deletions(resource_id,thread_id) VALUES(OLD."resourceId",OLD.id) ON CONFLICT DO NOTHING;
 RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION altflow_content.trace_thread_deleted() FROM PUBLIC;
CREATE OR REPLACE TRIGGER trace_thread_deleted AFTER DELETE ON altflow_content.mastra_threads FOR EACH ROW EXECUTE FUNCTION altflow_content.trace_thread_deleted();
COMMIT;
