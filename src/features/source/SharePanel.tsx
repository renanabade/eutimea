// src/features/source/SharePanel.tsx — painel calmo de compartilhamento da fonte (list/shopping).
// DONO: convidar um amigo (ShareFriends), link de convite (criar/copiar/revogar) + lista de membros (remover). MEMBRO: vê quem
// participa e pode SAIR. Só consome os endpoints de worker/routes/share.ts — nenhuma regra de
// papel mora aqui. Confirmação inline (nunca confirm() nativo — CONTRIBUTING.md).

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useCopySource, type SourceWithItems } from "@/lib/sources";
import type { SourceMember } from "@shared/types";
import {
  useInviteLink,
  useCreateInvite,
  useRevokeInvite,
  useMembers,
  useRemoveMember,
  useCopyInviteLink,
  useCreateCopyInvite,
  useRevokeCopyInvite,
  useSourceTransfer,
  useCreateSourceTransfer,
  useCancelSourceTransfer,
  useAcceptSourceTransfer,
} from "@/lib/share";
import { shareInviteUrl } from "@/lib/native";
import { ShareFriends } from "./ShareFriends";
import "./share.css";

function roleLabel(t: (k: string) => string, role: "owner" | "editor") {
  return role === "owner" ? t("share.role.owner") : t("share.role.editor");
}

export function SharePanel({ source, onLeave }: { source: SourceWithItems; onLeave: () => void }) {
  const { t } = useTranslation();
  const isMember = source.shared_role === "member"; // convidado (não é dono da fonte)

  const members = useMembers(source.id, true, source.type);
  const removeMember = useRemoveMember(source.id);

  const meId = members.data?.find((m) => m.me)?.user_id ?? null;

  // FB5: dois membros com o MESMO nome (dois "Ana") ganham um índice discreto — não há e-mail
  // entre membros (privacidade §), então a desambiguação é textual, não por endereço.
  const displayName = (m: SourceMember) => m.name?.trim() || t("share.someone");
  const nameCounts = new Map<string, number>();
  for (const m of members.data ?? []) {
    const k = displayName(m).toLowerCase();
    nameCounts.set(k, (nameCounts.get(k) ?? 0) + 1);
  }
  const dupSeen = new Map<string, number>();
  const memberRows = (members.data ?? []).map((m) => {
    const k = displayName(m).toLowerCase();
    let dup: number | null = null;
    if ((nameCounts.get(k) ?? 0) >= 2) {
      const n = (dupSeen.get(k) ?? 0) + 1;
      dupSeen.set(k, n);
      dup = n;
    }
    return { m, dup };
  });

  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);

  const leave = () => {
    if (!meId) return;
    removeMember.mutate(meId, { onSuccess: onLeave });
  };

  return (
    <section className="eut-share" aria-label={t("share.title")}>
      {/* ── AMIGOS E LINK DE CONVITE (só o dono) ────────────────── */}
      {!isMember && <ShareFriends sourceId={source.id} />}
      {!isMember && <InviteLinkBlock source={source} />}

      {/* ── MEMBROS ─────────────────────────────────────────────── */}
      <div className="eut-share-block">
        <h3 className="eut-share-heading">{t("share.membersTitle")}</h3>
        {members.isLoading ? (
          <p className="eut-share-note">{t("common.loading")}</p>
        ) : (
          <ul className="eut-share-members">
            {memberRows.map(({ m, dup }) => (
              <li key={m.user_id} className="eut-share-member">
                <span className="eut-share-member-main">
                  {/* nome = DADO do usuário → verbatim, nunca t() (CONTRACTS §8) */}
                  <span className="eut-share-member-name">
                    <span className="eut-share-member-nametext">{m.name || t("share.someone")}</span>
                    {dup != null && <span className="eut-share-member-dup">({dup})</span>}
                  </span>
                  <span className="eut-share-member-role">
                    {roleLabel(t, m.role)}
                    {m.me && ` · ${t("share.you")}`}
                  </span>
                </span>
                {/* dono remove qualquer convidado; nunca a si mesmo por aqui (usa "Sair") */}
                {!isMember &&
                  !m.me &&
                  m.role === "editor" &&
                  (confirmRemove === m.user_id ? (
                    <span className="eut-share-confirm">
                      <button
                        type="button"
                        className="eut-share-btn danger"
                        onClick={() => removeMember.mutate(m.user_id, { onSuccess: () => setConfirmRemove(null) })}
                      >
                        {t("share.remove")}
                      </button>
                      <button type="button" className="eut-share-btn ghost" onClick={() => setConfirmRemove(null)}>
                        {t("share.cancel")}
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="eut-share-member-x"
                      title={t("share.remove")}
                      aria-label={`${t("share.remove")} ${m.name || ""}`}
                      onClick={() => setConfirmRemove(m.user_id)}
                    >
                      ✕
                    </button>
                  ))}
              </li>
            ))}
          </ul>
        )}

        {/* MEMBRO: sair da lista (confirmação inline) */}
        {isMember && (
          <div className="eut-share-leave">
            {confirmLeave ? (
              <span className="eut-share-confirm">
                <span className="eut-share-confirm-q">{t("share.leaveConfirm")}</span>
                <button
                  type="button"
                  className="eut-share-btn danger"
                  onClick={leave}
                  disabled={removeMember.isPending}
                >
                  {t("share.leave")}
                </button>
                <button type="button" className="eut-share-btn ghost" onClick={() => setConfirmLeave(false)}>
                  {t("share.cancel")}
                </button>
              </span>
            ) : (
              <button type="button" className="eut-share-btn ghost" onClick={() => setConfirmLeave(true)}>
                {t("share.leave")}
              </button>
            )}
          </div>
        )}
      </div>
      <TransferOwnershipBlock source={source} isMember={isMember} members={members.data ?? []} />
    </section>
  );
}

