-- Semana com amigos (ARCHITECTURE.md §13). O XP da semana corrente (segunda a domingo, no fuso da
-- conta) entra no retrato que os amigos leem, gravado a cada leitura da própria sequência.
-- week_xp_start diz de qual semana é o número: retrato de semana passada vale zero.
ALTER TABLE account_streak_state ADD COLUMN week_xp INTEGER NOT NULL DEFAULT 0;
ALTER TABLE account_streak_state ADD COLUMN week_xp_start TEXT;
