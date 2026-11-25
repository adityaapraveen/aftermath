CREATE TABLE scan_schedules (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  detector TEXT NOT NULL,
  interval_minutes INTEGER NOT NULL CHECK (interval_minutes IN (60,360,1440,10080)),
  next_at INTEGER NOT NULL,
  last_outcome TEXT,
  UNIQUE(workspace_id,asset_id,detector),
  FOREIGN KEY(workspace_id,asset_id) REFERENCES assets(workspace_id,id)
);
CREATE INDEX scan_schedule_due ON scan_schedules(next_at,id);

CREATE TABLE notification_channels (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  name TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('discord','telegram','webhook')),
  credentials TEXT NOT NULL,
  cadence TEXT NOT NULL CHECK (cadence IN ('immediate','daily','weekly')),
  severity_floor INTEGER NOT NULL CHECK (severity_floor BETWEEN 1 AND 4),
  next_at INTEGER,
  UNIQUE(workspace_id,id)
);
CREATE INDEX channel_workspace ON notification_channels(workspace_id,id);
CREATE INDEX channel_digest_due ON notification_channels(next_at) WHERE next_at IS NOT NULL;

CREATE TABLE notification_outbox (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  event_key TEXT NOT NULL,
  message TEXT NOT NULL,
  available_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  lease TEXT,
  sent_at INTEGER,
  UNIQUE(channel_id,event_key),
  FOREIGN KEY(workspace_id,channel_id) REFERENCES notification_channels(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX outbox_due ON notification_outbox(status,available_at);
CREATE INDEX outbox_workspace ON notification_outbox(workspace_id,available_at DESC);
CREATE INDEX outbox_retention ON notification_outbox(sent_at) WHERE sent_at IS NOT NULL;

CREATE TRIGGER notification_finding_added AFTER INSERT ON findings WHEN NEW.status='open' BEGIN
  INSERT OR IGNORE INTO notification_outbox (id,workspace_id,channel_id,event_key,message,available_at)
  SELECT lower(hex(randomblob(16))),NEW.workspace_id,id,NEW.id||':new:'||NEW.first_seen_at,
    'Aftermath opened a '||NEW.severity||' '||NEW.detector||' finding.',NEW.status_updated_at
  FROM notification_channels WHERE workspace_id=NEW.workspace_id AND cadence='immediate'
    AND severity_floor<=CASE NEW.severity WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END;
END;

CREATE TRIGGER notification_finding_changed AFTER UPDATE OF status,severity ON findings
WHEN (NEW.status='resolved' AND OLD.status<>'resolved')
  OR (OLD.status='resolved' AND NEW.status='open')
  OR (NEW.status<>'resolved' AND CASE NEW.severity WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END >
    CASE OLD.severity WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END) BEGIN
  INSERT OR IGNORE INTO notification_outbox (id,workspace_id,channel_id,event_key,message,available_at)
  SELECT lower(hex(randomblob(16))),NEW.workspace_id,id,NEW.id||':'||NEW.status||':'||NEW.severity||':'||max(NEW.last_seen_at,NEW.status_updated_at),
    'Aftermath '||CASE WHEN NEW.status='resolved' THEN 'resolved a ' WHEN OLD.status='resolved' THEN 'reopened a ' ELSE 'escalated a ' END||
      NEW.severity||' '||NEW.detector||' finding.',max(NEW.last_seen_at,NEW.status_updated_at)
  FROM notification_channels WHERE workspace_id=NEW.workspace_id AND cadence='immediate'
    AND severity_floor<=CASE NEW.severity WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END;
END;
