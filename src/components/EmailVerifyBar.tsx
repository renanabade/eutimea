// src/components/EmailVerifyBar.tsx — faixa fina no topo do app enquanto o e-mail não foi
// confirmado. Aparece já no 1º acesso pós-cadastro (é o aviso "confirme" pedido) e SOME sozinha
// quando `email_verified` vira true. Reusa o reenvio (useVerifyRequest) e a copy de Ajustes
// (settings.verify.*). Calma e não bloqueia nada — só um lembrete presente, no tom do app.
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
