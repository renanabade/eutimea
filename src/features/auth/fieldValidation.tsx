// src/features/auth/fieldValidation.tsx: inline field validation (CHECKLIST S1/OB4). Before this, a short password
// or invalid email became a NATIVE browser bubble, in English, even with the UI in pt/es. Here it is all ours: it
// fires on submit, each field carries its own message under the input, and it disappears as soon as the person
// types in that field again. House tone: information, never scolding, so it reuses texts that already existed
// (auth.emailHint, auth.passwordMismatch) instead of duplicating new copy for the same warning. The real authority
// over the data remains the worker's zod (CONTRACTS): this is only the 1st filter. Replaces
// src/features/auth/emailHint.ts (the blur hint became one case of this module).

import { useState } from "react";
import { useTranslation } from "react-i18next";

export type FieldErrorKey = "required" | "email" | "password" | "mismatch";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MIN_PASSWORD_LENGTH = 8;

/**
 * true when the field has content but looks like an incomplete email (no @, no domain). Empty does not count here:
 * that case is "required", not "email" (nobody fixes things under two warnings).
 */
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

/** i18n key of the text: email/mismatch reuse warnings that already existed before this task. */
function fieldErrorI18nKey(key: FieldErrorKey): string {
  if (key === "email") return "auth.emailHint";
  if (key === "mismatch") return "auth.passwordMismatch";
  return `auth.val.${key}`;
}

function fieldErrorId(field: string): string {
  return `auth-${field}-error`;
}

/** map of a form's field errors: each input reads/clears its own by name. */
export function useFieldErrors<F extends string>() {
  const [errors, setErrors] = useState<Partial<Record<F, FieldErrorKey>>>({});

  return {
    get: (field: F): FieldErrorKey | null => errors[field] ?? null,
    /**
     * runs on submit (or on blur, with a single field): stores the result and says whether something failed. Merges
     * with what already existed: validating 1 field on blur does not clear another field's error.
     */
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
    /** disappears on typing again in that field: never by itself, only when the person tries again. */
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

/** calm message under the field; the `id` is what the input's aria-describedby points to. */
export function FieldError({ field, error }: { field: string; error: FieldErrorKey | null }) {
  const { t } = useTranslation();
  if (!error) return null;
  return (
    <p id={fieldErrorId(field)} className="eut-login-hint" role="alert">
      {t(fieldErrorI18nKey(error))}
    </p>
  );
}

/** the input's aria-describedby: only points to the error when it exists (otherwise stays undefined). */
export function describedBy(field: string, error: FieldErrorKey | null): string | undefined {
  return error ? fieldErrorId(field) : undefined;
}
