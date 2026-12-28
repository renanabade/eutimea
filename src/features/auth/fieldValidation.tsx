// src/features/auth/fieldValidation.tsx — validação inline de campo (CHECKLIST S1/OB4).
// Antes disso, senha curta/e-mail inválido viravam balão NATIVO do navegador — em inglês,
// mesmo com a UI em pt/es. Aqui é tudo nosso: dispara no submit, cada campo carrega a
// própria mensagem sob o input, e ela some assim que a pessoa volta a digitar naquele campo.
// Tom da casa: informação, nunca bronca — por isso reaproveita textos que já existiam
// (auth.emailHint, auth.passwordMismatch) em vez de duplicar copy nova pro mesmo aviso.
// Autoridade real do dado continua no zod do worker (CONTRACTS) — isso aqui é só o 1º filtro.
// Substitui src/features/auth/emailHint.ts (a dica de blur virou um caso deste módulo).

import { useState } from "react";
import { useTranslation } from "react-i18next";

export type FieldErrorKey = "required" | "email" | "password" | "mismatch";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MIN_PASSWORD_LENGTH = 8;

/** true quando o campo tem conteúdo mas tem cara de e-mail incompleto (sem @, sem domínio).
 *  Vazio não conta aqui — esse caso é "required", não "email" (ninguém corrige sob dois avisos). */
export function isEmailIncomplete(value: string): boolean {
  const v = value.trim();
  return v !== "" && !EMAIL_RE.test(v);
}

export function validateRequired(value: string): FieldErrorKey | null {
  return value.trim() === "" ? "required" : null;
}

export function validateEmailField(value: string): FieldErrorKey | null {
  if (value.trim() === "") return "required";
  return isEmailIncomplete(value) ? "email" : null;
}

export function validatePasswordField(value: string): FieldErrorKey | null {
  if (value === "") return "required";
  return value.length < MIN_PASSWORD_LENGTH ? "password" : null;
}

export function validateConfirmField(value: string, password: string): FieldErrorKey | null {
  if (value === "") return "required";
  return value !== password ? "mismatch" : null;
}

/** chave i18n do texto — email/mismatch reaproveitam avisos que já existiam antes desta tarefa. */
function fieldErrorI18nKey(key: FieldErrorKey): string {
  if (key === "email") return "auth.emailHint";
  if (key === "mismatch") return "auth.passwordMismatch";
  return `auth.val.${key}`;
}

function fieldErrorId(field: string): string {
  return `auth-${field}-error`;
}

/** mapa de erros de campo de um form — cada input lê/limpa o seu pelo nome. */
export function useFieldErrors<F extends string>() {
  const [errors, setErrors] = useState<Partial<Record<F, FieldErrorKey>>>({});

  return {
    get: (field: F): FieldErrorKey | null => errors[field] ?? null,
    /** roda no submit (ou no blur, com 1 campo só): grava o resultado e diz se algo falhou.
     *  Merge com o que já existia — validar 1 campo no blur não apaga o erro de outro campo. */
    validate: (next: Partial<Record<F, FieldErrorKey | null>>): boolean => {
      setErrors((prev) => {
        const merged: Partial<Record<F, FieldErrorKey>> = { ...prev };
        for (const field of Object.keys(next) as F[]) {
          const value = next[field];
          if (value) merged[field] = value;
          else delete merged[field];
        }
        return merged;
      });
      return Object.values(next).some((v) => !!v);
    },
    /** some ao digitar de novo naquele campo — nunca sozinho, só quando a pessoa tenta de novo. */
    clear: (field: F) =>
      setErrors((prev) => {
        if (!(field in prev)) return prev;
        const next = { ...prev };
        delete next[field];
        return next;
      }),
    clearAll: () => setErrors({}),
  };
}

/** mensagem calma sob o campo; o `id` é o que o aria-describedby do input aponta. */
export function FieldError({ field, error }: { field: string; error: FieldErrorKey | null }) {
  const { t } = useTranslation();
  if (!error) return null;
  return (
    <p id={fieldErrorId(field)} className="eut-login-hint" role="alert">
      {t(fieldErrorI18nKey(error))}
    </p>
  );
}

/** aria-describedby do input: só aponta pro erro quando ele existe (senão fica undefined). */
export function describedBy(field: string, error: FieldErrorKey | null): string | undefined {
  return error ? fieldErrorId(field) : undefined;
}
