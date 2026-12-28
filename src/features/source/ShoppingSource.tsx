import "@/components/DoneItem.css";
// ShoppingSource: apresentação da fonte; operações continuam nos hooks compartilhados.
import type { SourceItem } from "@shared/types";
import { useTranslation } from "react-i18next";
import { useState, useRef, useEffect } from "react";
import { shoppingPreco, shoppingQtde, shoppingTotal, shoppingTotalWhere, shoppingLineTotal } from "@shared/shopping";
import { parsePrice, parseQty, formatMoney } from "@/lib/money";
import type { SourceWithItems } from "@/lib/sources";
import { useAddItem, useUpdateItem, useDeleteItem, useDeleteItems } from "@/lib/sources";
import { useAuth } from "@/lib/auth";
import { useDoneKeys, useToggleCompletion } from "@/lib/completion";
import { useWhoMarked } from "@/lib/whoMarked";
import { sourceKey } from "@shared/keys";
import { DelInline } from "./SourceItemControls";
import styles from "./dailySources.module.css";
import { PenGlyph } from "@/components/PenGlyph";

function priceToInput(n: number): string {
  return String(n).replace(".", ",");
}

function ShoppingEditRow({
  item,
  onSave,
  onDelete,
  onMove,
  onDone,
  isFirst,
  isLast,
}: {
  item: SourceItem;
  onSave: (title: string, preco: number, qtde: number) => Promise<void>;
  onDone: () => void;
  onDelete: () => void | Promise<unknown>;
  onMove: (dir: -1 | 1) => void;
  isFirst: boolean;
  isLast: boolean;
}) {
  const { t } = useTranslation();
  const [title, setTitle] = useState(item.title);
  const [price, setPrice] = useState(priceToInput(shoppingPreco(item)));
  const [qty, setQty] = useState(String(shoppingQtde(item)));
  type Values = { title: string; preco: number; qtde: number };
  const same = (a: Values, b: Values) => a.title === b.title && a.preco === b.preco && a.qtde === b.qtde;
  // External values are observed independently of requested writes. An old render/ack
  // must never replace the next field's draft.
  const external = useRef({ title: item.title, preco: shoppingPreco(item), qtde: shoppingQtde(item) });
  const saved = useRef(external.current);
  const awaitingProps = useRef<Values | null>(null);
  const dirty = useRef(false);
  const draft = useRef({ title, price, qty });
  draft.current = { title, price, qty };
  const queued = useRef<{ values: Values; draft: typeof draft.current } | null>(null);
  const running = useRef<Promise<boolean> | null>(null);

  const extPrice = shoppingPreco(item),
    extQty = shoppingQtde(item);
  useEffect(() => {
    const ext = { title: item.title, preco: extPrice, qtde: extQty };
    external.current = ext;
    if (awaitingProps.current && same(ext, awaitingProps.current)) awaitingProps.current = null;
    if (dirty.current || running.current || awaitingProps.current) return;
    saved.current = ext;
    setTitle(ext.title);
    setPrice(priceToInput(ext.preco));
    setQty(String(ext.qtde));
  }, [item.title, extPrice, extQty]);

  const commit = (): Promise<boolean> => {
    const ti = title.trim(),
      pr = parsePrice(price),
      qt = parseQty(qty);
    const normalized = { title, price: priceToInput(pr), qty: String(qt) };
    draft.current = normalized;
    setPrice(normalized.price);
    setQty(normalized.qty);
    if (!ti) {
      setTitle(item.title);
      return running.current ?? Promise.resolve(true);
    }
    const values = { title: ti, preco: pr, qtde: qt };
    if (!running.current && same(values, saved.current)) {
      dirty.current = false;
      return Promise.resolve(true);
    }
    queued.current = { values, draft: normalized };
    if (running.current) return running.current;
    // One write at a time prevents late responses from writing older full forms last.
    // Coalesce subsequent blurs, preserving the latest complete revision.
    running.current = (async () => {
      while (queued.current) {
        const request = queued.current;
        queued.current = null;
        if (same(request.values, saved.current)) continue;
        awaitingProps.current = request.values;
        try {
          await onSave(request.values.title, request.values.preco, request.values.qtde);
        } catch {
          // Do not replay a queued revision over a failure/conflict. The runtime owns
          // error feedback; text remains available for an explicit next blur/Done.
          queued.current = null;
          dirty.current = true;
          return false;
        }
        saved.current = request.values;
        if (same(external.current, request.values)) awaitingProps.current = null;
        const current = draft.current;
        if (
          current.title === request.draft.title &&
          current.price === request.draft.price &&
          current.qty === request.draft.qty
        )
          dirty.current = false;
      }
      return true;
    })().finally(() => {
      running.current = null;
    });
    return running.current;
  };

  const finish = async () => {
    if ((await commit()) && !dirty.current) onDone();
  };

  return (
    <>
      <div className="src-shop-edit">
        <div className="src-shop-edit-top">
          <input
            className="src-shop-name-input"
            aria-label={t("source.shopping.namePh")}
            value={title}
            placeholder={t("source.shopping.namePh")}
            onChange={(e) => {
              dirty.current = true;
              setTitle(e.target.value);
            }}
            onBlur={() => void commit()}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
          />
          <span className="src-shop-reorder">
            <button
              type="button"
              className="src-shop-move"
              disabled={isFirst}
              aria-label={t("source.shopping.moveUp")}
              onClick={() => onMove(-1)}
            >
              ↑
            </button>
            <button
              type="button"
              className="src-shop-move"
              disabled={isLast}
              aria-label={t("source.shopping.moveDown")}
              onClick={() => onMove(1)}
            >
              ↓
            </button>
          </span>
          <DelInline onDelete={onDelete} />
        </div>
        <div className="src-shop-edit-fields">
          <label className="src-shop-field">
            <span className="src-shop-field-label">{t("source.shopping.qty")}</span>
            <input
              className="src-shop-num"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={qty}
              onChange={(e) => {
                dirty.current = true;
                setQty(e.target.value);
              }}
              onBlur={() => void commit()}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
            />
          </label>
          <label className="src-shop-field">
            <span className="src-shop-field-label">{t("source.shopping.price")}</span>
            <input
              className="src-shop-num"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={price}
              onChange={(e) => {
                dirty.current = true;
                setPrice(e.target.value);
              }}
              onBlur={() => void commit()}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
            />
          </label>
        </div>
      </div>
      <button type="button" className="src-shop-editdone" onClick={() => void finish()}>
        {t("common.done")}
      </button>
    </>
  );
}

