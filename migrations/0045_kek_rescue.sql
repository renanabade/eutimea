-- 0045_kek_rescue.sql — a CONTENT_KEK deixa de ser o único caminho para o conteúdo.
--
-- O PROBLEMA QUE ISTO FECHA
-- A DEK de cada conta é embrulhada pela CONTENT_KEK, um Workers Secret. O backup NÃO cobre a perda
-- dela: o dump do D1 guarda ciphertext e DEKs embrulhadas, então sem a KEK um backup perfeito é
-- ilegível — está escrito no cabeçalho do scripts/backup-d1.mjs ("perder a senha do backup não
-- afeta a conta rodando; perder a CONTENT_KEK, sim"). Um segredo, guardado num lugar só, era ponto
-- único de falha para o conteúdo de todas as contas.
--
-- O DESENHO
-- Cada DEK passa a poder ser embrulhada por MAIS DE UMA chave:
--   • wrapped_key         — pela KEK operacional (AES-GCM, formato eutk1.<iv>.<ct>), a cada request
--   • wrapped_key_rescue  — pela PÚBLICA de resgate (RSA-OAEP, formato eutr1.<ct>), nunca lida em
--                           produção; existe só para o dia em que a operacional sumir
-- A privada correspondente nunca encosta na Cloudflare (scripts/gerar-chave-resgate.mjs).
--
-- POR QUE ASSIMÉTRICO: uma segunda chave simétrica teria que estar no env do Worker para embrulhar
-- DEK nova — mesmo lugar, mesmo acidente. Com um par, o Worker só precisa da metade pública.
--
-- POR QUE NÃO ENFRAQUECE NADA: o modelo de ameaça de docs/ENCRYPTION.md é "quem tem acesso ao banco
-- não pode ler conteúdo". A privada não está no banco nem no Worker. Quem dumpar o D1 não ganha nada.
--
-- kek_version: o mesmo mecanismo que docs/ENCRYPTION.md:155-157 já projetou para ROTAÇÃO e que
-- nunca foi construído — "manter as duas em paralelo, re-embrulhar, auditar, promover, e só então
-- remover V1". Resgate é um segundo embrulho permanente; rotação é um segundo embrulho temporário.
-- Mesma coluna, mesma lógica: construir uma vez serve às duas.
--
-- ADITIVO. Nenhuma linha se perde, nenhuma coluna muda de tipo. Linha existente continua válida:
-- kek_version = 1 é o que ela sempre foi, e wrapped_key_rescue NULL significa "ainda sem resgate"
-- (o backfill preenche depois; conta nova já nasce com os dois).

ALTER TABLE content_keys ADD COLUMN kek_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE content_keys ADD COLUMN wrapped_key_rescue TEXT;

-- Impressão digital da PÚBLICA que fechou este envelope. Sem ela, uma troca de chave de resgate
-- deixaria linhas embrulhadas por chaves diferentes sem nenhum jeito de saber qual privada abre
-- qual — e "tenta as duas" não é procedimento de resgate. Com ela, o script de recuperação recusa
-- de cara o par errado, em vez de falhar linha a linha com erro de cripto.
ALTER TABLE content_keys ADD COLUMN rescue_fp TEXT;

-- Quais contas ainda não têm resgate. O backfill varre por aqui e o painel de admin conta daqui;
-- parcial porque a resposta que interessa é sempre "as que faltam", e ela tende a zero.
CREATE INDEX idx_content_keys_sem_resgate
  ON content_keys(user_id) WHERE wrapped_key_rescue IS NULL;
