// src/components/VerifyGateNote.tsx: the note that takes the button's place when a feature only opens with a
// confirmed email.
//
// Why a NOTE and not a gray button: a disabled button without explanation leaves the person not knowing whether it
// is broken, paid, or whether they did something wrong. Hiding is even worse: it creates a mystery ("doesn't this
// app import calendars?"). Here the sentence takes exactly the place where the action would be, and the resend is
// right beside it.
//
// The tone is information, never punishment: no "you must", no "blocked", no deadline, no countdown. Painted as a
// hint (not as an error) on purpose: red here would be blame coming in through color after leaving through text.
//
// It disappears by itself: it reads the same `useAuth()` as the top bar, so confirming in another tab clears both
// together, without a reload.

import { useTranslation } from "react-i18next";
import { useAuth, useVerifyRequest } from "@/lib/auth";
import "./VerifyGateNote.css";

export function VerifyGateNote() {
  const { t } = useTranslation();
  const { data: user } = useAuth();
  const verify = useVerifyRequest();

  if (!user || user.email_verified) return null;

  const label = verify.isPending
    ? t("settings.verify.sending")
    : verify.isSuccess
      ? t("settings.verify.sent")
      : verify.isError
        ? t("settings.verify.error")
        : t("settings.verify.resend");

  return (
    <p className="eut-verifygate" role="note">
      <span>{t("verify.gate")}</span>
      <button
        type="button"
        className="eut-verifygate-action"
        onClick={() => {
          if (!verify.isPending && !verify.isSuccess) verify.mutate();
        }}
        disabled={verify.isPending || verify.isSuccess}
      >
        {label}
      </button>
    </p>
  );
}

/**
 * true when this account has not yet confirmed the email, so the screen can hide the ACTION and put the note in its
 * place. It is a courtesy to the user, not security: anyone wanting to abuse calls the route directly, and what
 * really blocks is the worker's 403.
 */
export function useEmailPendente(): boolean {
  const { data: user } = useAuth();
  return !!user && !user.email_verified;
}
