// src/features/share/ShareRequests.tsx — convites de amigos para participar de uma fonte. Aparece no
// Hoje e em Amigos enquanto houver convite; sem convite, não ocupa espaço.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { UserAvatar } from "@/components/UserAvatar";
import { displaySourceTitle } from "@/lib/sourceTitle";
import { ApiError } from "@/lib/api";
import { useAnswerShareRequest, useShareRequests, type ShareRequest } from "@/lib/shareRequests";
import styles from "./shareRequests.module.css";

function Request({ request, onError }: { request: ShareRequest; onError: (key: string | null) => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const answer = useAnswerShareRequest();
  const name = request.from_name?.trim() || t("friends.unnamed");
  const title = displaySourceTitle(request, t).trim() || t(`source.type.${request.type}`);
  const text = t("share.requests.text", { name, title });

  const reply = async (accept: boolean) => {
    onError(null);
    try {
      // mutateAsync: aceitar recarrega as fontes e pode trocar o Hoje vazio pelo cheio antes de navegar.
      const result = await answer.mutateAsync({ id: request.id, accept });
      if (accept && result.source_id)
        void navigate({ to: "/source/$sourceId", params: { sourceId: result.source_id } });
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 0;
      onError(status === 404 ? "share.requests.gone" : status === 422 ? "share.requests.full" : "share.error");
    }
  };

  return (
    <li className={styles.row}>
      <UserAvatar avatar={request.from_avatar} name={name} size="sm" />
      <span className={styles.text}>{text}</span>
      <span className={styles.actions}>
        <button
          type="button"
          className="eut-btn-solid"
          disabled={answer.isPending}
          aria-label={`${t("friends.accept")}: ${text}`}
          onClick={() => void reply(true)}
        >
          {t("friends.accept")}
        </button>
        <button
          type="button"
          className="eut-btn-outline"
          disabled={answer.isPending}
          aria-label={`${t("share.transferDecline")}: ${text}`}
          onClick={() => void reply(false)}
        >
          {t("share.transferDecline")}
        </button>
      </span>
    </li>
  );
}

export function ShareRequests() {
  const { t } = useTranslation();
  const requests = useShareRequests().data ?? [];
  // O erro fica aqui: um convite que deixou de valer some da lista, mas a pessoa ainda lê o motivo.
  const [error, setError] = useState<string | null>(null);
  if (requests.length === 0 && !error) return null;
  return (
    <section className={styles.card} aria-label={t("share.requests.title")}>
      <p className={styles.title}>{t("share.requests.title")}</p>
      {requests.length > 0 && (
        <>
          <ul className={styles.list}>
            {requests.map((request) => (
              <Request key={request.id} request={request} onError={setError} />
            ))}
          </ul>
          <p className={styles.note}>{t("share.requests.hint")}</p>
        </>
      )}
      {error && (
        <p className={styles.note} role="alert">
          {t(error)}
        </p>
      )}
    </section>
  );
}