function ShoppingCompose({ source }: { source: SourceWithItems }) {
  const { t, i18n } = useTranslation();
  const addItem = useAddItem(source.id);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [price, setPrice] = useState("");
  const [qty, setQty] = useState("1");
  // quantidade e preço começam abertos: a linha não inventa R$ 0,00, e dá para recolher
  // enquanto a composição está aberta. A escolha persiste de um item para o próximo.
  const [showDetail, setShowDetail] = useState(true);
  const nameRef = useRef<HTMLInputElement>(null);

  const submit = async () => {
    const ti = title.trim();
    if (!ti || addItem.isPending) return;
    try {
      await addItem.mutateAsync({
        title: ti,
        kind: "item",
        payload: { preco: parsePrice(price), qtde: parseQty(qty) },
      });
    } catch {
      // O runtime já expõe a falha de sincronização. O compositor permanece aberto e intacto.
      return;
    }
    // só o NOME se esvazia: quem está orçando costuma repetir a quantidade item a item, e
    // zerá-la a cada adição faria a pessoa redigitar "2" doze vezes seguidas
    setTitle("");
    setPrice("");
    setTimeout(() => nameRef.current?.focus(), 30); // encadeia: adicionar vários itens em sequência
  };

  if (!open) {
    return (
      <button
        type="button"
        className="src-shop-addtoggle"
        onClick={() => {
          setOpen(true);
          setTimeout(() => nameRef.current?.focus(), 30);
        }}
      >
        + {title.trim() ? t("source.shopping.resumeDraft", "Continuar item") : t("source.shopping.addItem")}
      </button>
    );
  }

  return (
    <div className="src-shop-compose">
      {/* Uma lista de compras é escrita EM PÉ, no corredor do mercado, com pressa — e antes disso,
          em casa, no impulso de "acabou o café". Pedir nome + quantidade + preço de uma vez cobra
          três decisões por item; AnyList e Bring! pedem só o nome, e é por isso que são rápidos.
          Aqui o nome basta: Enter adiciona e já deixa pronto pro próximo. Quantidade e preço
          continuam existindo, atrás de um toggle, pra quem está fazendo orçamento. */}
      <div className="src-shop-compose-row">
        <input
          ref={nameRef}
          className="src-shop-name-input"
          aria-label={t("source.shopping.namePh")}
          value={title}
          disabled={addItem.isPending}
          placeholder={t("source.shopping.namePh")}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit();
            if (e.key === "Escape") setOpen(false);
          }}
        />
        <button
          type="button"
          className="src-shop-add"
          disabled={!title.trim() || addItem.isPending}
          onClick={() => void submit()}
        >
          {t("common.add")}
        </button>
        <button type="button" className={styles.cancel} disabled={addItem.isPending} onClick={() => setOpen(false)}>
          {t("common.cancel")}
        </button>
      </div>
      <button
        type="button"
        className="src-shop-more"
        aria-expanded={showDetail}
        onClick={() => setShowDetail((v) => !v)}
      >
        {t("source.shopping.detailToggle")}
      </button>
      {showDetail && (
        <div className="src-shop-compose-row">
          <label className="src-shop-field">
            <span className="src-shop-field-label">{t("source.shopping.qty")}</span>
            <input
              className="src-shop-num"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              disabled={addItem.isPending}
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submit();
              }}
            />
          </label>
          <label className="src-shop-field">
            <span className="src-shop-field-label">{t("source.shopping.price")}</span>
            <input
              className="src-shop-num"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              disabled={addItem.isPending}
              value={price}
              placeholder={(0).toLocaleString(i18n.language, { minimumFractionDigits: 2 })}
              onChange={(e) => setPrice(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submit();
              }}
            />
          </label>
        </div>
      )}
      {addItem.isError && (
        <p className={styles.error} role="alert">
          {t("quickAdd.failed")}
        </p>
      )}
    </div>
  );
}

