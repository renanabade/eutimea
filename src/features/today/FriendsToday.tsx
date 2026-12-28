// src/features/today/FriendsToday.tsx: friends in Today (ARCHITECTURE §13): who has already counted the day. With
// no friends, an invitation that appears after the first check (and after the reminder offer) and that "Not now"
// hides until next week. Inviting and removing stay in Progress.

import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useAccountStreak } from "@/lib/completion";
import { useAccountHint } from "@/lib/accountHints";
import { useFriends, type Friend } from "@/lib/friends";
import { UserAvatar } from "@/components/UserAvatar";
import { Flame } from "./AccountStreak";
import { useFriendInvite } from "./useFriendInvite";
import { useReminderOfferOpen } from "@/features/source/ReminderOffer";
import styles from "./friendsToday.module.css";

/** The refusal lasts a week: the hint carries the Monday (local day) on which it was given. */
function inviteHint(now = new Date()): string {
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  const two = (n: number) => String(n).padStart(2, "0");
  return `friends-invite-${monday.getFullYear()}-${two(monday.getMonth() + 1)}-${two(monday.getDate())}`;
}
const SHOWN = 3;

function Row({ friend }: { friend: Friend }) {
  const { t } = useTranslation();
  const name = friend.name || t("friends.unnamed");
  return (
    <li className={styles.row} data-today={friend.today ? "1" : "0"}>
      <UserAvatar avatar={friend.avatar} name={name} size="sm" ring={!!friend.today} />
      <span className={styles.who}>
        <span className={styles.name}>{name}</span>
        <span className={styles.meta}>
          <Flame className={styles.flame} />
          <span>{t("friends.streak", { count: friend.streak ?? 0 })}</span>
          {(friend.together ?? 0) > 0 && (
            <span className={styles.together}>· {t("friends.together", { count: friend.together ?? 0 })}</span>
          )}
        </span>
      </span>
      {friend.today ? (
        <span className={styles.done} role="img" aria-label={t("friends.today")} title={t("friends.today")}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4.4 8.4l2.3 2.3 4.9-5.2" />
          </svg>
        </span>
      ) : (
        <span className={styles.state}>{t("friends.waiting")}</span>
      )}
    </li>
  );
}

export function FriendsToday() {
  const { t } = useTranslation();
  const streak = useAccountStreak().data;
  const visible = !!streak && !streak.progress_hidden;
  const friends = useFriends(visible);
  const hint = useAccountHint(inviteHint());
  const reminderOpen = useReminderOfferOpen();
  const invite = useFriendInvite(hint.dismiss);
  if (!visible || !friends.data) return null;

  const list = friends.data.friends.filter((friend) => !friend.hidden);
  if (friends.data.friends.length === 0) {
    // Only after the first check, and one invitation at a time: the reminder offer comes first.
    if (hint.seen || streak.current < 1 || reminderOpen) return null;
    return (
      <section className={`${styles.card} ${styles.inviteCard}`} aria-label={t("friends.title")}>
        <div className={styles.inviteCopy}>
          <p className={styles.title}>{t("friends.todayInviteTitle")}</p>
          <p className={styles.body}>{t("friends.todayInviteBody")}</p>
        </div>
        <div className={styles.actions}>
          <button type="button" className="eut-btn-solid" onClick={invite.share} disabled={invite.pending}>
            {invite.copied ? t("friends.copied") : t("friends.invite")}
          </button>
          <button type="button" className="eut-btn-outline" onClick={hint.dismiss}>
            {t("friends.notNow")}
          </button>
        </div>
        {invite.link && (
          <p className={styles.body}>
            {t("friends.copyByHand")} <span className={styles.link}>{invite.link}</span>
          </p>
        )}
        {invite.failed && (
          <p className={styles.body} role="alert">
            {t("friends.inviteError")}
          </p>
        )}
      </section>
    );
  }
  if (list.length === 0) return null;

  const shown = [...list].sort((a, b) => Number(!!b.today) - Number(!!a.today)).slice(0, SHOWN);
  return (
    <section className={styles.card} aria-label={t("friends.title")}>
      <header className={styles.head}>
        <p className={styles.title}>{t("friends.title")}</p>
        <Link to="/statistics" search={{ tab: "friends" } as never} className={styles.more}>
          {t("friends.seeWeek")} <span aria-hidden="true">→</span>
        </Link>
      </header>
      <ul className={styles.list}>
        {shown.map((friend) => (
          <Row key={friend.id} friend={friend} />
        ))}
      </ul>
    </section>
  );
}
