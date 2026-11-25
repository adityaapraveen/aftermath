ALTER TABLE findings ADD COLUMN disposition TEXT CHECK(disposition IN ('accepted','false_positive','snoozed'));
ALTER TABLE findings ADD COLUMN snoozed_until INTEGER;
ALTER TABLE findings ADD COLUMN assignee_user_id TEXT REFERENCES users(id);

CREATE TRIGGER finding_disposition_changed AFTER UPDATE OF disposition,snoozed_until,assignee_user_id ON findings
WHEN OLD.disposition IS NOT NEW.disposition OR OLD.snoozed_until IS NOT NEW.snoozed_until OR OLD.assignee_user_id IS NOT NEW.assignee_user_id BEGIN
  INSERT INTO finding_history (id,workspace_id,finding_id,status,actor,created_at)
  VALUES (lower(hex(randomblob(16))),NEW.workspace_id,NEW.id,
    CASE WHEN OLD.disposition IS NOT NEW.disposition OR OLD.snoozed_until IS NOT NEW.snoozed_until
      THEN coalesce(NEW.disposition,NEW.status) WHEN NEW.assignee_user_id IS NULL THEN 'unassigned' ELSE 'assigned' END,
    NEW.status_actor,NEW.status_updated_at);
END;