export function ShoppingSource({ source }: { source: SourceWithItems }) {
  // fase 2 do fim do Editar: edita-se UMA linha por vez (✎ na própria linha), sem modo global
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const { t, i18n } = useTranslation();
  const { data: user } = useAuth();
  const doneKeys = useDoneKeys(""); // identity: chaves estáveis por item
  const toggle = useToggleCompletion("");
  const updateItem = useUpdateItem(source.id);
  const deleteItem = useDeleteItem(source.id);
  const deleteItems = useDeleteItems(source.id);
  const whoMarked = useWhoMarked(source, "");
  const color = source.color ?? "var(--accent)";
  const [confirmDelete, setConfirmDelete] = useState(false);

  const items = source.items.filter((i) => !i.hidden).sort((a, b) => a.position - b.position);
  const keyOf = (it: SourceItem) => sourceKey(source.id, it.id, it.id);
  const inCart = (it: SourceItem) => doneKeys.data?.has(keyOf(it)) ?? false;

  const total = shoppingTotal(items);
  const cartItems = items.filter(inCart);
  const cartTotal = shoppingTotalWhere(items, inCart);
  const money = (v: number) => formatMoney(v, i18n.language, user?.currency);

  const move = (idx: number, dir: -1 | 1) => {
    const j = idx + dir;
    if (j < 0 || j >= items.length) return;
    const a = items[idx]!,
      b = items[j]!;
    updateItem.mutate({ itemId: a.id, position: b.position });
    updateItem.mutate({ itemId: b.id, position: a.position });
  };

  // NÃO-destrutivo: "desmarcar" tira todos do carrinho reusando a MESMA lista (zera o in-cart via
  // completion_log — nada é apagado). Antes, "Tirar do carrinho" APAGAVA os itens (auditoria #3).
  const uncheckCart = () => cartItems.forEach((it) => toggle.mutate({ source_key: keyOf(it), done: false }));
  // Destrutivo e EXPLÍCITO (atrás de confirmação em 2 toques + classe .danger): apaga de vez.
  const deleteAll = () => {
    deleteItems.mutate(items.map((i) => i.id));
    setConfirmDelete(false);
  };
  const deleteCart = () => {
    deleteItems.mutate(cartItems.map((i) => i.id));
    setConfirmDelete(false);
  };

  return (
    <div className={`src-shop ${styles.shopping}`}>
      {items.length === 0 && <p className="src-empty">{t("source.shopping.empty")}</p>}

      <div className="src-shop-list">
        {items.map((it, idx) =>
          editingRowId === it.id ? (
            <div key={it.id} className="src-shop-editwrap">
              <ShoppingEditRow
                item={it}
                isFirst={idx === 0}
                isLast={idx === items.length - 1}
                onSave={async (title, preco, qtde) => {
                  await updateItem.mutateAsync({ itemId: it.id, title, payload: { preco, qtde } });
                }}
                onDone={() => setEditingRowId(null)}
                onDelete={async () => {
                  await deleteItem.mutateAsync(it.id);
                  setEditingRowId(null);
                }}
                onMove={(dir) => move(idx, dir)}
              />
            </div>
          ) : (
            <label key={it.id} className="src-shop-item eut-item" data-incart={inCart(it) ? "1" : "0"}>
              <input
                type="checkbox"
                className="eut-check-input"
                checked={inCart(it)}
                aria-label={it.title}
                onChange={() => toggle.mutate({ source_key: keyOf(it), done: !inCart(it) })}
              />
              <span className="src-shop-check" aria-hidden="true" style={{ color }}>
                <span className="src-shop-mark">✓</span>
              </span>
              <span className="src-shop-body">
                <span className="src-shop-name">{it.title}</span>
                <span className="src-shop-metaline">
                  {shoppingPreco(it) > 0
                    ? `${shoppingQtde(it)} × ${money(shoppingPreco(it))}`
                    : shoppingQtde(it) > 1
                      ? String(shoppingQtde(it))
                      : null}
                  {(() => {
                    const by = whoMarked(keyOf(it));
                    return by ? <span className="eut-mark-by"> · {by}</span> : null;
                  })()}
                </span>
              </span>
              {shoppingPreco(it) > 0 && <span className="src-shop-line">{money(shoppingLineTotal(it))}</span>}
              {/* ✎ da linha: edita ESTA linha ali mesmo (nome, qtde, preço, ordem) — sem modo */}
              <button
                type="button"
                className="src-item-edit src-shop-rowedit"
                aria-label={t("source.editItem")}
                title={t("source.editItem")}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setEditingRowId(it.id);
                }}
              >
                <PenGlyph size={16} />
              </button>
            </label>
          ),
        )}
      </div>

      <ShoppingCompose source={source} />
      {(updateItem.isError || deleteItem.isError || deleteItems.isError || toggle.isError) && (
        <p className={styles.error} role="alert">
          {t("source.changeError", "Não foi possível concluir a alteração. Tente novamente.")}
        </p>
      )}

      {items.length > 0 && (
        <div className="src-shop-footer">
          {items.some((it) => shoppingPreco(it) > 0) && (
            <div className="src-shop-totals">
              {cartItems.length > 0 && cartItems.length < items.length && (
                <div className="src-shop-subtotal">
                  <span>{t("source.shopping.remainingLabel", { count: items.length - cartItems.length })}</span>
                  <span>{money(total - cartTotal)}</span>
                </div>
              )}
              {cartItems.length > 0 && (
                <div className="src-shop-subtotal">
                  <span>{t("source.shopping.inCartLabel", { count: cartItems.length })}</span>
                  <span>{money(cartTotal)}</span>
                </div>
              )}
              <div className="src-shop-total">
                <span className="src-shop-total-label">{t("source.shopping.total")}</span>
                <span className="src-shop-total-value" style={{ color }}>
                  {money(total)}
                </span>
              </div>
            </div>
          )}

          <div className="src-shop-actions">
            {/* Não-destrutivo, primário: desmarca todos e reusa a lista (nada some). */}
            {cartItems.length > 0 && (
              <button type="button" className="src-shop-uncheck" onClick={uncheckCart}>
                {t("source.shopping.uncheckCart", { count: cartItems.length })}
              </button>
            )}

            {/* Apagar de vez: EXPLÍCITO, vermelho de perigo, confirmação inline (2 toques). */}
            {confirmDelete ? (
              <div className="src-shop-clear-confirm">
                <span className="src-shop-clear-q">{t("source.shopping.deleteWhich")}</span>
                <div className="src-shop-clear-opts">
                  {cartItems.length > 0 && (
                    <button type="button" className="src-shop-clear-btn danger" onClick={deleteCart}>
                      {t("source.shopping.deleteCart", { count: cartItems.length })}
                    </button>
                  )}
                  <button type="button" className="src-shop-clear-btn danger" onClick={deleteAll}>
                    {t("source.shopping.deleteAll")}
                  </button>
                  <button type="button" className="src-shop-clear-btn" onClick={() => setConfirmDelete(false)}>
                    {t("areas.cancel")}
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="src-shop-clear danger" onClick={() => setConfirmDelete(true)}>
                {t("source.shopping.deleteItems")}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
