-- Bloco 3: réplica de Tarefas/Hoje sobre as tabelas existentes.
-- O conteúdo continua em sources/source_items/completion_log; aqui vivem somente versões e recibos.
CREATE TABLE task_sync_clock (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  version INTEGER NOT NULL CHECK(version BETWEEN 0 AND 9007199254740991)
);
INSERT INTO task_sync_clock(singleton,version) VALUES(1,0);

CREATE TABLE task_sync_versions (
  resource TEXT NOT NULL CHECK(resource IN ('source','item','completion')),
  id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),
  deleted INTEGER NOT NULL CHECK(deleted IN (0,1)),
  PRIMARY KEY(resource,id)
);
CREATE UNIQUE INDEX idx_task_sync_version ON task_sync_versions(version);
CREATE INDEX idx_task_sync_source_version ON task_sync_versions(source_id,version);
CREATE INDEX idx_task_sync_owner_version ON task_sync_versions(owner_id,version);

INSERT INTO task_sync_versions(resource,id,source_id,owner_id,version,deleted)
SELECT resource,id,source_id,owner_id,ROW_NUMBER() OVER(ORDER BY resource,id),0 FROM (
  SELECT 'source' AS resource,s.id,s.id AS source_id,s.user_id AS owner_id FROM sources s WHERE s.type='tasks'
  UNION ALL
  SELECT 'item',i.id,i.source_id,s.user_id FROM source_items i JOIN sources s ON s.id=i.source_id WHERE s.type='tasks'
  UNION ALL
  SELECT 'completion',c.source_key,c.source_id,s.user_id FROM completion_log c JOIN sources s ON s.id=c.source_id WHERE s.type='tasks'
);
UPDATE task_sync_clock SET version=COALESCE((SELECT MAX(version) FROM task_sync_versions),0) WHERE singleton=1;

CREATE TABLE task_sync_receipts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  resource TEXT NOT NULL CHECK(resource IN ('source','item','completion')),
  id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  base_version INTEGER,
  version INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(user_id,operation_id),
  CONSTRAINT task_sync_effect_required CHECK(version IS NULL OR version > COALESCE(base_version,0))
);
CREATE TRIGGER task_sync_compare BEFORE INSERT ON task_sync_receipts
WHEN NEW.base_version IS NOT (SELECT version FROM task_sync_versions WHERE resource=NEW.resource AND id=NEW.id)
BEGIN SELECT RAISE(ABORT,'task_version_conflict'); END;

CREATE TRIGGER sync_task_sources_insert AFTER INSERT ON sources WHEN NEW.type='tasks' BEGIN
  UPDATE task_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO task_sync_versions VALUES('source',NEW.id,NEW.id,NEW.user_id,(SELECT version FROM task_sync_clock),0)
  ON CONFLICT(resource,id) DO UPDATE SET source_id=excluded.source_id,owner_id=excluded.owner_id,version=excluded.version,deleted=0;
END;
CREATE TRIGGER sync_task_sources_update AFTER UPDATE ON sources WHEN NEW.type='tasks' BEGIN
  UPDATE task_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO task_sync_versions VALUES('source',NEW.id,NEW.id,NEW.user_id,(SELECT version FROM task_sync_clock),0)
  ON CONFLICT(resource,id) DO UPDATE SET owner_id=excluded.owner_id,version=excluded.version,deleted=0;
END;
CREATE TRIGGER sync_task_sources_delete AFTER DELETE ON sources WHEN OLD.type='tasks' BEGIN
  UPDATE task_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO task_sync_versions VALUES('source',OLD.id,OLD.id,OLD.user_id,(SELECT version FROM task_sync_clock),1)
  ON CONFLICT(resource,id) DO UPDATE SET version=excluded.version,deleted=1;
END;

CREATE TRIGGER sync_task_items_insert AFTER INSERT ON source_items
WHEN EXISTS(SELECT 1 FROM sources WHERE id=NEW.source_id AND type='tasks') BEGIN
  UPDATE task_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO task_sync_versions VALUES('item',NEW.id,NEW.source_id,NEW.user_id,(SELECT version FROM task_sync_clock),0)
  ON CONFLICT(resource,id) DO UPDATE SET source_id=excluded.source_id,owner_id=excluded.owner_id,version=excluded.version,deleted=0;
END;
CREATE TRIGGER sync_task_items_update AFTER UPDATE ON source_items
WHEN EXISTS(SELECT 1 FROM sources WHERE id=NEW.source_id AND type='tasks') BEGIN
  UPDATE task_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO task_sync_versions VALUES('item',NEW.id,NEW.source_id,NEW.user_id,(SELECT version FROM task_sync_clock),0)
  ON CONFLICT(resource,id) DO UPDATE SET version=excluded.version,deleted=0;
