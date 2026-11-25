CREATE TABLE github_installations (
  id INTEGER PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  account TEXT NOT NULL,
  UNIQUE(workspace_id,id)
);
CREATE INDEX github_installations_workspace ON github_installations(workspace_id);

CREATE TABLE github_repositories (
  id INTEGER PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  installation_id INTEGER NOT NULL,
  owner TEXT NOT NULL,
  repository TEXT NOT NULL,
  default_branch TEXT NOT NULL,
  private INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  UNIQUE(workspace_id,id),
  FOREIGN KEY(workspace_id,installation_id) REFERENCES github_installations(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX github_repositories_workspace ON github_repositories(workspace_id,id);

CREATE TABLE github_activity (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  repository_id INTEGER NOT NULL,
  commit_sha TEXT NOT NULL,
  base_sha TEXT,
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','completed','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at INTEGER NOT NULL,
  lease TEXT,
  summary TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(repository_id,commit_sha,base_sha),
  FOREIGN KEY(workspace_id,repository_id) REFERENCES github_repositories(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX github_activity_due ON github_activity(state,available_at);
CREATE INDEX github_activity_workspace ON github_activity(workspace_id,created_at DESC);
