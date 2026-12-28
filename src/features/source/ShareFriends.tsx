// src/features/source/ShareFriends.tsx: invite a friend straight from the share panel. The friend only takes part
// after accepting; those already taking part appear in the member list, not here.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import { UserAvatar } from "@/components/UserAvatar";
import { ApiError } from "@/lib/api";
import { useSetShareRequest, useShareFriends, type ShareFriend } from "@/lib/shareRequests";

const SHOWN = 5;

function FriendRow({
  friend,
  sourceId,
  onError,
}: {
  friend: ShareFriend;
  sourceId: string;
  onError: (key: string | null) => void;
}) {
  const { t } = useTranslation();
  const set = useSetShareRequest(sourceId);
  const name = friend.name?.trim() || t("friends.unnamed");
  const pending = friend.status === "pending";
  const change = () => {
    onError(null);
    set.mutate(
      { friendId: friend.id, invite: !pending },
      {
        onError: (error) =>
          onError(error instanceof ApiError && error.status === 422 ? "share.friends.limit" : "share.error"),
      },
    );
  };
  return (
    <li className="eut-share-member">
      <span className="eut-share-friend">
        <UserAvatar avatar={friend.avatar} name={name} size="sm" />
        <span className="eut-share-member-main">
          <span className="eut-share-member-name">
            <span className="eut-share-member-nametext">{name}</span>
          </span>
          {pending && <span className="eut-share-member-role">{t("share.friends.pending")}</span>}
        </span>
      </span>
      <button
        type="button"
        className="eut-share-btn ghost"
        disabled={set.isPending}
        onClick={change}
        aria-label={t(pending ? "share.friends.cancelLabel" : "share.friends.inviteLabel", { name })}
      >
        {t(pending ? "share.cancel" : "share.friends.invite")}
      </button>
    </li>
  );
}

export function ShareFriends({ sourceId }: { sourceId: string }) {
  const { t } = useTranslation();
  const friends = useShareFriends(sourceId);
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = (friends.data ?? []).filter((friend) => friend.status !== "member");
  // Already invited ones come first: that is what the owner comes back to check.
  const sorted = [...list].sort((a, b) => Number(b.status === "pending") - Number(a.status === "pending"));
  const shown = all ? sorted : sorted.slice(0, SHOWN);

  return (
    <div className="eut-share-block">
      <h3 className="eut-share-heading">{t("share.friends.title")}</h3>
      {friends.isLoading ? (
        <p className="eut-share-note">{t("common.loading")}</p>
      ) : !friends.data ? (
        <p className="eut-share-error">{t("share.error")}</p>
      ) : friends.data.length === 0 ? (
        <p className="eut-share-note">
          {t("share.friends.empty")}{" "}
          <Link to="/statistics" search={{ tab: "friends" } as never} className="eut-share-more">
            {t("friends.invite")}
          </Link>
        </p>
      ) : list.length === 0 ? (
        <p className="eut-share-note">{t("share.friends.allIn")}</p>
      ) : (
        <>
          <p className="eut-share-note">{t("share.friends.hint")}</p>
          <ul className="eut-share-members">
            {shown.map((friend) => (
              <FriendRow key={friend.id} friend={friend} sourceId={sourceId} onError={setError} />
            ))}
          </ul>
          {sorted.length > shown.length && (
            <button type="button" className="eut-share-btn ghost eut-share-fit" onClick={() => setAll(true)}>
              {t("today.coming.more", { count: sorted.length - shown.length })}
            </button>
          )}
        </>
      )}
      {error && (
        <p className="eut-share-error" role="alert">
          {t(error)}
        </p>
      )}
    </div>
  );
}
