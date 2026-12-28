-- Private title snapshots survive removal and ownership transfer. Their ciphertext keeps
-- the ORIGINAL source_items context (table, item id, title field, owner's DEK).
-- This is retention of an existing encrypted field, never transplantation to a new AAD.
-- Snapshots belong to the original account: source copies/transfers do not move them.
-- Already deleted/unconverted legacy names cannot be recovered. Existing rows/events
-- are untouched; only already encrypted titles may enter this private history.
CREATE TABLE statistics_rhythm_item_names (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '' CHECK(title=''),
  title_enc TEXT NOT NULL,
  enc INTEGER NOT NULL CHECK(enc=1),
  recorded_at TEXT NOT NULL,
  PRIMARY KEY(user_id,id)
);

CREATE TRIGGER statistics_rhythm_name_delete BEFORE DELETE ON source_items
WHEN OLD.enc=1 AND OLD.title_enc IS NOT NULL AND (
  EXISTS(SELECT 1 FROM sources WHERE id=OLD.source_id AND type='rhythm')
  OR EXISTS(SELECT 1 FROM statistics_rhythm_item_events WHERE user_id=OLD.user_id AND item_id=OLD.id))
BEGIN
  INSERT INTO statistics_rhythm_item_names(user_id,id,source_id,title,title_enc,enc,recorded_at)
  VALUES(OLD.user_id,OLD.id,OLD.source_id,'',OLD.title_enc,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  ON CONFLICT(user_id,id) DO UPDATE SET source_id=excluded.source_id,title=excluded.title,
    title_enc=excluded.title_enc,enc=excluded.enc,recorded_at=excluded.recorded_at;
END;

-- Removing a Rhythm source retracts its future schedule, not the practices already done.
-- FK cascade deletes completion_log after its source has gone. Explicit unmarking still
-- happens while the source exists and invalidates the snapshot as before. Other tools keep
-- their existing deletion behavior; account deletion explicitly purges these snapshots.
DROP TRIGGER statistics_completion_delete;
CREATE TRIGGER statistics_completion_delete AFTER DELETE ON completion_log BEGIN
  UPDATE statistics_completion_state SET active=0 WHERE source_key=OLD.source_key
    AND (source_type!='rhythm' OR EXISTS(SELECT 1 FROM sources WHERE id=OLD.source_id));
END;

CREATE TRIGGER statistics_rhythm_name_transfer BEFORE UPDATE OF user_id ON source_items
WHEN OLD.enc=1 AND OLD.title_enc IS NOT NULL AND OLD.user_id IS NOT NEW.user_id AND (
  EXISTS(SELECT 1 FROM sources WHERE id=OLD.source_id AND type='rhythm')
  OR EXISTS(SELECT 1 FROM statistics_rhythm_item_events WHERE user_id=OLD.user_id AND item_id=OLD.id))
BEGIN
  INSERT INTO statistics_rhythm_item_names(user_id,id,source_id,title,title_enc,enc,recorded_at)
  VALUES(OLD.user_id,OLD.id,OLD.source_id,'',OLD.title_enc,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  ON CONFLICT(user_id,id) DO UPDATE SET source_id=excluded.source_id,title=excluded.title,
    title_enc=excluded.title_enc,enc=excluded.enc,recorded_at=excluded.recorded_at;
END;
