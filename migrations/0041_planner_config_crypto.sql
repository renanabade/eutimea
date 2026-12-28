-- 0041 · textos da configuração do Estudos saem do config_json.
--
-- A grade continua em config.classes: dia, hora, vínculo com matéria e IDs são estrutura.
-- Rótulos de matérias, sala/professor e nomes personalizados são Classe C e ficam num mapa
-- separado, claro só enquanto a cifra estiver desligada ou cifrado com a DEK do dono.
--
-- planner_conv e planner_enc são relógios próprios. A migração é aditiva e o leitor mantém
-- compatibilidade com planner_conv=0 até o backfill preguiçoso converter cada fonte.
ALTER TABLE sources ADD COLUMN planner_conv INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sources ADD COLUMN planner_enc INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sources ADD COLUMN planner_text_json TEXT;
ALTER TABLE sources ADD COLUMN planner_text_enc TEXT;

-- Controle otimista das mutações estreitas de config. Cada operação do Estudos faz UPDATE
-- condicionado à versão e repete sobre o estado novo se outra aba venceu a corrida.
ALTER TABLE sources ADD COLUMN config_version INTEGER NOT NULL DEFAULT 0;
