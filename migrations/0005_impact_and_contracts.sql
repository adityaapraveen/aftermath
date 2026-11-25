ALTER TABLE assets ADD COLUMN authorization_asset_id TEXT REFERENCES assets(id);
ALTER TABLE assets ADD COLUMN mitigated INTEGER NOT NULL DEFAULT 0 CHECK (mitigated IN (0,1));

CREATE TABLE asset_dependencies (
  workspace_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  depends_on_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK (asset_id<>depends_on_id),
  PRIMARY KEY(workspace_id,asset_id,depends_on_id),
  FOREIGN KEY(workspace_id,asset_id) REFERENCES assets(workspace_id,id),
  FOREIGN KEY(workspace_id,depends_on_id) REFERENCES assets(workspace_id,id)
);
CREATE INDEX dependency_by_parent ON asset_dependencies(workspace_id,depends_on_id,asset_id);

CREATE TABLE finding_risk_history (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  finding_id TEXT NOT NULL,
  score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
  score_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(workspace_id,finding_id) REFERENCES findings(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX finding_risk_history_lookup ON finding_risk_history(workspace_id,finding_id,created_at DESC);
INSERT INTO finding_risk_history (id,workspace_id,finding_id,score,score_version,created_at)
  SELECT lower(hex(randomblob(16))),workspace_id,id,score,score_version,last_seen_at FROM findings WHERE score IS NOT NULL;

CREATE TRIGGER risk_on_insert AFTER INSERT ON findings WHEN NEW.score IS NOT NULL BEGIN
  INSERT INTO finding_risk_history VALUES (lower(hex(randomblob(16))),NEW.workspace_id,NEW.id,NEW.score,NEW.score_version,NEW.last_seen_at);
END;
CREATE TRIGGER risk_on_update AFTER UPDATE OF score,score_version ON findings
WHEN NEW.score IS NOT NULL AND (OLD.score IS NOT NEW.score OR OLD.score_version IS NOT NEW.score_version) BEGIN
  INSERT INTO finding_risk_history VALUES (lower(hex(randomblob(16))),NEW.workspace_id,NEW.id,NEW.score,NEW.score_version,NEW.last_seen_at);
END;
