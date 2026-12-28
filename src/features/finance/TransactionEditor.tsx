import {
  useCreateTransaction,
  useUpdateTransaction,
  useDeleteTransaction,
  useCreateAccount,
  useCreateSubscription,
} from "@/lib/finance";
import type { Transaction, Account, Book } from "@shared/finance/contracts";
import { type FinanceCategory, FINANCE_CATEGORIES } from "@shared/finance/contracts";
import { MAX_INSTALLMENTS, cashAccountCreate, cashAccountId, planExpense } from "@shared/finance/operations";
import { installmentAmounts } from "@shared/finance/month";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { amountInputError, centsToAmountInput, formatMoney, parseAmountInput } from "@/lib/money";
import { Modal, CampoValor, Campo } from "./FinanceForm";
import { CENTAVOS } from "./presentation";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { FinanceSaveError } from "./FinanceSyncStatus";
import styles from "./finance.module.css";
import { changedTransactionFields } from "./transactionFields";

/**
 * Month expense (or income, optional): value and where it was paid. Without a card, it goes to the "Pix, débito e
 * dinheiro" account, created automatically the first time. Installments on a card become a monthly charge that ends
 * on the last installment. The rules live in shared/finance/operations.
 */
export function DialogoGasto({
  tx,
  entrada,
  cartaoInicial,
  contas,
  livro,
  hoje,
  mesPrevia,
  onUpgrade,
  onClose,
  onSalvo,
}: {
  tx: Transaction | null;
  entrada?: boolean;
  cartaoInicial?: string;
  contas: Account[];
  livro: Book;
  hoje: string;
  /** Free preview: the only month (`YYYY-MM`) in which an entry may sit. */
  mesPrevia?: string | null;
  onUpgrade?: () => void;
  onClose: () => void;
  onSalvo?: (data: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const criar = useCreateTransaction();
  const atualizar = useUpdateTransaction();
  const apagar = useDeleteTransaction();
  const criarConta = useCreateAccount();
  const criarParcelas = useCreateSubscription();

  const ehEntrada = tx ? tx.kind === "income" : !!entrada;
  const cartoes = contas.filter((a) => a.kind === "card" && (!a.archived || a.id === tx?.account_id));
  const ehCartao = (id: string | undefined) => !!id && cartoes.some((c) => c.id === id);
  const [valor, setValor] = useState(tx ? centsToAmountInput(tx.amount_cents, i18n.language, livro.currency) : "");
  const [descricao, setDescricao] = useState(tx?.party ?? "");
  const [pagoCom, setPagoCom] = useState(ehCartao(tx?.account_id) ? tx!.account_id : tx ? "" : (cartaoInicial ?? ""));
  const [parcelas, setParcelas] = useState(1);
  const [data, setData] = useState(tx?.occurred_on ?? hoje);
  const [categoria, setCategoria] = useState<FinanceCategory | "">((tx?.category as FinanceCategory | null) ?? "");
  const [nota, setNota] = useState(tx?.note ?? "");
  const [salvandoConta, setSalvandoConta] = useState(false);

  const centavos = Math.round(parseAmountInput(valor, i18n.language, livro.currency) * CENTAVOS);
  const parcelado = !tx && !ehEntrada && !!pagoCom && parcelas > 1;
  // The typed value is the total; the preview shows the installment (and the last one, when cents remain).
  const divisao = installmentAmounts(centavos, parcelas);
  const dinheiro = (cents: number) => formatMoney(cents / CENTAVOS, i18n.language, livro.currency);
  const salvando = criar.isPending || atualizar.isPending || criarParcelas.isPending || salvandoConta;
  // Installments become a recurring charge, which the preview accepts; a one-off entry stays in the preview month.
  const foraDaPrevia = !!mesPrevia && !parcelado && !!data && !data.startsWith(`${mesPrevia}-`);
  const podeSalvar = !amountInputError(valor, i18n.language, livro.currency) && !!data && !salvando && !foraDaPrevia;

  /** Non-card account: keeps the entry's one, uses an existing one or creates the Pix/debit one. */
  const contaSemCartao = async (): Promise<string> => {
    if (tx && !ehCartao(tx.account_id)) return tx.account_id;
    const existente = cashAccountId(contas, livro.id);
    if (existente) return existente;
    setSalvandoConta(true);
    try {
      return (await criarConta.mutateAsync(cashAccountCreate(livro.id, i18n.language))).id;
    } finally {
      setSalvandoConta(false);
    }
  };

  const salvar = async () => {
    if (!podeSalvar) return;
    const feito = {
      onSuccess: () => {
        onSalvo?.(data);
        onClose();
      },
    };
    const plano = planExpense({
      book_id: livro.id,
      amount_cents: centavos,
      occurred_on: data,
      card_id: ehEntrada ? null : pagoCom || null,
      installments: parcelado ? parcelas : 1,
      party: descricao,
      category: categoria || null,
      note: nota,
      currency: livro.currency,
      fallbackName: t("finance.spendEditor.installmentName"),
    });
    if (plano.kind === "installments") {
      criarParcelas.mutate(plano.subscription, feito);
      return;
    }
    const corpo = {
      ...plano.transaction,
      kind: ehEntrada ? ("income" as const) : ("expense" as const),
      account_id: plano.transaction.account_id ?? (await contaSemCartao()),
    };
    if (tx) {
      const { book_id: _book, ...mudancas } = {
        ...corpo,
        repeat_period: tx.repeat_period,
        repeat_next: tx.repeat_next,
        subscription_id: tx.subscription_id,
      };
      atualizar.mutate({ id: tx.id, ...changedTransactionFields(tx, mudancas) }, feito);
    } else criar.mutate(corpo, feito);
  };

  const titulo = ehEntrada
    ? tx
      ? t("finance.incomeEditor.edit")
      : t("finance.incomeEditor.new")
    : tx
      ? t("finance.spendEditor.edit")
      : t("finance.spendEditor.new");

  return (
    <Modal
      titulo={titulo}
      sub={ehEntrada ? t("finance.incomeEditor.hint") : t("finance.spendEditor.hint")}
      onClose={onClose}
      acoes={
        <>
          {tx && (
            <ConfirmDelete
              wrapClassName={styles.deleteAction}
              label={t("finance.tx.delete")}
              triggerLabel={t("finance.tx.delete")}
              question={t("finance.tx.confirmDelete")}
              confirmLabel={t("finance.tx.delete")}
              onConfirm={() => apagar.mutate(tx.id, { onSuccess: onClose })}
            />
          )}
          <button type="button" className={styles.cancel} onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className={styles.save}
            disabled={!podeSalvar}
            onClick={() => {
              void salvar();
            }}
          >
            {salvando ? t("common.loading") : t("common.save")}
          </button>
        </>
      }
    >
      <CampoValor
        moeda={livro.currency}
        valor={valor}
        onChange={setValor}
        autoFocus
        rotulo={parcelado ? t("finance.spendEditor.installmentValue") : undefined}
      />
      {parcelado && (
        <p className={styles.fieldHint}>
          {divisao.last === divisao.each
            ? t("finance.spendEditor.installmentEach", { count: parcelas, each: dinheiro(divisao.each) })
            : t("finance.spendEditor.installmentEachLast", {
                count: parcelas,
                each: dinheiro(divisao.each),
                last: dinheiro(divisao.last),
              })}
        </p>
      )}
      <div className={styles.form}>
        <Campo cheio rotulo={t("finance.field.name")}>
          <input
            value={descricao}
            onChange={(e) => setDescricao(e.target.value)}
            maxLength={120}
            placeholder={ehEntrada ? t("finance.incomeEditor.placeholder") : t("finance.tx.field.partyPlaceholder")}
          />
        </Campo>
        {!ehEntrada && (
          <Campo rotulo={t("finance.spendEditor.paidWith")}>
            <select
              value={pagoCom}
              onChange={(e) => {
                setPagoCom(e.target.value);
                if (!e.target.value) setParcelas(1);
              }}
            >
              <option value="">{t("finance.spendEditor.noCard")}</option>
              {cartoes.map((c) => (
                <option key={c.id} value={c.id}>
                  {t("finance.onCard", { card: c.name })}
                </option>
              ))}
            </select>
          </Campo>
        )}
        {!ehEntrada && !tx && pagoCom && (
          <Campo rotulo={t("finance.spendEditor.installments")}>
            <select value={parcelas} onChange={(e) => setParcelas(Number(e.target.value))}>
              {Array.from({ length: MAX_INSTALLMENTS }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {n === 1 ? t("finance.spendEditor.upfront") : t("finance.spendEditor.times", { count: n })}
                </option>
              ))}
            </select>
          </Campo>
        )}
        <Campo rotulo={parcelado ? t("finance.spendEditor.firstInstallment") : t("finance.tx.field.date")}>
          <input type="date" value={data} onChange={(e) => setData(e.target.value)} />
        </Campo>
        {!ehEntrada && (
          <Campo rotulo={t("finance.tx.field.category")}>
            <select value={categoria} onChange={(e) => setCategoria(e.target.value as FinanceCategory | "")}>
              <option value="">{t("finance.cat.uncategorized")}</option>
              {FINANCE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {t(`finance.cat.${c}`)}
                </option>
              ))}
            </select>
          </Campo>
        )}
        <Campo cheio={ehEntrada} rotulo={t("finance.tx.field.note")}>
          <input value={nota} onChange={(e) => setNota(e.target.value)} maxLength={400} />
        </Campo>
      </div>
      {!ehEntrada && pagoCom && (
        <p className={styles.callout}>
          {parcelado ? t("finance.spendEditor.installmentHint") : t("finance.spendEditor.cardHint")}
        </p>
      )}
      {foraDaPrevia && (
        <p className={styles.previewHint} role="alert">
          {t("finance.preview.dateHint")}{" "}
          {onUpgrade && (
            <button type="button" className={styles.linkButton} onClick={onUpgrade}>
              {t("finance.preview.action")}
            </button>
          )}
        </p>
      )}
      {!salvando && (
        <FinanceSaveError error={criar.error ?? atualizar.error ?? criarConta.error ?? criarParcelas.error} />
      )}
      {!apagar.isPending && <FinanceSaveError error={apagar.error} action="delete" />}
    </Modal>
  );
}
