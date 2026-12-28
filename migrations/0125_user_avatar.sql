-- Avatar escolhido pela pessoa (id do catálogo em shared/avatars.ts; null = inicial do nome).
ALTER TABLE users ADD COLUMN avatar TEXT;
