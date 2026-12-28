-- Lote Fundador 2027 (worker/founder): pedidos de ativação por Pix, descadastro de e-mails de
-- novidades e o registro de envio por onda. Aditiva: nenhuma tabela existente muda.

-- Pedido feito pelo formulário de /fundador. user_id é a conta achada pelo e-mail no momento do
-- pedido (NULL se não achou); a ativação continua manual, depois de conferir o Pix no banco.
CREATE TABLE IF NOT EXISTS founder_pix_requests (
  id            TEXT PRIMARY KEY,
  account_email TEXT NOT NULL,
  payer_info    TEXT NOT NULL,
  user_id       TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_founder_pix_requests_email ON founder_pix_requests(account_email, created_at);
CREATE INDEX IF NOT EXISTS idx_founder_pix_requests_created ON founder_pix_requests(created_at);
CREATE INDEX IF NOT EXISTS idx_founder_pix_requests_user ON founder_pix_requests(user_id);

-- Quem pediu para não receber mais e-mails de novidades (LGPD). Sempre em minúsculas.
CREATE TABLE IF NOT EXISTS marketing_opt_outs (
  email        TEXT UNIQUE NOT NULL,
  opted_out_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Uma linha por conta e onda: 'reserved' antes de enviar, depois 'sent' ou 'failed'. A reserva
-- impede envio duplicado; 'failed' pode ser tentado de novo.
CREATE TABLE IF NOT EXISTS founder_email_sends (
  wave       INTEGER NOT NULL,
  user_id    TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('reserved', 'sent', 'failed')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (wave, user_id)
);
CREATE INDEX IF NOT EXISTS idx_founder_email_sends_user ON founder_email_sends(user_id);
