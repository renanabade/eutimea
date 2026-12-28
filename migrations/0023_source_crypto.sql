-- 0023 · source_crypto — Classe C em source_items, sources.title, categories.name e
-- scenarios.name (docs/ENCRYPTION.md v2, fatia 4). Mesmo padrão de 0021/0022: colunas `*_enc`
-- paralelas + flag `enc` por linha; a leitura decide pelo flag, a escrita cifra sempre que há
-- DEK (CONTENT_KEK configurado).
--
-- ADITIVA (deploy-safety): colunas novas com DEFAULT, nenhuma linha existente muda de sentido.
--
-- Sem `enc_mode` (como em 0022): nenhuma destas quatro tabelas jamais teve caminho e2e — todo
-- `enc=1` aqui significa "o Worker cifrou" (regime 'server'), sem exceção.
--
-- FICA DE FORA desta migration, DE PROPÓSITO: `sources.config_json` inteiro, e a chave
-- `payload_json.section` de source_items (Tarefas). Ver comentário longo em
-- worker/lib/sourceCrypto.ts e o relatório desta rodada — resumo: `sections`/`section_links`
-- (Tarefas) misturam o NOME que a pessoa digitou com o IDENTIFICADOR usado pra filtrar/vincular
-- (a mesma string é as duas coisas), diferente de `shelves`/`disciplines` (que já separam
-- id/key de label). Cifrar exigiria primeiro mudar esse modelo de dado pra {id, label} — mudança
-- de ESTRUTURA que pede o crivo do dono antes de codar (CONTRIBUTING.md), não decisão unilateral desta
-- rodada. `source_items.payload_json` continua com `dayOffset` (clone de rotina/Scott),
-- `preco`/`qtde` (compras) e os demais campos estruturais em claro — só o texto (`note`, `focus`,
-- `author`, `module`, `body`) sai pra `payload_enc` (worker/lib/sourceCrypto.ts, splitItemPayload).
ALTER TABLE sources      ADD COLUMN title_enc   TEXT;
ALTER TABLE sources      ADD COLUMN enc         INTEGER NOT NULL DEFAULT 0;
ALTER TABLE source_items ADD COLUMN title_enc   TEXT;
ALTER TABLE source_items ADD COLUMN payload_enc TEXT;
ALTER TABLE source_items ADD COLUMN enc         INTEGER NOT NULL DEFAULT 0;
ALTER TABLE categories   ADD COLUMN name_enc    TEXT;
ALTER TABLE categories   ADD COLUMN enc         INTEGER NOT NULL DEFAULT 0;
ALTER TABLE scenarios    ADD COLUMN name_enc    TEXT;
ALTER TABLE scenarios    ADD COLUMN enc         INTEGER NOT NULL DEFAULT 0;
