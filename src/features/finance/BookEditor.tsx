import { useCreateBook, useUpdateBook, useDeleteBook } from "@/lib/finance";
import type { Book } from "@shared/finance/contracts";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth";
import { useState } from "react";
import { type Currency, CURRENCY_CODES } from "@shared/finance/contracts";
import { Modal, Campo } from "./FinanceForm";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { FinanceSaveError } from "./FinanceSyncStatus";
import styles from "./finance.module.css";

export function DialogoLivro({
  livro,
  podeApagar,
  onClose,
  onApagou,
  onCriou,
}: {
  livro: Book | null;
  podeApagar: boolean;
  onClose: () => void;
  onApagou: () => void;
  onCriou: (b: { id: string }) => void;
}) {
  const { t, i18n } = useTranslation();
  const { data: user } = useAuth();
  const criar = useCreateBook();
  const atualizar = useUpdateBook();
  const apagar = useDeleteBook();

  const [nome, setNome] = useState(livro?.name ?? "");
  const [moeda, setMoeda] = useState<Currency>((livro?.currency ?? user?.currency ?? "BRL") as Currency);

  const salvando = criar.isPending || atualizar.isPending;
  // Editing the default without typing a name is legitimate: it CAN remain unnamed (the screen calls it "Pessoal"
  // in the reader's language). Creating a new one without a name is not: two "Pessoal" in the list.
  const podeSalvar = (!!livro || nome.trim().length > 0) && !salvando;
  const trocouMoeda = !!livro && moeda !== livro.currency;

  const salvar = () => {
    if (!podeSalvar) return;
    if (livro) {
      const patch: { name?: string; currency?: Currency } = {};
      if (nome.trim() !== livro.name) patch.name = nome.trim() || livro.name;
      if (moeda !== livro.currency) patch.currency = moeda;
      if (!patch.name && !patch.currency) {
        onClose();
        return;
      }
      atualizar.mutate({ id: livro.id, ...patch }, { onSuccess: onClose });
    } else {
      criar.mutate({ name: nome.trim(), currency: moeda }, { onSuccess: onCriou });
    }
  };

  return (
    <Modal
      titulo={livro ? t("finance.book.edit") : t("finance.book.new")}
      sub={livro ? t("finance.book.editHint") : t("finance.book.newHint")}
      onClose={onClose}
      acoes={
        <>
          {livro && podeApagar && !livro.is_default && (
            <ConfirmDelete
              wrapClassName={styles.deleteAction}
              label={t("finance.book.delete")}
              triggerLabel={t("finance.book.delete")}
              question={t("finance.book.confirmDelete")}
              confirmLabel={t("finance.book.delete")}
              onConfirm={() => apagar.mutate(livro.id, { onSuccess: onApagou })}
            />
          )}
          <button type="button" className={styles.cancel} onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="button" className={styles.save} disabled={!podeSalvar} onClick={salvar}>
            {salvando ? t("common.loading") : t("common.save")}
          </button>
        </>
      }
    >
      <div className={styles.form}>
        <Campo cheio rotulo={t("finance.book.name")}>
          <input
            value={nome}
            onChange={(e) => setNome(e.target.value)}
            autoFocus
            maxLength={60}
            placeholder={livro?.is_default ? t("finance.book.default") : t("finance.book.namePlaceholder")}
          />
        </Campo>
        <Campo cheio rotulo={t("finance.book.currency")}>
          <select value={moeda} onChange={(e) => setMoeda(e.target.value as Currency)}>
            {CURRENCY_CODES.map((c) => (
              <option key={c} value={c}>{`${c} — ${nomeMoeda(c, i18n.language)}`}</option>
            ))}
          </select>
        </Campo>
      </div>
      <p className={styles.callout}>
        {trocouMoeda ? t("finance.book.currencySwitch") : t("finance.book.currencyNote")}
      </p>
      {!salvando && <FinanceSaveError error={criar.error ?? atualizar.error} />}
      {!apagar.isPending && <FinanceSaveError error={apagar.error} action="delete" />}
    </Modal>
  );
}

function nomeMoeda(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: "currency" }).of(code) ?? code;
  } catch {
    return code;
  }
}
