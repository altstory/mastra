DO $$
DECLARE
  runtime_role TEXT := current_setting('altflow.trace_runtime_role', true);
BEGIN
  IF runtime_role IS NULL OR runtime_role !~ '^[a-z][a-z0-9_]{2,62}$' OR runtime_role = 'public' THEN
    RAISE EXCEPTION 'Set altflow.trace_runtime_role to the restricted Trace runtime role';
  END IF;
  IF EXISTS (SELECT FROM pg_namespace WHERE nspname IN ('altflow_content', 'altflow_state'))
     OR to_regclass('altflow_trace.trace_config') IS NULL THEN
    RAISE EXCEPTION 'Use the dedicated initialized Trace database';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = runtime_role
                 AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls)
                 AND rolname <> current_user) THEN
    RAISE EXCEPTION 'Expected restricted runtime role';
  END IF;
  EXECUTE format('GRANT SELECT, INSERT, UPDATE ON altflow_trace.mastra_observability_discovery TO %I', runtime_role);
END $$;
