-- 0043_app_waitlist.sql — lista de espera do app de celular (/app).
--
-- Aditiva e isolada: tabela nova, nenhuma coluna existente muda (docs — regra de deploy: subir
-- não pode derrubar sessão nem perder dado).
--
-- POR QUE NÃO TEM user_id (a única tabela do banco sem ele): quem entra na lista NÃO tem conta —
-- é justamente a pessoa que chegou pela landing e ainda não se cadastrou. A regra do CONTRACTS §9
-- (todo query filtra user_id) existe porque o D1 não tem row-level security e uma consulta solta
-- vazaria dado de OUTRA pessoa; aqui não há "outra pessoa" a proteger por sessão. O acesso de
-- leitura fica trancado no papel `mod` (worker/routes/mod.ts) e a escrita é só INSERT.
--
-- O e-mail fica em claro, no mesmo regime de `auth_identities.provider_uid` (a cifra de conteúdo,
-- docs/ENCRYPTION.md, é Classe C — texto que a pessoa escreve dentro do app — e depende de uma
-- DEK POR CONTA, que aqui não existe). É contato, não conteúdo, e serve a um propósito único:
-- avisar quando o app sair. A promessa da página é essa e só essa.
CREATE TABLE IF NOT EXISTS app_waitlist (
  id         TEXT PRIMARY KEY,
  -- normalizado (trim + minúsculas) no worker; UNIQUE pra pedir duas vezes não virar duas linhas
  email      TEXT NOT NULL UNIQUE,
  -- ONDE é melhor falar com a pessoa: 'email' (só o de cima), 'whatsapp', 'instagram', 'telegram'.
  -- E-mail sozinho é canal fraco (some no spam, ninguém abre) — o canal fica explícito pra saber
  -- por onde chamar, em vez de adivinhar pelo formato do que ela escreveu.
  contact_channel TEXT NOT NULL DEFAULT 'email'
                  CHECK (contact_channel IN ('email', 'whatsapp', 'instagram', 'telegram')),
  -- o número/perfil do canal escolhido — OPCIONAL, texto livre, vazio quando o canal é 'email'
  contact    TEXT,
  platform   TEXT NOT NULL CHECK (platform IN ('android', 'ios', 'both')),
  -- idioma em que ela leu a página: o aviso tem que sair na língua certa
  locale     TEXT,
  created_at INTEGER NOT NULL
);

-- a leitura é sempre "os últimos que entraram" (painel do mod)
CREATE INDEX IF NOT EXISTS idx_app_waitlist_created ON app_waitlist (created_at DESC);
