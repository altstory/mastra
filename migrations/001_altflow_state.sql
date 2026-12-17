-- PostgreSQL / psql only. Select the Harness state database before execution.
\if :{?state_schema}
\else
\set state_schema altflow_state
\endif
BEGIN;
SET LOCAL lock_timeout = 3000;
SET LOCAL statement_timeout = 60000;
CREATE SCHEMA IF NOT EXISTS :"state_schema";
SET LOCAL search_path TO :"state_schema";

CREATE TABLE IF NOT EXISTS user_files (
owner TEXT NOT NULL, path TEXT NOT NULL, object_key TEXT NOT NULL, size BIGINT NOT NULL,
mime TEXT NOT NULL, source TEXT NOT NULL, digest TEXT NOT NULL, updated TEXT NOT NULL,
PRIMARY KEY(owner, path));
CREATE TABLE IF NOT EXISTS user_file_identities (
owner TEXT NOT NULL, path TEXT NOT NULL, identity TEXT NOT NULL,
PRIMARY KEY(owner,path), UNIQUE(owner,identity));
CREATE TABLE IF NOT EXISTS user_file_aliases (
owner TEXT NOT NULL, alias TEXT NOT NULL, identity TEXT NOT NULL, version TEXT NOT NULL,
PRIMARY KEY(owner,alias));
CREATE TABLE IF NOT EXISTS user_file_version_aliases (
owner TEXT NOT NULL, alias TEXT NOT NULL, identity TEXT NOT NULL, version TEXT NOT NULL,
PRIMARY KEY(owner,alias,identity));
CREATE INDEX IF NOT EXISTS user_file_version_alias_identity ON user_file_version_aliases(owner,identity);
CREATE TABLE IF NOT EXISTS file_operations (
id TEXT PRIMARY KEY, owner TEXT NOT NULL, path TEXT NOT NULL, object_key TEXT NOT NULL,
old_key TEXT, reserved BIGINT NOT NULL, kind TEXT NOT NULL, created BIGINT NOT NULL,
UNIQUE(owner, path));
CREATE TABLE IF NOT EXISTS file_garbage (object_key TEXT PRIMARY KEY, owner TEXT NOT NULL, created BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS user_directories (owner TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY(owner,path));
CREATE TABLE IF NOT EXISTS conversation_files (
owner TEXT NOT NULL, thread TEXT NOT NULL, path TEXT NOT NULL,
PRIMARY KEY(owner,thread,path));

CREATE TABLE IF NOT EXISTS creator_gateway_calls (
id TEXT PRIMARY KEY,
operation_id TEXT NOT NULL,
model_id TEXT NOT NULL,
purpose TEXT NOT NULL,
ceiling BIGINT NOT NULL,
started_ms BIGINT NOT NULL,
ended_ms BIGINT,
usage TEXT
);

CREATE TABLE IF NOT EXISTS creator_gateway_allowances (operation_id TEXT PRIMARY KEY, allowed BIGINT NOT NULL, requested BIGINT NOT NULL DEFAULT 0, denied BIGINT NOT NULL DEFAULT 0);

CREATE INDEX IF NOT EXISTS creator_gateway_calls_operation ON creator_gateway_calls(operation_id);

CREATE TABLE IF NOT EXISTS creator_gateway_receipts (
id TEXT PRIMARY KEY, thread TEXT NOT NULL, resource TEXT NOT NULL,
state TEXT NOT NULL, run_id TEXT, receipt TEXT, boot_id TEXT NOT NULL, model TEXT NOT NULL, reasoning TEXT NOT NULL, request_hash TEXT NOT NULL, updated_ms BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS creator_gateway_branches (
destination TEXT PRIMARY KEY, source TEXT NOT NULL, resource TEXT NOT NULL, boundary TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS creator_gateway_approvals (
operation_id TEXT NOT NULL, tool_call_id TEXT NOT NULL, answer_hash TEXT NOT NULL,
receipt TEXT, PRIMARY KEY(operation_id, tool_call_id)
);

CREATE TABLE IF NOT EXISTS creator_gateway_steers (
operation_id TEXT NOT NULL, id TEXT NOT NULL, request_hash TEXT NOT NULL,
receipt TEXT, PRIMARY KEY(operation_id, id)
);

CREATE TABLE IF NOT EXISTS account_preferences (owner TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, revision BIGINT NOT NULL, PRIMARY KEY(owner, kind, id));

CREATE TABLE IF NOT EXISTS conversation_organization (owner TEXT PRIMARY KEY, state TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS creative_memory (
owner TEXT NOT NULL, scope TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL,
value TEXT NOT NULL, revision BIGINT NOT NULL,
PRIMARY KEY (owner, scope, kind, key)
);

CREATE TABLE IF NOT EXISTS story_ledger (
owner TEXT NOT NULL, project TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL,
value TEXT NOT NULL, revision BIGINT NOT NULL,
PRIMARY KEY (owner, project, kind, key)
);

CREATE TABLE IF NOT EXISTS turn_file_changes (
owner TEXT NOT NULL, thread TEXT NOT NULL, turn TEXT NOT NULL, path TEXT NOT NULL,
before_digest TEXT, after_digest TEXT, before_text TEXT, after_text TEXT,
updated BIGINT NOT NULL, PRIMARY KEY(owner, thread, turn, path));

CREATE TABLE IF NOT EXISTS altflow_subagent_trees (owner TEXT NOT NULL, root TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(owner, root));

INSERT INTO user_file_version_aliases SELECT * FROM user_file_aliases ON CONFLICT DO NOTHING;
COMMIT;
