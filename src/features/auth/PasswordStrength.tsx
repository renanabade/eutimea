// src/features/auth/PasswordStrength.tsx: calm password strength meter. Sign-up and /reset-password ONLY (login
// never judges an existing password). Local heuristic of length + variety; the real authority is passwordSchema in
// the worker. Information, never a scoreboard: 3 levels, no red, no "weak password!".

import { useTranslation } from "react-i18next";

/** 0 = empty (nothing to say) · 1 "could be stronger" · 2 "good" · 3 "strong". */
export function strengthLevel(pw: string): 0 | 1 | 2 | 3 {
  if (!pw) return 0;
  const variety = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9]/].filter((r) => r.test(pw)).length;
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (pw.length >= 12) score += 1;
  if (pw.length >= 16) score += 1;
  score += Math.max(0, variety - 1); // the 1st class is given; each extra class adds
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