function TransferOwnershipBlock({
  source,
  isMember,
  members,
}: {
  source: SourceWithItems;
  isMember: boolean;
  members: SourceMember[];
}) {
  const { t } = useTranslation();
  const transfer = useSourceTransfer(source.id);
  const create = useCreateSourceTransfer(source.id);
  const cancel = useCancelSourceTransfer(source.id);
  const accept = useAcceptSourceTransfer(source.id);
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState("");
  const candidates = members.filter((member) => member.role === "editor" && !member.me);
  const pending = transfer.data;

  if (transfer.isLoading || (isMember && !pending?.me_target)) return null;

  if (pending) {
    const otherName = pending.me_target ? pending.from_name : pending.to_name;
    return (
      <div className="eut-share-block eut-share-separated">
        <h3 className="eut-share-heading">{t("share.transferTitle")}</h3>
        <p className="eut-share-note">
          {t(pending.me_target ? "share.transferIncoming" : "share.transferWaiting")} {otherName || t("share.someone")}.
        </p>
        <div className="eut-share-confirm">
          {pending.me_target && (
            <button
              type="button"
              className="eut-share-btn primary"
              disabled={accept.isPending}
              onClick={() => accept.mutate()}
            >
              {t("share.transferAccept")}
            </button>
          )}
          <button
            type="button"
            className="eut-share-btn ghost"
            disabled={cancel.isPending}
            onClick={() => cancel.mutate()}
          >
            {pending.me_target ? t("share.transferDecline") : t("share.cancel")}
          </button>
        </div>
        {(accept.isError || cancel.isError) && <p className="eut-share-error">{t("share.error")}</p>}
      </div>
    );
  }

  if (isMember || candidates.length === 0) return null;
  return (
    <div className="eut-share-block eut-share-separated">
      {!open ? (
        <button type="button" className="eut-share-btn ghost eut-share-fit" onClick={() => setOpen(true)}>
          {t("share.transferAction")}
        </button>
      ) : (
        <>
          <h3 className="eut-share-heading">{t("share.transferTitle")}</h3>
          <p className="eut-share-note">{t("share.transferHint")}</p>
          <select
            className="eut-share-url"
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            aria-label={t("share.transferPerson")}
          >
            <option value="">{t("share.transferPerson")}</option>
            {candidates.map((member) => (
              <option key={member.user_id} value={member.user_id}>
                {member.name || t("share.someone")}
              </option>
            ))}
          </select>
          <div className="eut-share-confirm">
            <button
              type="button"
              className="eut-share-btn primary"
              disabled={!target || create.isPending}
              onClick={() => create.mutate(target, { onSuccess: () => setOpen(false) })}
            >
              {t("share.transferSend")}
            </button>
            <button type="button" className="eut-share-btn ghost" onClick={() => setOpen(false)}>
              {t("share.cancel")}
            </button>
          </div>
          {create.isError && <p className="eut-share-error">{t("share.error")}</p>}
        </>
      )}
    </div>
  );
}

export function SourceCopyPanel({ source, allowDuplicate }: { source: SourceWithItems; allowDuplicate: boolean }) {
  const { t } = useTranslation();
  const copySource = useCopySource();
  const [copied, setCopied] = useState(false);

  const copy = () => {
    copySource.mutate(source.id, {
      onSuccess: () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2400);
      },
    });
  };

  return (
    <section className="eut-share eut-source-options" aria-label={t("source.options")}>
      {allowDuplicate && (
        <div className="eut-share-block">
          <h3 className="eut-share-heading">{t("share.copyTitle")}</h3>
          <p className="eut-share-note">{t("share.copyHint")}</p>
          <button
            type="button"
            className="eut-share-btn ghost eut-share-fit"
            disabled={copySource.isPending}
            onClick={copy}
          >
            {copySource.isPending ? t("common.loading") : t("share.copyAction")}
          </button>
          {copied && (
            <p className="eut-share-note" role="status">
              {t("share.copySuccess")}
            </p>
          )}
          {copySource.isError && (
            <p className="eut-share-error" role="alert">
              {t("share.copyError")}
            </p>
          )}
        </div>
      )}
      <SendCopyBlock source={source} />
    </section>
  );
}

