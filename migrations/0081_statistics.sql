-- Cobertura pessoal a partir desta migration. Não retroage programação nem copia texto.
CREATE TABLE statistics_coverage (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL
);
INSERT INTO statistics_coverage(user_id,started_at)
  SELECT id,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM users;
CREATE TRIGGER statistics_user_insert AFTER INSERT ON users BEGIN
  INSERT INTO statistics_coverage(user_id,started_at)
  VALUES(NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
-- A projeção histórica usa o fuso atual. Uma mudança de fuso reinicia a cobertura segura.
CREATE TRIGGER statistics_user_timezone AFTER UPDATE OF time_zone ON users
WHEN OLD.time_zone IS NOT NEW.time_zone BEGIN
  UPDATE statistics_coverage SET started_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id=NEW.id;
END;

CREATE TABLE statistics_rhythm_item_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  dow_json TEXT,
  active INTEGER NOT NULL CHECK(active IN (0,1)),
  recorded_at TEXT NOT NULL
);
CREATE INDEX statistics_rhythm_item_user_time ON statistics_rhythm_item_events(user_id,recorded_at);
INSERT INTO statistics_rhythm_item_events(user_id,source_id,item_id,dow_json,active,recorded_at)
  SELECT i.user_id,i.source_id,i.id,
    CASE WHEN json_valid(i.payload_json) THEN json_extract(i.payload_json,'$.dow') ELSE NULL END,
    CASE WHEN i.hidden=0 AND COALESCE(i.kind,'')!='anchor' THEN 1 ELSE 0 END,
    strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM source_items i JOIN sources s ON s.id=i.source_id AND s.type='rhythm';
CREATE TRIGGER statistics_rhythm_item_insert AFTER INSERT ON source_items
WHEN EXISTS(SELECT 1 FROM sources WHERE id=NEW.source_id AND type='rhythm') BEGIN
  INSERT INTO statistics_rhythm_item_events(user_id,source_id,item_id,dow_json,active,recorded_at)
  VALUES(NEW.user_id,NEW.source_id,NEW.id,
    CASE WHEN json_valid(NEW.payload_json) THEN json_extract(NEW.payload_json,'$.dow') ELSE NULL END,
    CASE WHEN NEW.hidden=0 AND COALESCE(NEW.kind,'')!='anchor' THEN 1 ELSE 0 END,
    strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER statistics_rhythm_item_update AFTER UPDATE OF payload_json,hidden,kind ON source_items
WHEN EXISTS(SELECT 1 FROM sources WHERE id=NEW.source_id AND type='rhythm') BEGIN
  INSERT INTO statistics_rhythm_item_events(user_id,source_id,item_id,dow_json,active,recorded_at)
  VALUES(NEW.user_id,NEW.source_id,NEW.id,
    CASE WHEN json_valid(NEW.payload_json) THEN json_extract(NEW.payload_json,'$.dow') ELSE NULL END,
    CASE WHEN NEW.hidden=0 AND COALESCE(NEW.kind,'')!='anchor' THEN 1 ELSE 0 END,
    strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER statistics_rhythm_item_delete BEFORE DELETE ON source_items
WHEN EXISTS(SELECT 1 FROM sources WHERE id=OLD.source_id AND type='rhythm') BEGIN
  INSERT INTO statistics_rhythm_item_events(user_id,source_id,item_id,dow_json,active,recorded_at)
  VALUES(OLD.user_id,OLD.source_id,OLD.id,NULL,0,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

CREATE TABLE statistics_rhythm_source_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  active INTEGER NOT NULL CHECK(active IN (0,1)),
  recorded_at TEXT NOT NULL
);
CREATE INDEX statistics_rhythm_source_user_time ON statistics_rhythm_source_events(user_id,recorded_at);
INSERT INTO statistics_rhythm_source_events(user_id,source_id,active,recorded_at)
  SELECT user_id,id,CASE WHEN hidden=0 AND archived_at IS NULL THEN 1 ELSE 0 END,
    strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM sources WHERE type='rhythm';
CREATE TRIGGER statistics_rhythm_source_insert AFTER INSERT ON sources WHEN NEW.type='rhythm' BEGIN
  INSERT INTO statistics_rhythm_source_events(user_id,source_id,active,recorded_at)
  VALUES(NEW.user_id,NEW.id,CASE WHEN NEW.hidden=0 AND NEW.archived_at IS NULL THEN 1 ELSE 0 END,
    strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER statistics_rhythm_source_update AFTER UPDATE OF hidden,archived_at ON sources WHEN NEW.type='rhythm' BEGIN
  INSERT INTO statistics_rhythm_source_events(user_id,source_id,active,recorded_at)
  VALUES(NEW.user_id,NEW.id,CASE WHEN NEW.hidden=0 AND NEW.archived_at IS NULL THEN 1 ELSE 0 END,
    strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER statistics_rhythm_source_delete BEFORE DELETE ON sources WHEN OLD.type='rhythm' BEGIN
  INSERT INTO statistics_rhythm_source_events(user_id,source_id,active,recorded_at)
  VALUES(OLD.user_id,OLD.id,0,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

-- Espelho estrutural da conclusão atual. Permanece após exclusão de item/fonte;
-- desmarcar ou excluir invalida a marca. completed_at preserva o registro canônico.
CREATE TABLE statistics_completion_state (
  source_key TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  source_type TEXT NOT NULL,
  scope_key TEXT,
  completed_at TEXT NOT NULL,
  active INTEGER NOT NULL CHECK(active IN (0,1))
);
CREATE INDEX statistics_completion_user_time ON statistics_completion_state(user_id,completed_at,active);
CREATE TRIGGER statistics_completion_insert AFTER INSERT ON completion_log
WHEN NEW.done=1 AND NEW.completed_at IS NOT NULL AND EXISTS(SELECT 1 FROM sources WHERE id=NEW.source_id) BEGIN
  INSERT INTO statistics_completion_state(source_key,user_id,source_id,source_type,scope_key,completed_at,active)
  SELECT NEW.source_key,NEW.user_id,NEW.source_id,s.type,NEW.scope_key,NEW.completed_at,1
  FROM sources s WHERE s.id=NEW.source_id
  ON CONFLICT(source_key) DO UPDATE SET user_id=excluded.user_id,source_id=excluded.source_id,
    source_type=excluded.source_type,scope_key=excluded.scope_key,completed_at=excluded.completed_at,active=1;
END;
CREATE TRIGGER statistics_completion_update AFTER UPDATE ON completion_log
WHEN NEW.done=1 AND NEW.completed_at IS NOT NULL AND EXISTS(SELECT 1 FROM sources WHERE id=NEW.source_id) BEGIN
  INSERT INTO statistics_completion_state(source_key,user_id,source_id,source_type,scope_key,completed_at,active)
  SELECT NEW.source_key,NEW.user_id,NEW.source_id,s.type,NEW.scope_key,NEW.completed_at,1
  FROM sources s WHERE s.id=NEW.source_id
  ON CONFLICT(source_key) DO UPDATE SET user_id=excluded.user_id,source_id=excluded.source_id,
    source_type=excluded.source_type,scope_key=excluded.scope_key,completed_at=excluded.completed_at,active=1;
END;
CREATE TRIGGER statistics_completion_delete AFTER DELETE ON completion_log BEGIN
  UPDATE statistics_completion_state SET active=0 WHERE source_key=OLD.source_key;
END;
