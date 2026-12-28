ALTER TABLE sources ADD COLUMN archived_at TEXT;
CREATE TABLE study_operations (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  PRIMARY KEY(user_id,operation_id)
);
CREATE TABLE assistant_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','waiting','paused','completed','cancelled','failed')),
  revision INTEGER NOT NULL DEFAULT 0,
  generation INTEGER NOT NULL DEFAULT 0,
  checkpoint TEXT NOT NULL DEFAULT '{}',
  checkpoint_enc TEXT,
  enc INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id,request_id)
);
CREATE INDEX assistant_runs_conversation ON assistant_runs(user_id,conversation_id,created_at);
CREATE TABLE assistant_source_receipts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  effect_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  PRIMARY KEY(user_id,effect_id)
);
CREATE TABLE assistant_project_contexts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  area_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 0,
  content TEXT NOT NULL DEFAULT '{}',
  content_enc TEXT,
  enc INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id,area_id)
);
CREATE TABLE assistant_attachments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
  area_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
  object_key TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'uploaded',
  content TEXT NOT NULL DEFAULT '{}',
  content_enc TEXT,
  enc INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
-- Account-wide reservations; never refund an uncertain provider call.
CREATE TABLE assistant_budget (
  period TEXT NOT NULL,
  resource TEXT NOT NULL,
  reserved INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(period,resource)
);
CREATE TABLE assistant_budget_reservations (
  id TEXT PRIMARY KEY,
  period TEXT NOT NULL,
  resource TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount > 0),
  created_at TEXT NOT NULL
);