function SendCopyBlock({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  const link = useCopyInviteLink(source.id);
  const create = useCreateCopyInvite(source.id);
  const revoke = useRevokeCopyInvite(source.id);
  const [copied, setCopied] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const url = link.data ? shareInviteUrl(`/invite/${link.data.token}`) : "";

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      const input = document.getElementById(`eut-copy-url-${source.id}`) as HTMLInputElement | null;
      input?.select();
    }
  };
  const busy = create.isPending || revoke.isPending;

  return (
    <div className="eut-share-block eut-share-separated">
      <h3 className="eut-share-heading">{t("share.sendCopyTitle")}</h3>
      <p className="eut-share-note">{t("share.sendCopyHint")}</p>
      {!link.data && (
        <>
          <p className="eut-share-note">{t("share.sendCopySummary")}</p>
          <p className="eut-share-note">{t("share.sendCopyReview")}</p>
        </>
      )}
      {link.isLoading ? (
        <p className="eut-share-note">{t("common.loading")}</p>
      ) : link.data ? (
        <>
          <div className="eut-share-linkrow">
            <input
              id={`eut-copy-url-${source.id}`}
              className="eut-share-url"
              value={url}
              readOnly
              onFocus={(event) => event.currentTarget.select()}
              aria-label={t("share.sendCopyTitle")}
            />
            <button type="button" className="eut-share-btn primary" onClick={() => void copyLink()}>
              {copied ? t("share.copied") : t("share.copy")}
            </button>
          </div>
          <p className="eut-share-note">{t("share.sendCopyReady")}</p>
          {confirmRevoke ? (
            <span className="eut-share-confirm">
              <span className="eut-share-confirm-q">{t("share.revokeConfirm")}</span>
              <button
                type="button"
                className="eut-share-btn danger"
                disabled={busy}
                onClick={() => revoke.mutate(undefined, { onSuccess: () => setConfirmRevoke(false) })}
              >
                {t("share.revoke")}
              </button>
              <button type="button" className="eut-share-btn ghost" onClick={() => setConfirmRevoke(false)}>
                {t("share.cancel")}
              </button>
            </span>
          ) : (
            <button type="button" className="eut-share-btn ghost eut-share-fit" onClick={() => setConfirmRevoke(true)}>
              {t("share.revoke")}
            </button>
          )}
        </>
      ) : (
        <button
          type="button"
          className="eut-share-btn ghost eut-share-fit"
          disabled={busy}
          onClick={() => create.mutate()}
        >
          {busy ? t("common.loading") : t("share.sendCopyAction")}
        </button>
      )}
      {(create.isError || revoke.isError) && <p className="eut-share-error">{t("share.error")}</p>}
    </div>
  );
}

// -------- link de convite (dono) --------
function InviteLinkBlock({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  const link = useInviteLink(source.id);
  const createInvite = useCreateInvite(source.id);
  const revokeInvite = useRevokeInvite(source.id);
  const [copied, setCopied] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);

  const url = link.data ? shareInviteUrl(`/invite/${link.data.token}`) : "";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      // clipboard indisponível (contexto sem permissão): seleciona o texto pra copiar à mão
      const el = document.getElementById(`eut-share-url-${source.id}`) as HTMLInputElement | null;
      el?.select();
    }
  };

  const busy = createInvite.isPending || revokeInvite.isPending;
  const failed = createInvite.isError;

  return (
    <div className="eut-share-block">
      <h3 className="eut-share-heading">{t("share.linkTitle")}</h3>
      <p className="eut-share-note">{t("share.linkHint")}</p>

      {link.isLoading ? (
        <p className="eut-share-note">{t("common.loading")}</p>
      ) : link.data ? (
        <>
          <div className="eut-share-linkrow">
            <input
              id={`eut-share-url-${source.id}`}
              className="eut-share-url"
              value={url}
              readOnly
              onFocus={(e) => e.currentTarget.select()}
              aria-label={t("share.linkTitle")}
            />
            <button type="button" className="eut-share-btn primary" onClick={() => void copy()}>
              {copied ? t("share.copied") : t("share.copy")}
            </button>
          </div>
          <div className="eut-share-linkactions">
            {confirmRevoke ? (
              <span className="eut-share-confirm">
                <span className="eut-share-confirm-q">{t("share.revokeConfirm")}</span>
                <button
                  type="button"
                  className="eut-share-btn danger"
                  disabled={busy}
                  onClick={() => revokeInvite.mutate(undefined, { onSuccess: () => setConfirmRevoke(false) })}
                >
                  {t("share.revoke")}
                </button>
                <button type="button" className="eut-share-btn ghost" onClick={() => setConfirmRevoke(false)}>
                  {t("share.cancel")}
                </button>
              </span>
            ) : (
              <button type="button" className="eut-share-btn ghost" onClick={() => setConfirmRevoke(true)}>
                {t("share.revoke")}
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <p className="eut-share-note">{t("share.oneAtATime")}</p>
          <button type="button" className="eut-share-btn primary" disabled={busy} onClick={() => createInvite.mutate()}>
            {busy ? t("common.loading") : t("share.createLink")}
          </button>
        </>
      )}

      {failed && <p className="eut-share-error">{t("share.error")}</p>}
    </div>
  );
}
