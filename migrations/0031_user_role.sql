-- Papel operacional da conta. O padrão é usuário comum; apenas contas explicitamente
-- promovidas podem acessar ferramentas internas, sempre com autorização no Worker.
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'mod'));

