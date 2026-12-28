-- Acesso interno do proprietário do produto: promoção exata por identidade password.
-- A consulta é idempotente e não cria acesso para contas futuras com outro e-mail.
UPDATE users
SET role = 'mod'
WHERE id IN (
  SELECT user_id
  FROM auth_identities
  WHERE provider = 'password'
    AND provider_uid = 'dono@interno.test'
);

