-- PostgreSQL / psql only. Verify the file-ledger schema before upgrading Harness.
\if :{?state_schema}
\else
\set state_schema altflow_state
\endif
BEGIN;
SET LOCAL lock_timeout = 3000;
SET LOCAL statement_timeout = 60000;
SET LOCAL search_path TO :"state_schema";

-- Full manuscript snapshots use the existing unbounded TEXT columns.
-- Do not populate missing historical snapshots from the current manuscript.
DO $$
BEGIN
  IF (SELECT count(*) FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'turn_file_changes'
      AND column_name IN ('before_text', 'after_text') AND data_type = 'text') <> 2 THEN
    RAISE EXCEPTION 'turn_file_changes requires before_text and after_text TEXT columns; apply 001 first';
  END IF;
END $$;
COMMIT;
