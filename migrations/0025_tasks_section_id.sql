-- 0025 · tasks_section_id — fecha a ÚLTIMA exceção documentada em 0023: o nome da seção de
-- Tarefas (config.sections/section_links, payload_json.section) era ao mesmo tempo o TEXTO e o
-- IDENTIFICADOR usado pra vincular item↔seção e seção↔Área. Agora sections vira [{id,label}] —
-- mesmo modelo que shelves/disciplines (Livros/Estudos) já usam: o `id` é estrutural (fica em
-- claro, é a chave de junção), o `label` é o que a pessoa digitou — Classe C, cifrado à parte.
--
-- ADITIVA (deploy-safety): colunas novas com DEFAULT, nenhuma linha existente muda de sentido.
-- `sections_conv = 0` (default) preserva 100% do comportamento de hoje pras fontes ainda não
-- convertidas — o leitor/escritor trata os DOIS formatos, como o resto da rodada trata `enc`
-- (worker/lib/sourceCrypto.ts). A conversão física (nome→id, na MESMA transação que os itens da
-- fonte) acontece sob demanda (1º PATCH que toca `config.sections`) ou pelo backfill
-- (worker/lib/backfill.ts) — nunca em massa nesta migration.
--
-- `sections_enc` é um flag PRÓPRIO, independente do `enc` de 0023 (que já cobre o título): reusar
-- `enc` faria o backfill de TÍTULO (que varre `WHERE enc = 0`) pular pra sempre uma fonte cujo
-- título ainda está em claro só porque as seções dela foram convertidas depois — dois relógios
-- diferentes, duas colunas diferentes.
ALTER TABLE sources ADD COLUMN sections_conv       INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sources ADD COLUMN sections_enc        INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sources ADD COLUMN sections_label_json TEXT; -- mapa {id: label} em claro (sections_enc=0)
ALTER TABLE sources ADD COLUMN sections_label_enc  TEXT; -- mapa {id: label} cifrado (sections_enc=1)
