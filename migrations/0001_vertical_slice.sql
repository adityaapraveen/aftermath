CREATE TABLE users (
  id TEXT PRIMARY KEY NOT NULL,
  github_id TEXT NOT NULL UNIQUE,
  login TEXT NOT NULL
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_expiration ON sessions(expires_at);
CREATE TABLE oauth_flows (
  state_hash TEXT PRIMARY KEY NOT NULL,
  verifier TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX oauth_flows_expiration ON oauth_flows(expires_at);
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE workspace_members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('owner','member')),
  PRIMARY KEY (workspace_id,user_id)
);
CREATE INDEX memberships_by_user ON workspace_members(user_id,workspace_id);
CREATE TABLE assets (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('domain','software')),
  target TEXT NOT NULL,
  product TEXT NOT NULL DEFAULT '',
  proof TEXT,
  proof_expires_at INTEGER,
  verified_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE(workspace_id,id),
  UNIQUE(workspace_id,kind,product,target)
);
CREATE INDEX asset_list ON assets(workspace_id,created_at DESC,id);
CREATE TABLE runners (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  last_seen_at INTEGER,
  UNIQUE(workspace_id,id)
);
CREATE INDEX runner_workspace ON runners(workspace_id,expires_at);
CREATE TABLE scan_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  runner_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('QUEUED','RUNNING','COMPLETED','PARTIAL','FAILED','CANCELLED')),
  idempotency_key TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at INTEGER NOT NULL,
  lease_until INTEGER,
  lease_hash TEXT,
  commit_nonce TEXT,
  submission_hash TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  finished_at INTEGER,
  UNIQUE(workspace_id,id),
  UNIQUE(workspace_id,idempotency_key),
  FOREIGN KEY(workspace_id,asset_id) REFERENCES assets(workspace_id,id),
  FOREIGN KEY(workspace_id,runner_id) REFERENCES runners(workspace_id,id)
);
CREATE INDEX job_by_workspace_time ON scan_jobs(workspace_id,created_at DESC,id);
CREATE INDEX job_claim ON scan_jobs(workspace_id,status,available_at,lease_until,created_at);
CREATE INDEX job_asset ON scan_jobs(workspace_id,asset_id,status);
CREATE INDEX job_lease_expiration ON scan_jobs(lease_until) WHERE status='RUNNING';
CREATE INDEX job_retention ON scan_jobs(finished_at) WHERE finished_at IS NOT NULL;

CREATE TABLE scan_results (
  workspace_id TEXT NOT NULL,
  job_id TEXT PRIMARY KEY NOT NULL,
  detector TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  observation TEXT NOT NULL,
  FOREIGN KEY(workspace_id,job_id) REFERENCES scan_jobs(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE findings (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  detector TEXT NOT NULL,
  issue TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  severity TEXT NOT NULL,
  confidence TEXT NOT NULL,
  event_at INTEGER,
  impact TEXT NOT NULL,
  source TEXT NOT NULL,
  remediation TEXT NOT NULL,
  evidence TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','acknowledged','resolved')),
  status_actor TEXT NOT NULL,
  status_updated_at INTEGER NOT NULL,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  UNIQUE(workspace_id,id),
  UNIQUE(workspace_id,asset_id,detector,issue),
  FOREIGN KEY(workspace_id,asset_id) REFERENCES assets(workspace_id,id)
);
CREATE INDEX finding_timeline ON findings(workspace_id,status,event_at,id);
CREATE INDEX finding_list ON findings(workspace_id,last_seen_at DESC,id);
CREATE TABLE finding_history (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  finding_id TEXT NOT NULL,
  status TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(workspace_id,finding_id) REFERENCES findings(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX finding_history_list ON finding_history(workspace_id,finding_id,created_at DESC,id);

CREATE TRIGGER finding_created AFTER INSERT ON findings BEGIN
  INSERT INTO finding_history (id, workspace_id, finding_id, status, actor, created_at)
  VALUES (lower(hex(randomblob(16))),NEW.workspace_id,NEW.id,NEW.status,NEW.status_actor,NEW.status_updated_at);
END;

CREATE TRIGGER finding_status_changed AFTER UPDATE OF status ON findings
WHEN OLD.status <> NEW.status BEGIN
  INSERT INTO finding_history (id, workspace_id, finding_id, status, actor, created_at)
  VALUES (lower(hex(randomblob(16))),NEW.workspace_id,NEW.id,NEW.status,NEW.status_actor,NEW.status_updated_at);
END;