END;
CREATE TRIGGER sync_task_items_delete AFTER DELETE ON source_items
WHEN EXISTS(SELECT 1 FROM sources WHERE id=OLD.source_id AND type='tasks') BEGIN
  UPDATE task_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO task_sync_versions VALUES('item',OLD.id,OLD.source_id,OLD.user_id,(SELECT version FROM task_sync_clock),1)
  ON CONFLICT(resource,id) DO UPDATE SET version=excluded.version,deleted=1;
END;

-- A atribuição faz parte do documento do item; mudar só a pessoa responsável também o versiona.
CREATE TRIGGER sync_task_assignees_insert AFTER INSERT ON source_item_assignees
WHEN EXISTS(SELECT 1 FROM sources WHERE id=NEW.source_id AND type='tasks') BEGIN
  UPDATE task_sync_clock SET version=version+1 WHERE singleton=1;
  UPDATE task_sync_versions SET version=(SELECT version FROM task_sync_clock),deleted=0 WHERE resource='item' AND id=NEW.item_id;
END;
CREATE TRIGGER sync_task_assignees_update AFTER UPDATE ON source_item_assignees
WHEN EXISTS(SELECT 1 FROM sources WHERE id=NEW.source_id AND type='tasks') BEGIN
  UPDATE task_sync_clock SET version=version+1 WHERE singleton=1;
  UPDATE task_sync_versions SET version=(SELECT version FROM task_sync_clock),deleted=0 WHERE resource='item' AND id=NEW.item_id;
END;
CREATE TRIGGER sync_task_assignees_delete AFTER DELETE ON source_item_assignees
WHEN EXISTS(SELECT 1 FROM sources WHERE id=OLD.source_id AND type='tasks') BEGIN
  UPDATE task_sync_clock SET version=version+1 WHERE singleton=1;
  UPDATE task_sync_versions SET version=(SELECT version FROM task_sync_clock),deleted=0 WHERE resource='item' AND id=OLD.item_id;
END;

CREATE TRIGGER sync_task_completion_insert AFTER INSERT ON completion_log
WHEN EXISTS(SELECT 1 FROM sources WHERE id=NEW.source_id AND type='tasks') BEGIN
  UPDATE task_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO task_sync_versions VALUES('completion',NEW.source_key,NEW.source_id,(SELECT user_id FROM sources WHERE id=NEW.source_id),(SELECT version FROM task_sync_clock),0)
  ON CONFLICT(resource,id) DO UPDATE SET source_id=excluded.source_id,owner_id=excluded.owner_id,version=excluded.version,deleted=0;
END;
CREATE TRIGGER sync_task_completion_update AFTER UPDATE ON completion_log
WHEN EXISTS(SELECT 1 FROM sources WHERE id=NEW.source_id AND type='tasks') BEGIN
  UPDATE task_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO task_sync_versions VALUES('completion',NEW.source_key,NEW.source_id,(SELECT user_id FROM sources WHERE id=NEW.source_id),(SELECT version FROM task_sync_clock),0)
  ON CONFLICT(resource,id) DO UPDATE SET version=excluded.version,deleted=0;
END;
CREATE TRIGGER sync_task_completion_delete AFTER DELETE ON completion_log
WHEN EXISTS(SELECT 1 FROM sources WHERE id=OLD.source_id AND type='tasks') BEGIN
  UPDATE task_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO task_sync_versions VALUES('completion',OLD.source_key,OLD.source_id,(SELECT user_id FROM sources WHERE id=OLD.source_id),(SELECT version FROM task_sync_clock),1)
  ON CONFLICT(resource,id) DO UPDATE SET version=excluded.version,deleted=1;
END;

-- A lista de responsáveis viaja dentro do documento da fonte.
CREATE TRIGGER sync_task_members_insert AFTER INSERT ON source_members
WHEN EXISTS(SELECT 1 FROM sources WHERE id=NEW.source_id AND type='tasks') BEGIN
  UPDATE task_sync_clock SET version=version+1 WHERE singleton=1;
  UPDATE task_sync_versions SET version=(SELECT version FROM task_sync_clock) WHERE resource='source' AND id=NEW.source_id;
END;
CREATE TRIGGER sync_task_members_update AFTER UPDATE ON source_members
WHEN EXISTS(SELECT 1 FROM sources WHERE id=NEW.source_id AND type='tasks') BEGIN
  UPDATE task_sync_clock SET version=version+1 WHERE singleton=1;
  UPDATE task_sync_versions SET version=(SELECT version FROM task_sync_clock) WHERE resource='source' AND id=NEW.source_id;
END;
CREATE TRIGGER sync_task_members_delete AFTER DELETE ON source_members
WHEN EXISTS(SELECT 1 FROM sources WHERE id=OLD.source_id AND type='tasks') BEGIN
  UPDATE task_sync_clock SET version=version+1 WHERE singleton=1;
  UPDATE task_sync_versions SET version=(SELECT version FROM task_sync_clock) WHERE resource='source' AND id=OLD.source_id;
END;
