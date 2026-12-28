-- F5A: metadados de sincronização; valores/IDs/cifra das tabelas atuais permanecem.
-- Executar este arquivo como um batch transacional, incluindo bootstrap e triggers.
CREATE TABLE finance_sync_clock (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  version INTEGER NOT NULL CHECK(version BETWEEN 0 AND 9007199254740991),
  retained_from INTEGER NOT NULL DEFAULT 0 CHECK(retained_from BETWEEN 0 AND version)
);
INSERT INTO finance_sync_clock(singleton,version) VALUES(1,0);

CREATE TABLE finance_sync_versions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  resource TEXT NOT NULL CHECK(resource IN ('book','account','transaction','subscription')),
  id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),
  deleted INTEGER NOT NULL CHECK(deleted IN (0,1)),
  PRIMARY KEY(user_id,resource,id)
);
CREATE UNIQUE INDEX idx_finance_sync_version ON finance_sync_versions(version);
CREATE INDEX idx_finance_sync_user_version ON finance_sync_versions(user_id,version);

-- Uma versão inicial por registro, sem regravar conteúdo ou inventar histórico.
INSERT INTO finance_sync_versions(user_id,resource,id,version,deleted)
SELECT user_id,resource,id,ROW_NUMBER() OVER(ORDER BY user_id,resource,id),0 FROM (
  SELECT user_id,'book' AS resource,id FROM finance_books
  UNION ALL
  SELECT user_id,'account' AS resource,id FROM finance_accounts
  UNION ALL
  SELECT user_id,'transaction' AS resource,id FROM finance_transactions
  UNION ALL
  SELECT user_id,'subscription' AS resource,id FROM finance_subscriptions
);
UPDATE finance_sync_clock SET version=COALESCE((SELECT MAX(version) FROM finance_sync_versions),0) WHERE singleton=1;

CREATE TABLE finance_sync_receipts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  resource TEXT NOT NULL CHECK(resource IN ('book','account','transaction','subscription')),
  id TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  base_version INTEGER CHECK(base_version BETWEEN 1 AND 9007199254740991),
  version INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(user_id,operation_id),
  CONSTRAINT finance_sync_effect_required CHECK(version IS NULL OR version > COALESCE(base_version,0))
);
-- Reserva, efeito e conclusão pertencem ao MESMO batch. NULL nunca é um recibo confirmado.
CREATE TRIGGER finance_sync_compare BEFORE INSERT ON finance_sync_receipts
WHEN NEW.base_version IS NOT (SELECT version FROM finance_sync_versions
  WHERE user_id=NEW.user_id AND resource=NEW.resource AND id=NEW.id)
BEGIN
  SELECT RAISE(ABORT,'finance_version_conflict');
END;

-- A exclusão do usuário não deve recriar metadados durante as cascatas.
CREATE TRIGGER sync_finance_books_insert AFTER INSERT ON finance_books
WHEN EXISTS(SELECT 1 FROM users WHERE id=NEW.user_id)
BEGIN
  UPDATE finance_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO finance_sync_versions(user_id,resource,id,version,deleted)
  VALUES(NEW.user_id,'book',NEW.id,(SELECT version FROM finance_sync_clock WHERE singleton=1),0)
  ON CONFLICT(user_id,resource,id) DO UPDATE SET version=excluded.version,deleted=excluded.deleted;
END;

-- A exclusão do usuário não deve recriar metadados durante as cascatas.
CREATE TRIGGER sync_finance_books_update AFTER UPDATE ON finance_books
WHEN EXISTS(SELECT 1 FROM users WHERE id=NEW.user_id)
BEGIN
  UPDATE finance_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO finance_sync_versions(user_id,resource,id,version,deleted)
  VALUES(NEW.user_id,'book',NEW.id,(SELECT version FROM finance_sync_clock WHERE singleton=1),0)
  ON CONFLICT(user_id,resource,id) DO UPDATE SET version=excluded.version,deleted=excluded.deleted;
END;

-- A exclusão do usuário não deve recriar metadados durante as cascatas.
CREATE TRIGGER sync_finance_books_delete AFTER DELETE ON finance_books
WHEN EXISTS(SELECT 1 FROM users WHERE id=OLD.user_id)
BEGIN
  UPDATE finance_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO finance_sync_versions(user_id,resource,id,version,deleted)
  VALUES(OLD.user_id,'book',OLD.id,(SELECT version FROM finance_sync_clock WHERE singleton=1),1)
  ON CONFLICT(user_id,resource,id) DO UPDATE SET version=excluded.version,deleted=excluded.deleted;
END;

-- A exclusão do usuário não deve recriar metadados durante as cascatas.
CREATE TRIGGER sync_finance_accounts_insert AFTER INSERT ON finance_accounts
WHEN EXISTS(SELECT 1 FROM users WHERE id=NEW.user_id)
BEGIN
  UPDATE finance_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO finance_sync_versions(user_id,resource,id,version,deleted)
  VALUES(NEW.user_id,'account',NEW.id,(SELECT version FROM finance_sync_clock WHERE singleton=1),0)
  ON CONFLICT(user_id,resource,id) DO UPDATE SET version=excluded.version,deleted=excluded.deleted;
