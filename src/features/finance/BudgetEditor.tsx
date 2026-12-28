// src/features/finance/BudgetEditor.tsx: the monthly budget per category of the book (shared/finance/budget.ts).
// Saves through the budget's own route (worker/finance/budgets.ts).
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Book } from "@shared/finance/contracts";
import { BUDGET_CATEGORIES, type Budgets } from "@shared/finance/budget";
import { amountInputError, centsToAmountInput, parseAmountInput } from "@/lib/money";
import { useSaveBookBudgets } from "@/lib/finance";
import { Modal, Campo, CampoValor } from "./FinanceForm";
import { FinanceSaveError } from "./FinanceSyncStatus";
import styles from "./finance.module.css";

const CENTAVOS = 100;

export function DialogoOrcamento({ livro, atuais, onClose }: { livro: Book; atuais: Budgets; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const atualizar = useSaveBookBudgets(livro.id);
  const [valores, setValores] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      BUDGET_CATEGORIES.map((category) => [
        category,
        atuais[category] ? centsToAmountInput(atuais[category]!, i18n.language, livro.currency) : "",
      ]),
    ),
  );
  const invalido = BUDGET_CATEGORIES.some(
    (category) => valores[category]!.trim() && amountInputError(valores[category]!, i18n.language, livro.currency),
  );
  const salvar = () => {
    if (invalido) return;
    const budgets: Budgets = {};
    for (const category of BUDGET_CATEGORIES) {
      const texto = valores[category]!.trim();
      if (!texto) continue;
      const cents = Math.round(parseAmountInput(texto, i18n.language, livro.currency) * CENTAVOS);
      if (cents > 0) budgets[category] = cents;
    }
    atualizar.mutate(budgets, { onSuccess: onClose });
  };
  return (
    <Modal
      titulo={t("finance.budget.title")}
      sub={t("finance.budget.hint")}
      onClose={onClose}
      acoes={
        <>
          <button type="button" className={styles.cancel} onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="button" className={styles.save} disabled={invalido || atualizar.isPending} onClick={salvar}>
            {t("common.save")}
          </button>
        </>
      }
    >
      {BUDGET_CATEGORIES.map((category) => (
        <Campo key={category} rotulo={t(`finance.cat.${category}`)}>
          <CampoValor
            moeda={livro.currency}
            rotulo={t(`finance.cat.${category}`)}
            valor={valores[category]!}
            onChange={(valor) => setValores((prev) => ({ ...prev, [category]: valor }))}
          />
        </Campo>
      ))}
      <FinanceSaveError error={atualizar.error} />
    </Modal>
  );
}
