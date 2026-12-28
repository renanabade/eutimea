import { useCreateAccount, useUpdateAccount, useDeleteAccount } from "@/lib/finance";
import type { Account, Book, Subscription, Transaction } from "@shared/finance/contracts";
import { closingDay, type CardStatement } from "@shared/finance/month";
import { statementPatch } from "@shared/finance/operations";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { amountInputError, centsToAmountInput, cleanAmountInput, parseAmountInput, formatMoney } from "@/lib/money";
import { CENTAVOS, formatarDia, rotuloMes } from "./presentation";
import { Modal, Campo, CampoValor } from "./FinanceForm";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { FinanceSaveError } from "./FinanceSyncStatus";
import styles from "./finance.module.css";

/** Card: only what the statement needs. Number, CVV and expiry are never asked. */
export function DialogoCartao({
  cartao,
  livro,
  onClose,
}: {
  cartao: Account | null;
  livro: Book;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const criar = useCreateAccount();
  const atualizar = useUpdateAccount();
  const apagar = useDeleteAccount();

  const [nome, setNome] = useState(cartao?.name ?? "");
  const [vence, setVence] = useState(cartao?.due_day ? String(cartao.due_day) : "");
  const [fecha, setFecha] = useState(cartao?.closing_day ? String(cartao.closing_day) : "");
  const [limite, setLimite] = useState(
    cartao?.limit_cents ? centsToAmountInput(cartao.limit_cents, i18n.language, livro.currency) : "",
  );

  const dia = (v: string) => {
    const n = Number(v);
    return v && Number.isInteger(n) && n >= 1 && n <= 31 ? n : null;
  };
  const diasValidos = (!vence || dia(vence) !== null) && (!fecha || dia(fecha) !== null);
  const salvando = criar.isPending || atualizar.isPending;
  const podeSalvar =
    nome.trim().length > 0 &&
    (!limite.trim() || !amountInputError(limite, i18n.language, livro.currency)) &&
    diasValidos &&
    !salvando;

  const salvar = () => {
    if (!podeSalvar) return;
    const corpo = {
      name: nome.trim(),
      due_day: dia(vence),
      closing_day: dia(fecha),
      limit_cents: limite ? Math.round(parseAmountInput(limite, i18n.language, livro.currency) * CENTAVOS) : null,
    };
    const feito = { onSuccess: onClose };
    if (cartao) atualizar.mutate({ id: cartao.id, ...corpo }, feito);
    else criar.mutate({ book_id: livro.id, kind: "card", color: "5", ...corpo }, feito);
  };

  return (
    <Modal
      titulo={cartao ? t("finance.cardEditor.edit") : t("finance.cardEditor.new")}
      sub={t("finance.cardEditor.hint")}
      onClose={onClose}
      acoes={
        <>
          {cartao && (
            <button
              type="button"
              className={styles.cancel}
              onClick={() => atualizar.mutate({ id: cartao.id, archived: !cartao.archived }, { onSuccess: onClose })}
            >
              {cartao.archived ? t("finance.cardEditor.unarchive") : t("finance.cardEditor.archive")}
            </button>
          )}
          {cartao && (
            <ConfirmDelete
              wrapClassName={styles.deleteAction}
              label={t("finance.acc.delete")}
              triggerLabel={t("finance.acc.delete")}
              question={t("finance.cardEditor.confirmDelete")}
              confirmLabel={t("finance.acc.delete")}
              onConfirm={() => apagar.mutate(cartao.id, { onSuccess: onClose })}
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
        <Campo cheio rotulo={t("finance.acc.field.name")}>
          <input
            value={nome}
            onChange={(e) => setNome(e.target.value)}
            autoFocus
            maxLength={60}
            placeholder={t("finance.cardEditor.namePlaceholder")}
          />
        </Campo>
        <Campo rotulo={t("finance.cardEditor.due")}>
          <input
            value={vence}
            onChange={(e) => setVence(e.target.value.replace(/\D/g, "").slice(0, 2))}
            inputMode="numeric"
            placeholder="10"
            aria-invalid={!!vence && dia(vence) === null}
          />
        </Campo>
        <Campo rotulo={t("finance.cardEditor.closing")}>
          <input
            value={fecha}
            onChange={(e) => setFecha(e.target.value.replace(/\D/g, "").slice(0, 2))}
            inputMode="numeric"
            placeholder={
              dia(vence)
                ? t("finance.cardEditor.closingEstimate", {
                    day: closingDay({ closing_day: null, due_day: dia(vence) }).day,
                  })
                : "3"
            }
            aria-invalid={!!fecha && dia(fecha) === null}
          />
        </Campo>
        <Campo cheio rotulo={t("finance.cardEditor.limit")}>
          <input
            value={limite}
            onChange={(e) => setLimite(cleanAmountInput(e.target.value))}
            inputMode="decimal"
            aria-invalid={!!limite.trim() && !!amountInputError(limite, i18n.language, livro.currency)}
            placeholder={centsToAmountInput(0, i18n.language, livro.currency)}
          />
        </Campo>
      </div>
      <p className={styles.callout}>{t("finance.cardEditor.closingHint")}</p>
      {!salvando && <FinanceSaveError error={criar.error ?? atualizar.error} />}
      {!apagar.isPending && <FinanceSaveError error={apagar.error} action="delete" />}
    </Modal>
  );
}

/** Month statement: the sum of what fell on the card, or the value the person enters. */
export function DialogoFatura({
  fatura,
  moeda,
  hoje,
  onClose,
  onEditarCartao,
  onNovoGasto,
  onAbrirGasto,
  onAbrirCobranca,
}: {
  fatura: CardStatement;
  moeda: string;
  hoje: string;
  onClose: () => void;
  onEditarCartao: () => void;
  onNovoGasto: () => void;
  onAbrirGasto: (tx: Transaction) => void;
  onAbrirCobranca: (sub: Subscription) => void;
}) {
  const { t, i18n } = useTranslation();
  const atualizar = useUpdateAccount();
  const dinheiro = (c: number) => formatMoney(c / CENTAVOS, i18n.language, moeda);
  const [informado, setInformado] = useState(
    fatura.informed_cents !== null ? centsToAmountInput(fatura.informed_cents, i18n.language, moeda) : "",
  );

  const valorInformado = informado ? Math.round(parseAmountInput(informado, i18n.language, moeda) * CENTAVOS) : null;
  const salvar = (patch: { amount_cents?: number | null; paid_on?: string | null }) =>
    atualizar.mutate(
      { id: fatura.card.id, ...statementPatch(fatura.card, fatura.month, { amount_cents: valorInformado, ...patch }) },
      { onSuccess: onClose },
    );

  const sub = [
    rotuloMes(fatura.month, i18n.language),
    fatura.due_on ? t("finance.statement.due", { date: formatarDia(fatura.due_on, i18n.language) }) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Modal
      titulo={t("finance.statementDialog.title", { card: fatura.card.name })}
      sub={sub}
      onClose={onClose}
      acoes={
        <>
          <button type="button" className={styles.cancel} onClick={onEditarCartao}>
            {t("finance.cardEditor.edit")}
          </button>
          <button
            type="button"
            className={styles.cancel}
            onClick={() => salvar({ paid_on: fatura.paid_on ? null : hoje })}
          >
            {fatura.paid_on ? t("finance.pay.undo") : t("finance.statementDialog.markPaid")}
          </button>
          <button type="button" className={styles.save} disabled={atualizar.isPending} onClick={() => salvar({})}>
            {atualizar.isPending ? t("common.loading") : t("common.save")}
          </button>
        </>
      }
    >
      <div className={styles.statementTotal}>
        <strong>{dinheiro(valorInformado ?? fatura.computed_cents)}</strong>
        <span data-status={fatura.paid_on ? "paid" : "pending"}>
          {fatura.paid_on
            ? t("finance.statement.paid", { date: formatarDia(fatura.paid_on, i18n.language) })
            : t("finance.statement.open")}
        </span>
      </div>
      <Campo cheio rotulo={t("finance.statementDialog.informed")}>
        <CampoValor
          moeda={moeda}
          valor={informado}
          onChange={setInformado}
          rotulo={t("finance.statementDialog.informed")}
        />
      </Campo>
      <p className={styles.fieldHint}>
        {t("finance.statementDialog.informedHint", { amount: dinheiro(fatura.computed_cents) })}
      </p>

      <div className={styles.statementHead}>
        <strong>{t("finance.statementDialog.lines")}</strong>
        <button type="button" className={styles.tiny} onClick={onNovoGasto}>
          {t("finance.statementDialog.addSpend")}
        </button>
      </div>
      {fatura.lines.length === 0 ? (
        <p className={styles.quiet}>{t("finance.statementDialog.empty")}</p>
      ) : (
        <div className={styles.statementLines}>
          {fatura.lines.map((linha) => (
            <button
              type="button"
              key={linha.id}
              className={styles.statementLine}
              onClick={() => (linha.tx ? onAbrirGasto(linha.tx) : linha.sub && onAbrirCobranca(linha.sub))}
            >
              <span>
                <strong>
                  {linha.sub?.name ?? (linha.tx?.party || t(`finance.cat.${linha.tx?.category ?? "uncategorized"}`))}
                </strong>
                <small>
                  {[
                    linha.on ? formatarDia(linha.on, i18n.language) : t("finance.noDay"),
                    linha.kind === "charge" ? t("finance.statementDialog.recurring") : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </span>
              <span>{dinheiro(linha.amount_cents)}</span>
            </button>
          ))}
        </div>
      )}
      <p className={styles.fieldHint}>
        {t(fatura.closing_estimated ? "finance.statementDialog.windowEstimated" : "finance.statementDialog.window", {
          from: formatarDia(fatura.window.from, i18n.language),
          to: formatarDia(fatura.window.to, i18n.language),
        })}
      </p>
      {fatura.card.limit_cents && fatura.limit_used_cents !== null ? (
        <p className={styles.fieldHint}>
          {t("finance.statementDialog.limitFree", {
            free: dinheiro(Math.max(0, fatura.card.limit_cents - fatura.limit_used_cents)),
            limit: dinheiro(fatura.card.limit_cents),
          })}
        </p>
      ) : null}
      {!atualizar.isPending && <FinanceSaveError error={atualizar.error} />}
    </Modal>
  );
}
