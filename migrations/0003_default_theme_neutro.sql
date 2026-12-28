-- eutimea — tema padrão passa de 'base-dark' (placeholder do schema inicial) para 'neutro'
-- (o tema NEUTRO/Linho do sistema de design v2; ver docs/DESIGN_HOOKS.md).
--
-- O SQLite não permite ALTER de DEFAULT de coluna sem rebuild da tabela; como o default
-- antigo era só um placeholder e a criação de usuário agora grava o tema explicitamente
-- (worker/routes/auth.ts), aqui basta migrar as linhas existentes. O cliente também
-- normaliza temas desconhecidos → neutro (src/theme/applyTheme.ts: normalizeTheme).

UPDATE users SET theme = 'neutro', updated_at = datetime('now') WHERE theme = 'base-dark';
