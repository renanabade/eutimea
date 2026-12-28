-- Independent Reading entities. Legacy ciphertext keeps its original AAD and IDs.
-- Old endpoints remain writable during migration; native books require no source.

CREATE TRIGGER reading_library_completion_log_insert AFTER INSERT ON completion_log BEGIN
 UPDATE reading_books SET legacy_done=CASE WHEN NEW.done=1 THEN 1 ELSE 0 END,version=version+1 WHERE legacy_source_id||'|'||id||'|'||id=NEW.source_key;
END;

CREATE TRIGGER reading_library_completion_log_update AFTER UPDATE ON completion_log BEGIN
 UPDATE reading_books SET legacy_done=CASE WHEN NEW.done=1 THEN 1 ELSE 0 END,version=version+1 WHERE legacy_source_id||'|'||id||'|'||id=NEW.source_key;
END;
CREATE TRIGGER reading_library_completion_log_delete AFTER DELETE ON completion_log WHEN EXISTS(SELECT 1 FROM sources WHERE id=OLD.source_id) BEGIN
 UPDATE reading_books SET legacy_done=0,version=version+1 WHERE legacy_source_id||'|'||id||'|'||id=OLD.source_key;
END;

CREATE TRIGGER reading_library_item_flags_insert AFTER INSERT ON item_flags WHEN NEW.flag='highlight' BEGIN
 UPDATE reading_books SET legacy_highlighted=CASE WHEN NEW.flag='highlight' AND NEW.value IS NOT NULL THEN 1 ELSE 0 END,version=version+1 WHERE legacy_source_id||'|'||id||'|'||id=NEW.source_key;
END;

CREATE TRIGGER reading_library_item_flags_update AFTER UPDATE ON item_flags WHEN NEW.flag='highlight' BEGIN
 UPDATE reading_books SET legacy_highlighted=CASE WHEN NEW.flag='highlight' AND NEW.value IS NOT NULL THEN 1 ELSE 0 END,version=version+1 WHERE legacy_source_id||'|'||id||'|'||id=NEW.source_key;
END;
CREATE TRIGGER reading_library_item_flags_delete AFTER DELETE ON item_flags WHEN OLD.flag='highlight' AND EXISTS(SELECT 1 FROM sources WHERE id=OLD.source_id) BEGIN
 UPDATE reading_books SET legacy_highlighted=0,version=version+1 WHERE legacy_source_id||'|'||id||'|'||id=OLD.source_key;
END;
CREATE TRIGGER reading_library_old_source_delete AFTER DELETE ON sources WHEN OLD.type='reading_list' BEGIN
 UPDATE reading_shelves SET deleted=1,version=version+1 WHERE id=OLD.id;
