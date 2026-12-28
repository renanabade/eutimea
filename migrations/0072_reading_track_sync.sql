-- Metadados de sincronização para tracks e presenças. Não altera registros legados.
CREATE TABLE reading_track_sync_versions (
  resource TEXT NOT NULL CHECK(resource IN ('track','daily')),
  id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  version INTEGER NOT NULL UNIQUE,
  deleted INTEGER NOT NULL CHECK(deleted IN (0,1)),
  PRIMARY KEY(resource,id)
);
CREATE INDEX reading_track_sync_source_version ON reading_track_sync_versions(source_id,version);

-- Os tracks existentes só ganham ponteiro de réplica; seus IDs e campos não são regravados.
INSERT INTO reading_track_sync_versions(resource,id,source_id,owner_id,version,deleted)
SELECT resource,id,source_id,owner_id,(SELECT version FROM reading_sync_clock)+ROW_NUMBER() OVER (ORDER BY resource,id),0 FROM (
  SELECT 'track' resource,t.id,t.source_id,t.user_id owner_id FROM reading_tracks t
  UNION ALL
  SELECT 'daily',e.track_id||'|'||e.local_date,t.source_id,e.user_id FROM reading_daily_entries e JOIN reading_tracks t ON t.id=e.track_id
);
UPDATE reading_sync_clock SET version=COALESCE((SELECT MAX(version) FROM reading_track_sync_versions),version) WHERE singleton=1;

DROP TRIGGER reading_sync_compare;
CREATE TRIGGER reading_sync_compare BEFORE INSERT ON reading_sync_receipts
WHEN NEW.base_version IS NOT (SELECT version FROM (
  SELECT resource,id,version FROM reading_sync_versions
  UNION ALL SELECT resource,id,version FROM reading_track_sync_versions
) WHERE resource=NEW.resource AND id=NEW.id)
BEGIN SELECT RAISE(ABORT,'reading_version_conflict'); END;

CREATE TRIGGER sync_reading_tracks_insert AFTER INSERT ON reading_tracks BEGIN
  UPDATE reading_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO reading_track_sync_versions VALUES('track',NEW.id,NEW.source_id,NEW.user_id,(SELECT version FROM reading_sync_clock),0)
  ON CONFLICT(resource,id) DO UPDATE SET version=excluded.version,deleted=0,owner_id=excluded.owner_id,source_id=excluded.source_id;
END;
CREATE TRIGGER sync_reading_tracks_update AFTER UPDATE ON reading_tracks BEGIN
  UPDATE reading_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO reading_track_sync_versions VALUES('track',NEW.id,NEW.source_id,NEW.user_id,(SELECT version FROM reading_sync_clock),0)
  ON CONFLICT(resource,id) DO UPDATE SET version=excluded.version,deleted=0,owner_id=excluded.owner_id,source_id=excluded.source_id;
END;
CREATE TRIGGER sync_reading_tracks_delete AFTER DELETE ON reading_tracks BEGIN
  UPDATE reading_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO reading_track_sync_versions VALUES('track',OLD.id,OLD.source_id,OLD.user_id,(SELECT version FROM reading_sync_clock),1)
  ON CONFLICT(resource,id) DO UPDATE SET version=excluded.version,deleted=1,owner_id=excluded.owner_id,source_id=excluded.source_id;
END;
CREATE TRIGGER sync_reading_daily_insert AFTER INSERT ON reading_daily_entries BEGIN
  UPDATE reading_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO reading_track_sync_versions VALUES('daily',NEW.track_id||'|'||NEW.local_date,(SELECT source_id FROM reading_tracks WHERE id=NEW.track_id),NEW.user_id,(SELECT version FROM reading_sync_clock),0)
  ON CONFLICT(resource,id) DO UPDATE SET version=excluded.version,deleted=0,owner_id=excluded.owner_id;
END;
CREATE TRIGGER sync_reading_daily_update AFTER UPDATE ON reading_daily_entries BEGIN
  UPDATE reading_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO reading_track_sync_versions VALUES('daily',NEW.track_id||'|'||NEW.local_date,(SELECT source_id FROM reading_tracks WHERE id=NEW.track_id),NEW.user_id,(SELECT version FROM reading_sync_clock),0)
  ON CONFLICT(resource,id) DO UPDATE SET version=excluded.version,deleted=0,owner_id=excluded.owner_id;
END;
CREATE TRIGGER sync_reading_daily_delete AFTER DELETE ON reading_daily_entries BEGIN
  UPDATE reading_sync_clock SET version=version+1 WHERE singleton=1;
  -- Em cascade de source/track o pai já pode ter saído. O tombstone do track encerra a projeção;
  -- sem source_id não criamos uma linha inválida nem retemos a conta.
  INSERT INTO reading_track_sync_versions(resource,id,source_id,owner_id,version,deleted)
  SELECT 'daily',OLD.track_id||'|'||OLD.local_date,source_id,OLD.user_id,(SELECT version FROM reading_sync_clock),1 FROM reading_tracks WHERE id=OLD.track_id
  ON CONFLICT(resource,id) DO UPDATE SET version=excluded.version,deleted=1,owner_id=excluded.owner_id;
END;
