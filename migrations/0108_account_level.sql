-- Nível da conta (ARCHITECTURE.md §13, shared/xp.ts). O XP se recalcula dos créditos a cada leitura;
-- aqui fica só o maior nível já alcançado, porque o nível nunca cai, e o dia em que ele subiu, para
-- o Hoje avisar. NULL = conta ainda não apurada: a primeira leitura grava o nível sem anunciar subida.
ALTER TABLE account_streak_state ADD COLUMN level INTEGER;
ALTER TABLE account_streak_state ADD COLUMN level_up_on TEXT;