END;
CREATE TABLE reading_books (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 title TEXT NOT NULL DEFAULT '', title_enc TEXT, payload_json TEXT NOT NULL DEFAULT '{}', payload_enc TEXT,
 enc INTEGER NOT NULL DEFAULT 0, crypto_table TEXT NOT NULL DEFAULT 'reading_books',
 legacy_source_id TEXT, position INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0,
 version INTEGER NOT NULL DEFAULT 1, deleted INTEGER NOT NULL DEFAULT 0,
 legacy_done INTEGER NOT NULL DEFAULT 0, legacy_highlighted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX reading_books_owner ON reading_books(user_id);
CREATE TABLE reading_shelves (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 title TEXT NOT NULL DEFAULT '', title_enc TEXT, enc INTEGER NOT NULL DEFAULT 0,
 crypto_table TEXT NOT NULL DEFAULT 'reading_shelves', legacy_source_id TEXT,
 legacy_config TEXT NOT NULL DEFAULT '{}', version INTEGER NOT NULL DEFAULT 1,
 deleted INTEGER NOT NULL DEFAULT 0, internal INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE reading_shelf_books (
 shelf_id TEXT NOT NULL REFERENCES reading_shelves(id) ON DELETE CASCADE,
 book_id TEXT NOT NULL REFERENCES reading_books(id) ON DELETE CASCADE,
 PRIMARY KEY(shelf_id,book_id)
);
CREATE TABLE reading_shelf_areas (
 shelf_id TEXT NOT NULL REFERENCES reading_shelves(id) ON DELETE CASCADE,
 area_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
 PRIMARY KEY(shelf_id,area_id)
);
CREATE TABLE reading_book_members (
 book_id TEXT NOT NULL REFERENCES reading_books(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(book_id,user_id)
);
CREATE TABLE reading_shelf_members (
 shelf_id TEXT NOT NULL REFERENCES reading_shelves(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(shelf_id,user_id)
);
CREATE TABLE reading_sessions (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 book_id TEXT NOT NULL REFERENCES reading_books(id) ON DELETE CASCADE,
 status TEXT NOT NULL, progress_page INTEGER, progress_percent REAL,
 started_at TEXT NOT NULL, finished_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 legacy INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX reading_sessions_owner ON reading_sessions(user_id,book_id);
CREATE TABLE reading_days (
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 track_id TEXT NOT NULL REFERENCES reading_sessions(id) ON DELETE CASCADE,
 local_date TEXT NOT NULL, page INTEGER, percent REAL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 PRIMARY KEY(user_id,track_id,local_date)
);
CREATE TABLE reading_activity_versions (
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 book_id TEXT NOT NULL REFERENCES reading_books(id) ON DELETE CASCADE,
 version INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(user_id,book_id)
);
CREATE TABLE reading_queue (
 user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 book_ids_json TEXT NOT NULL DEFAULT '[]', version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE reading_library_receipts (
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 operation_id TEXT NOT NULL, input_hash TEXT NOT NULL, version INTEGER NOT NULL, attempt TEXT NOT NULL,
 PRIMARY KEY(user_id,operation_id)
);
INSERT INTO reading_shelves(id,user_id,title,title_enc,enc,crypto_table,legacy_source_id,legacy_config,deleted,internal)
 SELECT id,user_id,title,title_enc,enc,'sources',id,config_json,
 CASE WHEN archived_at IS NOT NULL OR json_extract(config_json,'$.reading_shelf_archived')=1 THEN 1 ELSE 0 END,
 COALESCE(json_extract(config_json,'$.reading_library'),0)
 FROM sources WHERE type='reading_list';
INSERT INTO reading_books(id,user_id,title,title_enc,payload_json,payload_enc,enc,crypto_table,legacy_source_id,position,hidden)
 SELECT i.id,i.user_id,i.title,i.title_enc,i.payload_json,i.payload_enc,i.enc,'source_items',i.source_id,i.position,i.hidden
 FROM source_items i JOIN sources s ON s.id=i.source_id WHERE s.type='reading_list';
INSERT OR IGNORE INTO reading_shelf_books SELECT s.id,b.id FROM reading_shelves s JOIN reading_books b ON b.legacy_source_id=s.id
 WHERE b.id NOT IN (SELECT value FROM json_each(s.legacy_config,'$.reading_excluded'));
INSERT OR IGNORE INTO reading_shelf_books SELECT s.id,b.id FROM reading_shelves s,json_each(s.legacy_config,'$.reading_refs') r
 JOIN reading_books b ON b.id=r.value WHERE b.id NOT IN (SELECT value FROM json_each(s.legacy_config,'$.reading_excluded'));
INSERT INTO reading_shelf_areas SELECT c.source_id,c.category_id FROM source_categories c JOIN reading_shelves s ON s.id=c.source_id;
INSERT INTO reading_shelf_members SELECT m.source_id,m.user_id FROM source_members m JOIN reading_shelves s ON s.id=m.source_id;
INSERT INTO reading_book_members SELECT b.id,m.user_id FROM reading_books b JOIN source_members m ON m.source_id=b.legacy_source_id;
INSERT INTO reading_sessions SELECT t.id,t.user_id,t.item_id,t.status,t.progress_page,t.progress_percent,t.started_at,t.finished_at,t.created_at,t.updated_at,1 FROM reading_tracks t;
INSERT INTO reading_days SELECT * FROM reading_daily_entries;
INSERT INTO reading_activity_versions SELECT user_id,book_id,1 FROM reading_sessions GROUP BY user_id,book_id;
INSERT OR IGNORE INTO reading_queue(user_id,book_ids_json) SELECT user_id,json_extract(config_json,'$.reading_queue') FROM sources WHERE type='reading_list' AND json_type(config_json,'$.reading_queue')='array' ORDER BY position;
UPDATE reading_books SET legacy_done=EXISTS(SELECT 1 FROM completion_log c WHERE c.source_key=reading_books.legacy_source_id||'|'||reading_books.id||'|'||reading_books.id AND c.done=1),
 legacy_highlighted=EXISTS(SELECT 1 FROM item_flags f WHERE f.source_key=reading_books.legacy_source_id||'|'||reading_books.id||'|'||reading_books.id AND f.flag='highlight' AND f.value IS NOT NULL);

CREATE TRIGGER reading_library_old_item_insert AFTER INSERT ON source_items WHEN EXISTS(SELECT 1 FROM reading_shelves WHERE id=NEW.source_id) BEGIN
 INSERT INTO reading_books(id,user_id,title,title_enc,payload_json,payload_enc,enc,crypto_table,legacy_source_id,position,hidden) VALUES(NEW.id,NEW.user_id,NEW.title,NEW.title_enc,NEW.payload_json,NEW.payload_enc,NEW.enc,'source_items',NEW.source_id,NEW.position,NEW.hidden)
 ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id,title=excluded.title,title_enc=excluded.title_enc,payload_json=excluded.payload_json,payload_enc=excluded.payload_enc,enc=excluded.enc,hidden=excluded.hidden,position=excluded.position,version=reading_books.version+1,deleted=0;
 INSERT OR IGNORE INTO reading_shelf_books SELECT NEW.source_id,NEW.id WHERE NEW.id NOT IN (SELECT value FROM reading_shelves s,json_each(s.legacy_config,'$.reading_excluded') WHERE s.id=NEW.source_id);
 INSERT OR IGNORE INTO reading_book_members SELECT NEW.id,user_id FROM reading_shelf_members WHERE shelf_id=NEW.source_id;
END;

CREATE TRIGGER reading_library_old_item_update AFTER UPDATE ON source_items WHEN EXISTS(SELECT 1 FROM reading_shelves WHERE id=NEW.source_id) BEGIN
 INSERT INTO reading_books(id,user_id,title,title_enc,payload_json,payload_enc,enc,crypto_table,legacy_source_id,position,hidden) VALUES(NEW.id,NEW.user_id,NEW.title,NEW.title_enc,NEW.payload_json,NEW.payload_enc,NEW.enc,'source_items',NEW.source_id,NEW.position,NEW.hidden)
 ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id,title=excluded.title,title_enc=excluded.title_enc,payload_json=excluded.payload_json,payload_enc=excluded.payload_enc,enc=excluded.enc,hidden=excluded.hidden,position=excluded.position,version=reading_books.version+1,deleted=0;
 INSERT OR IGNORE INTO reading_shelf_books SELECT NEW.source_id,NEW.id WHERE NEW.id NOT IN (SELECT value FROM reading_shelves s,json_each(s.legacy_config,'$.reading_excluded') WHERE s.id=NEW.source_id);
 INSERT OR IGNORE INTO reading_book_members SELECT NEW.id,user_id FROM reading_shelf_members WHERE shelf_id=NEW.source_id;
END;
CREATE TRIGGER reading_library_old_item_delete AFTER DELETE ON source_items WHEN EXISTS(SELECT 1 FROM sources WHERE id=OLD.source_id) BEGIN
 UPDATE reading_books SET deleted=1,title='',title_enc=NULL,payload_json='{}',payload_enc=NULL,version=version+1 WHERE id=OLD.id;
 DELETE FROM reading_sessions WHERE book_id=OLD.id;
END;

CREATE TRIGGER reading_library_old_source_insert AFTER INSERT ON sources WHEN NEW.type='reading_list' BEGIN
 INSERT INTO reading_shelves(id,user_id,title,title_enc,enc,crypto_table,legacy_source_id,legacy_config,internal,deleted)
 VALUES(NEW.id,NEW.user_id,NEW.title,NEW.title_enc,NEW.enc,'sources',NEW.id,NEW.config_json,COALESCE(json_extract(NEW.config_json,'$.reading_library'),0),CASE WHEN NEW.archived_at IS NOT NULL OR json_extract(NEW.config_json,'$.reading_shelf_archived')=1 THEN 1 ELSE 0 END)
 ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id,title=excluded.title,title_enc=excluded.title_enc,enc=excluded.enc,legacy_config=excluded.legacy_config,internal=excluded.internal,deleted=excluded.deleted,version=reading_shelves.version+1;
 DELETE FROM reading_shelf_books WHERE shelf_id=NEW.id;
 INSERT OR IGNORE INTO reading_shelf_books SELECT NEW.id,b.id FROM reading_books b WHERE (b.legacy_source_id=NEW.id OR b.id IN (SELECT value FROM json_each(NEW.config_json,'$.reading_refs'))) AND b.id NOT IN (SELECT value FROM json_each(NEW.config_json,'$.reading_excluded'));
 INSERT INTO reading_queue(user_id,book_ids_json) SELECT NEW.user_id,json_extract(NEW.config_json,'$.reading_queue') WHERE json_type(NEW.config_json,'$.reading_queue')='array'
 ON CONFLICT(user_id) DO UPDATE SET book_ids_json=excluded.book_ids_json,version=reading_queue.version+1;
END;
CREATE TRIGGER reading_library_old_track_insert AFTER INSERT ON reading_tracks BEGIN
 INSERT INTO reading_sessions(id,user_id,book_id,status,progress_page,progress_percent,started_at,finished_at,created_at,updated_at,legacy)
 VALUES(NEW.id,NEW.user_id,NEW.item_id,NEW.status,NEW.progress_page,NEW.progress_percent,NEW.started_at,NEW.finished_at,NEW.created_at,NEW.updated_at,1)
 ON CONFLICT(id) DO UPDATE SET status=excluded.status,progress_page=excluded.progress_page,progress_percent=excluded.progress_percent,finished_at=excluded.finished_at,updated_at=excluded.updated_at;
END;
CREATE TRIGGER reading_library_old_daily_insert AFTER INSERT ON reading_daily_entries BEGIN
 INSERT INTO reading_days VALUES(NEW.user_id,NEW.track_id,NEW.local_date,NEW.page,NEW.percent,NEW.created_at,NEW.updated_at)
 ON CONFLICT(user_id,track_id,local_date) DO UPDATE SET page=excluded.page,percent=excluded.percent,updated_at=excluded.updated_at;
END;

CREATE TRIGGER reading_library_old_source_update AFTER UPDATE ON sources WHEN NEW.type='reading_list' BEGIN
 INSERT INTO reading_shelves(id,user_id,title,title_enc,enc,crypto_table,legacy_source_id,legacy_config,internal,deleted)
 VALUES(NEW.id,NEW.user_id,NEW.title,NEW.title_enc,NEW.enc,'sources',NEW.id,NEW.config_json,COALESCE(json_extract(NEW.config_json,'$.reading_library'),0),CASE WHEN NEW.archived_at IS NOT NULL OR json_extract(NEW.config_json,'$.reading_shelf_archived')=1 THEN 1 ELSE 0 END)
 ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id,title=excluded.title,title_enc=excluded.title_enc,enc=excluded.enc,legacy_config=excluded.legacy_config,internal=excluded.internal,deleted=excluded.deleted,version=reading_shelves.version+1;
 DELETE FROM reading_shelf_books WHERE shelf_id=NEW.id;
 INSERT OR IGNORE INTO reading_shelf_books SELECT NEW.id,b.id FROM reading_books b WHERE (b.legacy_source_id=NEW.id OR b.id IN (SELECT value FROM json_each(NEW.config_json,'$.reading_refs'))) AND b.id NOT IN (SELECT value FROM json_each(NEW.config_json,'$.reading_excluded'));
 INSERT INTO reading_queue(user_id,book_ids_json) SELECT NEW.user_id,json_extract(NEW.config_json,'$.reading_queue') WHERE json_type(NEW.config_json,'$.reading_queue')='array'
 ON CONFLICT(user_id) DO UPDATE SET book_ids_json=excluded.book_ids_json,version=reading_queue.version+1;
END;
CREATE TRIGGER reading_library_old_track_update AFTER UPDATE ON reading_tracks BEGIN
 INSERT INTO reading_sessions(id,user_id,book_id,status,progress_page,progress_percent,started_at,finished_at,created_at,updated_at,legacy)
 VALUES(NEW.id,NEW.user_id,NEW.item_id,NEW.status,NEW.progress_page,NEW.progress_percent,NEW.started_at,NEW.finished_at,NEW.created_at,NEW.updated_at,1)
 ON CONFLICT(id) DO UPDATE SET status=excluded.status,progress_page=excluded.progress_page,progress_percent=excluded.progress_percent,finished_at=excluded.finished_at,updated_at=excluded.updated_at;
END;
CREATE TRIGGER reading_library_old_daily_update AFTER UPDATE ON reading_daily_entries BEGIN
 INSERT INTO reading_days VALUES(NEW.user_id,NEW.track_id,NEW.local_date,NEW.page,NEW.percent,NEW.created_at,NEW.updated_at)
 ON CONFLICT(user_id,track_id,local_date) DO UPDATE SET page=excluded.page,percent=excluded.percent,updated_at=excluded.updated_at;
END;
CREATE TRIGGER reading_library_source_categories_insert AFTER INSERT ON source_categories WHEN EXISTS(SELECT 1 FROM reading_shelves WHERE id=NEW.source_id) BEGIN
 INSERT OR IGNORE INTO reading_shelf_areas(shelf_id,area_id) VALUES(NEW.source_id,NEW.category_id);

END;
CREATE TRIGGER reading_library_source_categories_delete AFTER DELETE ON source_categories BEGIN
 DELETE FROM reading_shelf_areas WHERE shelf_id=OLD.source_id AND area_id=OLD.category_id;

END;
CREATE TRIGGER reading_library_source_members_insert AFTER INSERT ON source_members WHEN EXISTS(SELECT 1 FROM reading_shelves WHERE id=NEW.source_id) BEGIN
 INSERT OR IGNORE INTO reading_shelf_members(shelf_id,user_id) VALUES(NEW.source_id,NEW.user_id);
 INSERT OR IGNORE INTO reading_book_members SELECT id,NEW.user_id FROM reading_books WHERE legacy_source_id=NEW.source_id;
END;
CREATE TRIGGER reading_library_source_members_delete AFTER DELETE ON source_members BEGIN
 DELETE FROM reading_shelf_members WHERE shelf_id=OLD.source_id AND user_id=OLD.user_id;
 DELETE FROM reading_book_members WHERE user_id=OLD.user_id AND book_id IN(SELECT id FROM reading_books WHERE legacy_source_id=OLD.source_id);
END;
CREATE TRIGGER reading_library_activity_insert AFTER INSERT ON reading_sessions BEGIN
 INSERT INTO reading_activity_versions VALUES(NEW.user_id,NEW.book_id,1) ON CONFLICT(user_id,book_id) DO UPDATE SET version=version+1;
END;
CREATE TRIGGER reading_library_days_insert AFTER INSERT ON reading_days BEGIN
 INSERT INTO reading_activity_versions SELECT NEW.user_id,book_id,1 FROM reading_sessions WHERE id=NEW.track_id
 ON CONFLICT(user_id,book_id) DO UPDATE SET version=version+1;
END;
CREATE TRIGGER reading_library_activity_update AFTER UPDATE ON reading_sessions BEGIN
 INSERT INTO reading_activity_versions VALUES(NEW.user_id,NEW.book_id,1) ON CONFLICT(user_id,book_id) DO UPDATE SET version=version+1;
END;
CREATE TRIGGER reading_library_days_update AFTER UPDATE ON reading_days BEGIN
 INSERT INTO reading_activity_versions SELECT NEW.user_id,book_id,1 FROM reading_sessions WHERE id=NEW.track_id
 ON CONFLICT(user_id,book_id) DO UPDATE SET version=version+1;
END;
