// src/components/EmailVerifyBar.tsx: thin bar at the top of the app while the email is unconfirmed. It appears on
// the very first access after sign-up (it is the requested "confirm" notice) and disappears by itself when
// `email_verified` becomes true. Reuses the resend (useVerifyRequest) and the Settings copy (settings.verify.*).
// Calm and blocks nothing: just a present reminder, in the app's tone.
import { useTranslation } from "react-i18next";
import { useAuth, useVerifyRequest } from "@/lib/auth";
import "./EmailVerifyBar.css";

export function EmailVerifyBar() {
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
    <div className="eut-verifybar" role="status">
      <span className="eut-verifybar-text">{t("settings.verify.pending")}</span>
      <button
        type="button"
        className="eut-verifybar-action"
        onClick={() => {
          if (!verify.isPending && !verify.isSuccess) verify.mutate();
        }}
        disabled={verify.isPending || verify.isSuccess}
      >
        {label}
      </button>
    </div>
  );
}
