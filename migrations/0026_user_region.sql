-- 0026 · preferências regionais — idioma, região e convenções temporais são camadas diferentes.
-- NULL/auto preserva o comportamento atual para contas existentes.

ALTER TABLE users ADD COLUMN region TEXT;
ALTER TABLE users ADD COLUMN time_zone TEXT;
ALTER TABLE users ADD COLUMN week_start INTEGER;
ALTER TABLE users ADD COLUMN hour_cycle TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE users ADD COLUMN date_format TEXT NOT NULL DEFAULT 'auto';
