// src/features/writing/NoteSharePanel.tsx — painel calmo de compartilhamento de um NÓ do Caderno
// (página ou pasta). Espelha src/features/source/SharePanel.tsx: DONO gera/copia/revoga o link e
// gere membros; MEMBRO vê quem participa e pode SAIR. Só consome worker/routes/writing.ts (§9).
// Confirmação inline (nunca confirm() nativo — CONTRIBUTING.md). Reusa a folha share.css.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotePage } from "@shared/types";
import { useNotePages } from "@/lib/writing";
import {
  useNoteInviteLink,
  useCreateNoteInvite,
  useRevokeNoteInvite,
  useNoteMembers,
  useRemoveNoteMember,
} from "@/lib/noteShare";
import "@/features/source/share.css";

function roleLabel(t: (k: string) => string, role: "owner" | "editor") {
  return role === "owner" ? t("share.role.owner") : t("share.role.editor");
}

export function NoteSharePanel({ node, onLeave }: { node: NotePage; onLeave: () => void }) {
  const { t } = useTranslation();
  const isMember = node.shared_role === "member"; // convidado (não é dono do nó)
  const members = useNoteMembers(node.id);
  const removeMember = useRemoveNoteMember(node.id);

  const meId = members.data?.find((m) => m.me)?.user_id ?? null;
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);

  const leave = () => {
    if (!meId) return;
    removeMember.mutate(meId, { onSuccess: onLeave });
  };

  return (
    <section className="eut-share" aria-label={t("share.title")}>
      {/* ── LINK DE CONVITE (só o dono) ─────────────────────────── */}
      {!isMember && <NoteInviteLinkBlock node={node} />}

      {/* ── MEMBROS ─────────────────────────────────────────────── */}
      <div className="eut-share-block">
        <h3 className="eut-share-heading">{t("share.membersTitle")}</h3>
        {members.isLoading ? (
          <p className="eut-share-note">{t("common.loading")}</p>
        ) : (
          <ul className="eut-share-members">
            {(members.data ?? []).map((m) => (
              <li key={m.user_id} className="eut-share-member">
                <span className="eut-share-member-main">
                  {/* nome = DADO do usuário → verbatim, nunca t() (CONTRACTS §8) */}
                  <span className="eut-share-member-name">{m.name || t("share.someone")}</span>
                  <span className="eut-share-member-role">
                    {roleLabel(t, m.role)}
                    {m.me && ` · ${t("share.you")}`}
                  </span>
                </span>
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

        {/* MEMBRO: sair do galho (confirmação inline) */}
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
    </section>
  );
}

// -------- link de convite (dono) --------
function NoteInviteLinkBlock({ node }: { node: NotePage }) {
  const { t } = useTranslation();
  const link = useNoteInviteLink(node.id);
  const createInvite = useCreateNoteInvite(node.id);
  const revokeInvite = useRevokeNoteInvite(node.id);
  // Compartilhar um nó leva a SUBÁRVORE dele junto — então a dica só muda quando há subárvore.
  // Isto lia `node.kind === "folder"` até 2026-08-15: como `kind` é coluna legada (nada nasce
  // 'folder' desde que a pasta morreu), duas páginas idênticas — uma antiga, uma nova, as duas com
  // filhas — mostravam textos diferentes. O acidente histórico decidia a copy.
  const pages = useNotePages();
  const temDentro = (pages.data ?? []).some((p) => (p.parent_id ?? null) === node.id);
  const [copied, setCopied] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);

  const url = link.data ? `${window.location.origin}/invite/${link.data.token}` : "";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      const el = document.getElementById(`eut-note-share-url-${node.id}`) as HTMLInputElement | null;
      el?.select();
    }
  };

  const busy = createInvite.isPending || revokeInvite.isPending;
  const failed = createInvite.isError;

  return (
    <div className="eut-share-block">
      <h3 className="eut-share-heading">{t("share.linkTitle")}</h3>
      {/* quem tem página dentro compartilha tudo que está dentro; quem não tem, só ela */}
      <p className="eut-share-note">{temDentro ? t("noteShare.linkHintInside") : t("noteShare.linkHintPage")}</p>

      {link.isLoading ? (
        <p className="eut-share-note">{t("common.loading")}</p>
      ) : link.data ? (
        <>
          <div className="eut-share-linkrow">
            <input
              id={`eut-note-share-url-${node.id}`}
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
        <button type="button" className="eut-share-btn primary" disabled={busy} onClick={() => createInvite.mutate()}>
          {busy ? t("common.loading") : t("share.createLink")}
        </button>
      )}

      {failed && <p className="eut-share-error">{t("share.error")}</p>}
    </div>
  );
}
