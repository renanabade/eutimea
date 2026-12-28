-- Leituras: o acompanhamento pertence à pessoa, não ao livro compartilhado. Não converte
-- completion_log nem item_flags existentes: ambos continuam como histórico legado.
CREATE TABLE reading_tracks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES source_items(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('want_to_read','reading','paused','finished','abandoned')),
  progress_page INTEGER CHECK(progress_page IS NULL OR progress_page >= 0),
  progress_percent REAL CHECK(progress_percent IS NULL OR (progress_percent >= 0 AND progress_percent <= 100)),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX reading_tracks_person_source ON reading_tracks(user_id, source_id, updated_at DESC);
CREATE INDEX reading_tracks_person_item ON reading_tracks(user_id, item_id, created_at DESC);

-- Uma presença por dia local, pessoa e acompanhamento. A linha é intencionalmente separada
-- do status final e aceita progresso ausente.
CREATE TABLE reading_daily_entries (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id TEXT NOT NULL REFERENCES reading_tracks(id) ON DELETE CASCADE,
  local_date TEXT NOT NULL,
  page INTEGER CHECK(page IS NULL OR page >= 0),
  percent REAL CHECK(percent IS NULL OR (percent >= 0 AND percent <= 100)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(user_id, track_id, local_date)
);
CREATE INDEX reading_daily_entries_track ON reading_daily_entries(track_id, local_date DESC);
