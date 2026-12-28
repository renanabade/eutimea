// src/features/auth/PasswordStrength.tsx — medidor calmo de força de senha.
// SÓ registro e /reset-password (o login nunca julga a senha que já existe). Heurística
// local de comprimento + variedade; a autoridade real é o passwordSchema no worker.
// Informação, nunca placar: 3 níveis, sem vermelho, sem "senha fraca!".

import { useTranslation } from "react-i18next";

/** 0 = vazio (nada a dizer) · 1 "dá pra fortalecer" · 2 "boa" · 3 "forte". */
export function strengthLevel(pw: string): 0 | 1 | 2 | 3 {
  if (!pw) return 0;
  const variety = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9]/].filter((r) => r.test(pw)).length;
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (pw.length >= 12) score += 1;
  if (pw.length >= 16) score += 1;
  score += Math.max(0, variety - 1); // a 1ª classe é dada; cada classe extra soma
  if (score <= 1) return 1;
  if (score <= 3) return 2;
  return 3;
}

export function PasswordStrength({ password }: { password: string }) {
  const { t } = useTranslation();
  const level = strengthLevel(password);
  if (level === 0) return null;

  return (
    <div className="eut-pwmeter" role="status" aria-label={t("auth.strength.label")}>
      <span className="eut-pwmeter-bars" aria-hidden="true">
        {[1, 2, 3].map((n) => (
          <i key={n} className={`eut-pwmeter-seg${n <= level ? " is-on" : ""}`} />
        ))}
      </span>
      <span className="eut-pwmeter-text">{t(`auth.strength.${level}`)}</span>
    </div>
  );
}
