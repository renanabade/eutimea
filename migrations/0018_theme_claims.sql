-- 0018 · theme_claims — RESGATE DE TEMAS: quem usou um tema fica com ele PRA SEMPRE (N23).
--
-- O alicerce do "resgate": HOJE todo tema é livre; amanhã alguns viram pagos. Este registro garante
-- o direito adquirido — cada vez que a conta ADOTA um tema, o worker grava um claim. Quando o paywall
-- chegar, quem já tem o claim (origin='pre_paywall') segue com o tema destravado; a cobrança só passa
-- a valer pra quem NUNCA usou. NENHUM bloqueio nasce aqui — isto é só o registro, o alicerce.
--
-- origin: POR QUE o tema está livre. Hoje só existe 'pre_paywall' (tudo é pré-cobrança). Amanhã
-- entram 'purchase', 'gift' etc. — SEM migração (é um rótulo TEXT, não um enum de schema).
--
-- UNIQUE(user_id, theme): um claim por (conta, tema) — o INSERT OR IGNORE do worker é idempotente
-- (trocar de tema ida-e-volta não duplica). Escopo por user_id em TODA leitura (CONTRACTS §9); o
-- índice serve o "quais temas esta conta destravou". Limpeza: ON DELETE CASCADE + o DELETE explícito
-- no /auth/me (a casa NÃO confia no cascade do D1 — ver worker/routes/auth.ts), some junto com a conta.
--
-- ADITIVA (deploy-safety): tabela nova, zero linha existente tocada. A semeadura retroativa do tema
-- atual acontece no 1º GET /me pós-deploy — quem já usa (p.ex.) ametista HOJE ganha o claim garantido.

PRAGMA foreign_keys = ON;

CREATE TABLE theme_claims (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  theme      TEXT NOT NULL,                        -- id do tema destravado (espelha users.theme)
  origin     TEXT NOT NULL DEFAULT 'pre_paywall',  -- por que está livre (hoje só pré-paywall)
  claimed_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, theme)
);

CREATE INDEX idx_theme_claims_user ON theme_claims(user_id);
