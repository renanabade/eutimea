// src/components/VerifyGateNote.tsx — a nota que ocupa o lugar do botão quando a função só abre
// com e-mail confirmado.
//
// Por que uma NOTA e não um botão cinza: botão desabilitado sem explicação deixa
// a pessoa fica sem saber se está quebrado, se é pago, ou se ela fez algo
// errado. E esconder é pior ainda: cria o mistério ("esse app não importa calendário?"). Aqui a
// frase ocupa exatamente o lugar onde a ação estaria, e o reenvio fica do lado, à mão.
//
// O tom é informação, nunca punição: sem "você precisa", sem "bloqueado", sem prazo, sem contagem.
// Pintada como dica (não como erro) de propósito — vermelho aqui seria a culpa entrando pela cor
// depois de ter saído pelo texto.
//
// Some sozinha: lê o mesmo `useAuth()` da faixa do topo, então confirmar em outra aba apaga as
// duas juntas, sem F5.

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

/** true quando esta conta ainda não confirmou o e-mail — pra tela esconder a AÇÃO e pôr a nota
 *  no lugar. É cortesia com quem usa, não segurança: quem quiser abusar chama a rota direto, e
 *  quem barra de verdade é o 403 do worker. */
export function useEmailPendente(): boolean {
  const { data: user } = useAuth();
  return !!user && !user.email_verified;
}
