-- 0022 · agenda_crypto — Classe C na Agenda (docs/ENCRYPTION.md v2): título de evento e título
-- de exceção ("só este dia") cifrados pelo Worker, regime 'server'. É a tabela que mais importa
-- nesta rodada: título de compromisso diz muito sobre a pessoa.
--
-- ADITIVA (deploy-safety): colunas novas com DEFAULT, nenhuma linha existente muda de sentido.
--
-- Por que NÃO tem `enc_mode` aqui, ao contrário de note_pages/0021: a Agenda nunca teve caminho
-- E2E — não existe (nem existiu) um cliente que cifre evento com a própria chave, então não há
-- DUAS origens de ciphertext pra desambiguar por linha. Toda vez que `enc=1` aparecer nesta
-- tabela, foi o Worker quem cifrou (regime 'server'), sem exceção. Se um dia a Agenda ganhar um
-- modo e2e, `enc_mode` entra então — aditivo, como sempre.
--
-- agenda_events.payload_json fica INTOCADO nesta migration: nenhuma rota do worker grava nele
-- hoje (INSERT/UPDATE de worker/routes/agenda.ts nunca incluem essa coluna — ela só existe pelo
-- DEFAULT '{}' da 0001 e não carrega texto do usuário). Nada a cifrar ali.
--
-- agenda_exceptions é diferente: o título de "só este dia" MORA dentro do payload_json (chave
-- "title", ao lado de start_time/end_time/all_day/tone). Não cifra o payload_json inteiro — o
-- Worker precisa ler start_time/end_time/all_day/tone em claro pra expandir a série (CONTRACTS
-- §7, worker/routes/agenda.ts GET /). O título sai pra uma coluna própria (title_enc); o resto
-- do payload continua em claro.
ALTER TABLE agenda_events     ADD COLUMN title_enc TEXT;
ALTER TABLE agenda_events     ADD COLUMN enc INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agenda_exceptions ADD COLUMN title_enc TEXT;
ALTER TABLE agenda_exceptions ADD COLUMN enc INTEGER NOT NULL DEFAULT 0;
