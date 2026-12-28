-- 0049 · DIREITO ADQUIRIDO DOS TEMAS QUE VIRARAM PAGOS (2026-09-03).
--
-- Jade (chave `firelink`) e Ametista (chave `cosmos`) nasceram livres e passam a ser Premium.
-- Quem já os usava NÃO pode perder o acesso: essa foi a promessa desde que `theme_claims` nasceu
-- (0018, N23 — "quem usou um tema fica com ele PRA SEMPRE"), e é ela que esta migration cumpre.
--
-- Por que uma migration, e não confiar no auto-cura do worker: o `claimAndListThemes` semeava o
-- claim do tema atual em TODO hidrata-usuário, então em teoria quem usa Jade hoje ganharia o claim
-- no próximo login. Duas coisas quebram essa teoria:
--
--   1. o login pode não acontecer antes do deploy do paywall — e aí a pessoa abre o app e o
--      próprio tema dela está bloqueado, o que é justamente o que prometemos que não aconteceria;
--   2. a partir de agora aquele auto-cura PARA de semear tema Premium, de propósito: senão
--      escolher Safira durante um mês de assinatura viraria direito eterno. Ou seja, a janela em
--      que o auto-cura resolveria isso fecha no mesmo deploy.
--
-- Então o direito é congelado AQUI, de uma vez, de forma auditável: dá para contar as linhas antes
-- e depois. ORDEM DE PUBLICAÇÃO (CONTRIBUTING.md): backup datado → db:apply:remote → deploy. A migration
-- primeiro é o que garante que ninguém fique trancado no intervalo.
--
-- ADITIVA e IDEMPOTENTE: `INSERT OR IGNORE` respeita a UNIQUE(user_id, theme) de 0018, então
-- rodar duas vezes não duplica nada, e nenhuma linha existente é lida para escrita — só `users` é
-- lida. Zero risco de perda de dado.
--
-- origin='pre_paywall' é o rótulo que 0018 já previa: diz POR QUE o tema está livre. É o que
-- distingue, para sempre, o direito adquirido (permanente) do acesso por plano ativo (temporário).
--
-- ATENÇÃO ao harness de teste: ele sobe D1 VAZIO, então esta migration passa verde por construção
-- sem provar nada. Quem prova é tests/themeClaims.test.ts, que semeia contas antes de exercitar a
-- rota — migration verde em banco vazio não é evidência.

PRAGMA foreign_keys = ON;

INSERT OR IGNORE INTO theme_claims (id, user_id, theme, origin)
SELECT
  lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||
  substr(lower(hex(randomblob(2))), 2) || '-a' ||
  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))),
  u.id,
  u.theme,
  'pre_paywall'
FROM users u
WHERE u.theme IN ('firelink', 'cosmos');
