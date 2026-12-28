-- Cutucão de amigo por web push (ARCHITECTURE.md §13). O aviso vai para os aparelhos que a pessoa
-- já inscreveu no web push, sem conteúdo; cada conta pode desligar só este aviso nos Ajustes.
ALTER TABLE users ADD COLUMN nudge_push_off INTEGER NOT NULL DEFAULT 0;
