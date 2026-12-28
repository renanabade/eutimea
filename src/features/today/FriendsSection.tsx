// src/features/today/FriendsSection.tsx — os amigos, no Progresso (ARCHITECTURE §13). Uma lista sem
// placar: cada amigo mostra só o que ele deixa ver (sequência, dias juntos e se o dia já contou).
// Convidar usa a folha de compartilhar do aparelho quando existe; senão copia o link.
// Remover pede confirmação na própria linha, nunca confirm() do navegador.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useFriends, useRemoveFriend, type Friend } from "@/lib/friends";
import { UserAvatar } from "@/components/UserAvatar";
import { useFriendInvite } from "./useFriendInvite";
import styles from "./friends.module.css";

function FriendActions({ friend, name }: { friend: Friend; name: string }) {
  const { t } = useTranslation();
  const remove = useRemoveFriend();
  const [confirming, setConfirming] = useState(false);
  return (
    <span className={styles.actions}>
      {confirming ? (
        <>
          <button
            type="button"
            className={styles.linkButton}
            onClick={() => remove.mutate(friend.id)}
            disabled={remove.isPending}
          >
            {t("friends.removeConfirm", { name })}
          </button>
          <button type="button" className={styles.linkButton} onClick={() => setConfirming(false)}>
            {t("common.cancel")}
          </button>
        </>
      ) : (
        <button
          type="button"
          className={styles.linkButton}
          onClick={() => setConfirming(true)}
          aria-label={t("friends.removeLabel", { name })}
        >
          {t("friends.remove")}
        </button>
      )}
    </span>
  );
}

/** Gerar um link novo invalida o anterior: a confirmação diz isso antes, na própria tela. */
function NewInviteLink({ onConfirm, pending }: { onConfirm: () => void; pending: boolean }) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <button
        type="button"
        className={`${styles.linkButton} ${styles.renewButton}`}
        onClick={() => setConfirming(true)}
        disabled={pending}
      >
        {t("friends.newLink")}
      </button>
    );
  }
  return (
    <div className={styles.renew} role="group" aria-label={t("friends.newLink")}>
      <p className={styles.text}>{t("friends.newLinkWarning")}</p>
      <span className={styles.actions}>
        <button
          type="button"
          className={`${styles.linkButton} ${styles.renewButton}`}
          disabled={pending}
          onClick={() => {
            setConfirming(false);
            onConfirm();
          }}
        >
          {t("friends.newLinkConfirm")}
        </button>
        <button
          type="button"
          className={`${styles.linkButton} ${styles.renewButton}`}
          onClick={() => setConfirming(false)}
        >
          {t("common.cancel")}
        </button>
      </span>
    </div>
  );
}

export function FriendsSection() {
  const { t } = useTranslation();
  const friends = useFriends();
  const invite = useFriendInvite();
  const list = friends.data?.friends ?? [];

  return (
    <section id="friends-board" className={styles.friends} aria-labelledby="progress-friends-title">
      <header className={styles.head}>
        <h2 id="progress-friends-title">{t("friends.title")}</h2>
        {list.length > 0 && <span className={styles.count}>{list.length}</span>}
      </header>
      {friends.data && list.length === 0 && <p className={styles.text}>{t("friends.empty")}</p>}
      {list.length > 0 && (
        <ul className={styles.board}>
          {list.map((friend) => {
            const name = friend.name || t("friends.unnamed");
            return (
              <li key={friend.id} className={styles.entry}>
                <span className={styles.avatar}>
                  <UserAvatar
                    avatar={friend.avatar ?? null}
                    name={name}
                    size="sm"
                    ring={!friend.hidden && !!friend.today}
                  />
                </span>
                <span className={styles.who}>
                  <span className={styles.name}>{name}</span>
                  {friend.hidden ? (
                    <span className={styles.meta}>{t("friends.hidden")}</span>
                  ) : (
                    <span className={styles.meta}>
                      <span data-today={friend.today ? "1" : "0"} className={styles.streak}>
                        {t("friends.streak", { count: friend.streak ?? 0 })}
                      </span>
                      {(friend.together ?? 0) > 0 && (
                        <>
                          {" · "}
                          {t("friends.together", { count: friend.together ?? 0 })}
                        </>
                      )}
                      {" · "}
                      {t(friend.today ? "friends.today" : "friends.waiting")}
                    </span>
                  )}
                </span>
                <FriendActions friend={friend} name={name} />
              </li>
            );
          })}
        </ul>
      )}
      <button type="button" className={styles.inviteButton} onClick={invite.share} disabled={invite.pending}>
        {invite.copied ? t("friends.copied") : t("friends.invite")}
      </button>
      {invite.link && (
        <p className={styles.text}>
          <span className={styles.inviteLink}>{invite.link}</span>
        </p>
      )}
      {invite.failed && (
        <p className={styles.text} role="alert">
          {t("friends.inviteError")}
        </p>
      )}
      <NewInviteLink onConfirm={invite.renew} pending={invite.pending} />
      <p className={styles.text}>{t("friends.privacy")}</p>
    </section>
  );
}
