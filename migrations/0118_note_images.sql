-- Imagens privadas do Caderno (CONTRACTS.md §20). O corpo da página guarda só `[[image:ID]]`;
-- a imagem mora aqui, em pedaços de até ~48 KB de base64, cada um cifrado com a chave da conta
-- dona da página (contexto note_image_chunks/<image_id>/chunk:<n>). Sem R2. Apagar a página apaga
-- as imagens dela.
CREATE TABLE note_images (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL REFERENCES note_pages(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL,
  mime TEXT NOT NULL CHECK(mime IN ('image/webp','image/jpeg','image/png')),
  bytes INTEGER NOT NULL CHECK(bytes > 0),
  chunks INTEGER NOT NULL CHECK(chunks > 0),
  enc INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_note_images_user ON note_images(user_id);
CREATE INDEX idx_note_images_page ON note_images(page_id);
CREATE TABLE note_image_chunks (
  image_id TEXT NOT NULL REFERENCES note_images(id) ON DELETE CASCADE,
  n INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (image_id, n)
);
