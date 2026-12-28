-- Conversas privadas. Aditiva: não reescreve dados existentes.
CREATE TABLE assistant_conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  title_enc TEXT,
  enc INTEGER NOT NULL DEFAULT 0,
  titled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(id, user_id)
);
CREATE INDEX assistant_conversations_owner ON assistant_conversations(user_id, updated_at DESC, id DESC);
CREATE TABLE assistant_messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('user','assistant')),
  position INTEGER NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  content_enc TEXT,
  result_json TEXT NOT NULL DEFAULT '{}',
  result_json_enc TEXT,
  enc INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL CHECK(state IN ('pending','completed','interrupted','failed')),
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(conversation_id,user_id) REFERENCES assistant_conversations(id,user_id) ON DELETE CASCADE,
  UNIQUE(user_id,request_id,role),
  UNIQUE(conversation_id,position)
);
CREATE INDEX assistant_messages_owner ON assistant_messages(user_id, conversation_id, position);
CREATE UNIQUE INDEX assistant_messages_pending ON assistant_messages(user_id,conversation_id) WHERE state='pending';
