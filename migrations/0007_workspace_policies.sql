ALTER TABLE workspaces ADD COLUMN retention_days INTEGER NOT NULL DEFAULT 30 CHECK(retention_days IN (7,14,30));
ALTER TABLE assets ADD COLUMN resource_group TEXT CHECK(resource_group IS NULL OR product='@cron' AND length(resource_group) BETWEEN 1 AND 80);

CREATE TABLE github_org_oauth (
  state_hash TEXT PRIMARY KEY NOT NULL REFERENCES oauth_flows(state_hash) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  installation_id INTEGER NOT NULL CHECK(installation_id>0)
);

DROP INDEX job_retention;
CREATE INDEX scan_jobs_retention_by_workspace
  ON scan_jobs(finished_at,workspace_id) WHERE finished_at IS NOT NULL;
CREATE INDEX github_activity_retention
  ON github_activity(created_at,workspace_id) WHERE state IN ('completed','failed');
CREATE INDEX notification_outbox_terminal_retention
  ON notification_outbox(available_at,workspace_id) WHERE status IN ('sent','failed');
