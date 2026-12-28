-- Preferências de Hoje fazem parte do documento personalizado de Tarefas.
-- A migration é aditiva: fontes e pessoas existentes continuam com o padrão visível.
CREATE TRIGGER sync_task_prefs_insert AFTER INSERT ON user_source_prefs
WHEN EXISTS(SELECT 1 FROM sources WHERE id=NEW.source_id AND type='tasks') BEGIN
  UPDATE task_sync_clock SET version=version+1 WHERE singleton=1;
  UPDATE task_sync_versions SET version=(SELECT version FROM task_sync_clock)
  WHERE resource='source' AND id=NEW.source_id;
END;
CREATE TRIGGER sync_task_prefs_update AFTER UPDATE ON user_source_prefs
WHEN EXISTS(SELECT 1 FROM sources WHERE id=NEW.source_id AND type='tasks') BEGIN
  UPDATE task_sync_clock SET version=version+1 WHERE singleton=1;
  UPDATE task_sync_versions SET version=(SELECT version FROM task_sync_clock)
  WHERE resource='source' AND id=NEW.source_id;
END;
CREATE TRIGGER sync_task_prefs_delete AFTER DELETE ON user_source_prefs
WHEN EXISTS(SELECT 1 FROM sources WHERE id=OLD.source_id AND type='tasks') BEGIN
  UPDATE task_sync_clock SET version=version+1 WHERE singleton=1;
  UPDATE task_sync_versions SET version=(SELECT version FROM task_sync_clock)
  WHERE resource='source' AND id=OLD.source_id;
END;
