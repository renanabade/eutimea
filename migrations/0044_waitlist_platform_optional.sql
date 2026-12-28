-- 0044_waitlist_platform_optional.sql — "qual celular você usa?" sai da PORTA.
--
-- POR QUÊ: essa informação é útil pra decidir qual loja vem primeiro, mas não é necessária pra
-- avisar ninguém — e na porta ela cobra uma decisão a mais de quem só queria deixar o contato.
-- Agora ela é perguntada DEPOIS do envio, na tela de confirmação, quando a pessoa já converteu e
-- responder custa um toque. Quem não responder fica com NULL, que é a verdade ("não informou") —
-- nunca um valor inventado.
--
-- SQLite não sabe tirar NOT NULL de uma coluna: a receita oficial é reconstruir a tabela e copiar.
-- Aditivo do ponto de vista do dado — nenhuma linha se perde (docs — regra de deploy).
CREATE TABLE app_waitlist_novo (
  id         TEXT PRIMARY KEY,
  email      TEXT NOT NULL UNIQUE,
  contact_channel TEXT NOT NULL DEFAULT 'email'
                  CHECK (contact_channel IN ('email', 'whatsapp', 'instagram', 'telegram')),
  contact    TEXT,
  -- NULL = a pessoa não disse (entrou na lista e não respondeu a pergunta da confirmação)
  platform   TEXT CHECK (platform IS NULL OR platform IN ('android', 'ios', 'both')),
  locale     TEXT,
  created_at INTEGER NOT NULL
);

INSERT INTO app_waitlist_novo (id, email, contact_channel, contact, platform, locale, created_at)
SELECT id, email, contact_channel, contact, platform, locale, created_at FROM app_waitlist;

DROP TABLE app_waitlist;
ALTER TABLE app_waitlist_novo RENAME TO app_waitlist;

-- o índice morre junto com a tabela velha; volta com o mesmo nome e a mesma função
CREATE INDEX IF NOT EXISTS idx_app_waitlist_created ON app_waitlist (created_at DESC);
