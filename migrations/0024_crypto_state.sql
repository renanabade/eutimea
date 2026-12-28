-- 0024 · crypto_state — ESTADO PERSISTENTE da cifra obrigatória (docs/ENCRYPTION.md, item A da
-- revisão de segurança pré-produção).
--
-- Por que no D1 e não só "CONTENT_KEK existe ou não": o `CONTENT_KEK` é um Workers Secret — pode
-- sumir sem deixar rastro nenhum (deploy errado, `wrangler secret` apagado por engano, rotação
-- incompleta) além de "a próxima leitura decifra errado". Guardar a INTENÇÃO ("a cifra é
-- obrigatória aqui") separada da PRESENÇA da chave é o que permite distinguir os dois furos:
--   • 'off' + KEK ausente  → comportamento de hoje: legado, tudo em claro (nunca foi ligada).
--   • 'off' + KEK presente → preparação: escreve cifrado, mas ainda não EXIGE (o que já existia).
--   • 'active' + KEK presente → cifra OBRIGATÓRIA.
--   • 'active' + KEK ausente/inválida → ERRO (worker/lib/contentCrypto.ts,
--     ContentCryptoUnavailableError) — nunca silenciosamente volta a gravar ou mostrar claro.
--
-- Singleton de 1 linha (id fixo em 1, travado por CHECK): não existe tabela de config genérica no
-- projeto, e um estado GLOBAL (não por usuário — a cifra é obrigatória pra conta NENHUMA ou pra
-- TODAS) é exatamente o que esta chave representa.
--
-- ADITIVA (deploy-safety): tabela nova, DEFAULT 'off' — aplicar esta migration em produção não
-- muda nenhum comportamento (equivalente ao estado de hoje, sem CONTENT_KEK).
--
-- A transição 'off' → 'active' é de MÃO ÚNICA no código: worker/lib/contentCrypto.ts só exporta
-- `activateCryptoState`, que SÓ escreve 'active' (guarda `WHERE state = 'off'`); não existe
-- função nem rota irmã "desativar". Reverter para 'off' exige um UPDATE manual direto no D1 —
-- ação deliberada de quem tem acesso de operador, nunca um efeito colateral de deploy ou de uma
-- requisição:
--   UPDATE app_crypto_state SET state = 'off', activated_at = NULL WHERE id = 1;
CREATE TABLE app_crypto_state (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  state        TEXT NOT NULL DEFAULT 'off' CHECK (state IN ('off', 'active')),
  activated_at TEXT
);
INSERT INTO app_crypto_state (id, state) VALUES (1, 'off');
