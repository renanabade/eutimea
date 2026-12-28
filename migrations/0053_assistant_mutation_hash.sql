-- Verifica reutilização de chaves financeiras sem guardar o conteúdo da entrada.
-- Registros antigos continuam válidos para suas ferramentas atuais.
ALTER TABLE assistant_mutations ADD COLUMN input_hash TEXT;