END;

-- A exclusão do usuário não deve recriar metadados durante as cascatas.
CREATE TRIGGER sync_finance_accounts_update AFTER UPDATE ON finance_accounts
WHEN EXISTS(SELECT 1 FROM users WHERE id=NEW.user_id)
BEGIN
  UPDATE finance_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO finance_sync_versions(user_id,resource,id,version,deleted)
  VALUES(NEW.user_id,'account',NEW.id,(SELECT version FROM finance_sync_clock WHERE singleton=1),0)
  ON CONFLICT(user_id,resource,id) DO UPDATE SET version=excluded.version,deleted=excluded.deleted;
END;

-- A exclusão do usuário não deve recriar metadados durante as cascatas.
CREATE TRIGGER sync_finance_accounts_delete AFTER DELETE ON finance_accounts
WHEN EXISTS(SELECT 1 FROM users WHERE id=OLD.user_id)
BEGIN
  UPDATE finance_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO finance_sync_versions(user_id,resource,id,version,deleted)
  VALUES(OLD.user_id,'account',OLD.id,(SELECT version FROM finance_sync_clock WHERE singleton=1),1)
  ON CONFLICT(user_id,resource,id) DO UPDATE SET version=excluded.version,deleted=excluded.deleted;
END;

-- A exclusão do usuário não deve recriar metadados durante as cascatas.
CREATE TRIGGER sync_finance_transactions_insert AFTER INSERT ON finance_transactions
WHEN EXISTS(SELECT 1 FROM users WHERE id=NEW.user_id)
BEGIN
  UPDATE finance_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO finance_sync_versions(user_id,resource,id,version,deleted)
  VALUES(NEW.user_id,'transaction',NEW.id,(SELECT version FROM finance_sync_clock WHERE singleton=1),0)
  ON CONFLICT(user_id,resource,id) DO UPDATE SET version=excluded.version,deleted=excluded.deleted;
END;

-- A exclusão do usuário não deve recriar metadados durante as cascatas.
CREATE TRIGGER sync_finance_transactions_update AFTER UPDATE ON finance_transactions
WHEN EXISTS(SELECT 1 FROM users WHERE id=NEW.user_id)
BEGIN
  UPDATE finance_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO finance_sync_versions(user_id,resource,id,version,deleted)
  VALUES(NEW.user_id,'transaction',NEW.id,(SELECT version FROM finance_sync_clock WHERE singleton=1),0)
  ON CONFLICT(user_id,resource,id) DO UPDATE SET version=excluded.version,deleted=excluded.deleted;
END;

-- A exclusão do usuário não deve recriar metadados durante as cascatas.
CREATE TRIGGER sync_finance_transactions_delete AFTER DELETE ON finance_transactions
WHEN EXISTS(SELECT 1 FROM users WHERE id=OLD.user_id)
BEGIN
  UPDATE finance_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO finance_sync_versions(user_id,resource,id,version,deleted)
  VALUES(OLD.user_id,'transaction',OLD.id,(SELECT version FROM finance_sync_clock WHERE singleton=1),1)
  ON CONFLICT(user_id,resource,id) DO UPDATE SET version=excluded.version,deleted=excluded.deleted;
END;

-- A exclusão do usuário não deve recriar metadados durante as cascatas.
CREATE TRIGGER sync_finance_subscriptions_insert AFTER INSERT ON finance_subscriptions
WHEN EXISTS(SELECT 1 FROM users WHERE id=NEW.user_id)
BEGIN
  UPDATE finance_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO finance_sync_versions(user_id,resource,id,version,deleted)
  VALUES(NEW.user_id,'subscription',NEW.id,(SELECT version FROM finance_sync_clock WHERE singleton=1),0)
  ON CONFLICT(user_id,resource,id) DO UPDATE SET version=excluded.version,deleted=excluded.deleted;
END;

-- A exclusão do usuário não deve recriar metadados durante as cascatas.
CREATE TRIGGER sync_finance_subscriptions_update AFTER UPDATE ON finance_subscriptions
WHEN EXISTS(SELECT 1 FROM users WHERE id=NEW.user_id)
BEGIN
  UPDATE finance_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO finance_sync_versions(user_id,resource,id,version,deleted)
  VALUES(NEW.user_id,'subscription',NEW.id,(SELECT version FROM finance_sync_clock WHERE singleton=1),0)
  ON CONFLICT(user_id,resource,id) DO UPDATE SET version=excluded.version,deleted=excluded.deleted;
END;

-- A exclusão do usuário não deve recriar metadados durante as cascatas.
CREATE TRIGGER sync_finance_subscriptions_delete AFTER DELETE ON finance_subscriptions
WHEN EXISTS(SELECT 1 FROM users WHERE id=OLD.user_id)
BEGIN
  UPDATE finance_sync_clock SET version=version+1 WHERE singleton=1;
  INSERT INTO finance_sync_versions(user_id,resource,id,version,deleted)
  VALUES(OLD.user_id,'subscription',OLD.id,(SELECT version FROM finance_sync_clock WHERE singleton=1),1)
  ON CONFLICT(user_id,resource,id) DO UPDATE SET version=excluded.version,deleted=excluded.deleted;
END;
