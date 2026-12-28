import { useRef, useEffect, useLayoutEffect, useState } from "react";
import type { Book } from "@shared/finance/contracts";
import { useTranslation } from "react-i18next";
import styles from "./finance.module.css";

function useFinanceMenu(aberto: boolean, fechar: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!aberto) return;
    const place = () => {
      const trigger = ref.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
      if (!trigger) return;
      const bottomSpace = window.matchMedia("(max-width: 40rem)").matches ? 80 : 16;
      const height = Math.max(44, window.innerHeight - trigger.getBoundingClientRect().bottom - bottomSpace);
      ref.current?.style.setProperty("--finance-menu-max-height", `${height}px`);
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [aberto]);
  useEffect(() => {
    if (!aberto) return;
    const clique = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) fechar();
    };
    const tecla = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      ref.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.focus();
      fechar();
    };
    document.addEventListener("mousedown", clique);
    document.addEventListener("keydown", tecla);
    return () => {
      document.removeEventListener("mousedown", clique);
      document.removeEventListener("keydown", tecla);
    };
  }, [aberto, fechar]);
  const escolher = (acao: () => void) => {
    // The item will be unmounted. The dialog must capture the permanent button as focus return.
    ref.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.focus();
    fechar();
    acao();
  };
  return { ref, escolher };
}

export function MenuLivros({
  livros,
  atual,
  rotulo,
  resumo,
  onEscolher,
  onNovo,
  onEditar,
}: {
  livros: Book[];
  atual: Book;
  rotulo: (b: Book) => string;
  resumo: string;
  onEscolher: (id: string | null) => void;
  onNovo: () => void;
  onEditar: () => void;
}) {
  const { t } = useTranslation();
  const [aberto, setAberto] = useState(false);
  const { ref, escolher } = useFinanceMenu(aberto, () => setAberto(false));

  return (
    <div className={styles.bookSwitch} ref={ref}>
      <button
        type="button"
        className={styles.switchButton}
        aria-haspopup="menu"
        aria-expanded={aberto}
        onClick={() => setAberto((v) => !v)}
      >
        <span>
          <strong>{rotulo(atual)}</strong>
          <small>{resumo}</small>
        </span>
        <span aria-hidden="true">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </span>
      </button>
      {aberto && (
        <div className={styles.menu} role="menu">
          {livros.map((b) => (
            <button
              key={b.id}
              type="button"
              role="menuitemradio"
              aria-checked={b.id === atual.id}
              className={styles.menuItem}
              data-active={b.id === atual.id ? "1" : "0"}
              onClick={() => escolher(() => onEscolher(b.is_default ? null : b.id))}
            >
              <strong>{rotulo(b)}</strong>
              <small>{b.currency}</small>
            </button>
          ))}
          <div className={styles.menuSeparator} />
          <button type="button" role="menuitem" className={styles.menuItem} onClick={() => escolher(onEditar)}>
            <strong>{t("finance.book.edit")}</strong>
            <small>{t("finance.book.editHint")}</small>
          </button>
          <button type="button" role="menuitem" className={styles.menuItem} onClick={() => escolher(onNovo)}>
            <strong>{t("finance.book.new")}</strong>
            <small>{t("finance.book.newHint")}</small>
          </button>
        </div>
      )}
    </div>
  );
}

export function MenuAdicionar({
  onGasto,
  onRecorrente,
  onConta,
  onCartao,
  onEntrada,
}: {
  onGasto: () => void;
  onRecorrente: () => void;
  onConta: () => void;
  onCartao: () => void;
  onEntrada: () => void;
}) {
  const { t } = useTranslation();
  const [aberto, setAberto] = useState(false);
  const { ref, escolher } = useFinanceMenu(aberto, () => setAberto(false));
  const itens: [string, () => void][] = [
    ["spend", onGasto],
    ["recurring", onRecorrente],
    ["bill", onConta],
    ["card", onCartao],
    ["income", onEntrada],
  ];

  return (
    <div className={styles.addWrap} ref={ref}>
      <button
        type="button"
        className={styles.add}
        aria-haspopup="menu"
        aria-expanded={aberto}
        onClick={() => setAberto((v) => !v)}
      >
        {t("finance.add.label")}
      </button>
      {aberto && (
        <div className={`${styles.menu} ${styles.right}`} role="menu">
          {itens.map(([chave, acao]) => (
            <button
              key={chave}
              type="button"
              role="menuitem"
              className={styles.menuItem}
              onClick={() => escolher(acao)}
            >
              <strong>{t(`finance.add.${chave}`)}</strong>
              <small>{t(`finance.add.${chave}Hint`)}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
