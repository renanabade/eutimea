// src/features/now/NowPage.tsx — NOW/Agora (CONTRACTS §12): sorteia UMA atividade do pool.
// O pool é uma fonte 'picker' canônica, acha-ou-criada aqui e gerenciada por um botão na PRÓPRIA aba
// (não se cria 'picker' em Áreas). "Sortear outra" re-sorteia EXCLUINDO a atual. Estado efêmero.
// A página EXPLICA o que é (decisão 2026-07-07): porta pra quando você trava/entra em crise/pânico
// ou não sabe o que fazer — sorteia UMA coisa boa que você gosta. O Agora começa VAZIO e o estado
// vazio acolhe + convida a guardar a primeira atividade.

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSources, useCreateSource, useAddItem, useDeleteItem, type SourceWithItems } from "@/lib/sources";
import { useAuth } from "@/lib/auth";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { AppBackButton } from "@/components/AppBackButton";
import "./now.css";

interface PoolItem {
  id: string;
  title: string;
  color: string; // cor do tom/categoria (--t)
}
type Phase = "drawn" | "accepted" | "done";

function drawFrom(pool: PoolItem[], excludeId?: string): PoolItem | null {
  if (pool.length === 0) return null;
  const candidates = excludeId && pool.length > 1 ? pool.filter((i) => i.id !== excludeId) : pool;
  return candidates[Math.floor(Math.random() * candidates.length)];
}

// Chips de sugestão do vazio (Bloco D): quem abre o Agora está em paralisia — não pode encarar
// folha em branco. São SUGESTÕES DA UI (chrome i18n) que viram atividade DO USUÁRIO ao tocar
// (título congelado no idioma; NÃO é o starterPool do registro, que segue fora). Tocar uma já
// guarda e sorteia — "você só vai".
const SUGGEST_KEYS = ["water", "stretch", "outside", "music", "breathe"] as const;

// Gerenciador do pool — embutido na aba do Agora (listar / adicionar / remover atividades).
function PoolManager({ source, onClose }: { source: SourceWithItems; onClose: () => void }) {
  const { t } = useTranslation();
  const addItem = useAddItem(source.id);
  const deleteItem = useDeleteItem(source.id);
  const [draft, setDraft] = useState("");
  const items = source.items.filter((i) => !i.hidden).sort((a, b) => a.position - b.position);

  const submit = async () => {
    const title = draft.trim();
    if (!title || addItem.isPending) return;
    try {
      await addItem.mutateAsync({ title, kind: "activity" });
    } catch {
      return;
    }
    setDraft("");
  };

  return (
    <div className="now-manage">
      <div className="now-manage-head">
        <span className="now-manage-title" role="heading" aria-level={2}>
          {t("now.poolTitle")}
        </span>
        <button type="button" className="now-manage-close" onClick={onClose}>
          {t("now.manageDone")}
        </button>
      </div>
      <p className="now-manage-hint">{t("now.poolHint")}</p>
      <ul className="now-manage-list">
        {items.length === 0 && <li className="now-manage-empty">{t("now.poolEmpty")}</li>}
        {items.map((it) => (
          <li key={it.id} className="now-manage-item">
            <span className="now-manage-item-title">{it.title}</span>
            <ConfirmDelete
              triggerClassName="now-manage-del"
              label={t("now.remove")}
              onConfirm={() => deleteItem.mutate(it.id)}
            />
          </li>
        ))}
      </ul>
      <div className="now-manage-add">
        <input
          className="now-manage-input"
          value={draft}
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          placeholder={t("now.addActivity")}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit();
          }}
        />
        <button
          type="button"
          className="now-manage-add-btn"
          disabled={!draft.trim() || addItem.isPending}
          onClick={() => void submit()}
        >
          {t("common.add")}
        </button>
      </div>
    </div>
  );
}

export function NowPage() {
  const { t } = useTranslation();
  const sources = useSources();
  const createSource = useCreateSource();
  const creating = useRef<Promise<string> | null>(null);
  const [managing, setManaging] = useState(false);

  const poolSource = (sources.data ?? []).find((s) => s.type === "picker" && !s.hidden) ?? null;
  // adiciona a atividade do chip tocado ao pool (guarda no idioma do usuário, verbatim).
  const addSuggestion = useAddItem(poolSource?.id ?? "");

  // O pool canônico do Agora (não aparece em Áreas; só aqui) nasce no primeiro uso: abrir a
  // tela não grava nada na conta.
  const ensurePool = (): Promise<string> => {
    if (poolSource) return Promise.resolve(poolSource.id);
    creating.current ??= createSource
      .mutateAsync({ type: "picker", title: t("now.poolTitle"), category_ids: [] })
      .then(({ source }) => source.id)
      .finally(() => {
        creating.current = null;
      });
    return creating.current;
  };
  const startManaging = () => {
    void ensurePool().then(
      () => setManaging(true),
      () => undefined,
    );
  };
  const addSuggestionTitle = (title: string) => {
    void ensurePool().then(
      (targetSourceId) => addSuggestion.mutate({ title, kind: "activity", targetSourceId }),
      () => undefined,
    );
  };

  const pool = useMemo<PoolItem[]>(() => {
    if (!poolSource) return [];
    const color = poolSource.color || `var(--cat-${(poolSource.position % 7) + 1})`;
    return poolSource.items.filter((it) => !it.hidden).map((it) => ({ id: it.id, title: it.title, color }));
  }, [poolSource]);

  const [current, setCurrent] = useState<PoolItem | null>(null);
  const [phase, setPhase] = useState<Phase>("drawn");
  const [drawKey, setDrawKey] = useState(0);

  // Teste 20-usuários: o "em foco" ACEITO não sobrevivia ao reload — exatamente no momento de
  // crise que o Agora existe pra segurar. Persiste por conta (12h de validade) e restaura.
  const { data: me } = useAuth();
  const focusKey = `eut:now:${me?.id ?? "anon"}`;

  // primeiro sorteio quando o pool chega — restaurando o "em foco" salvo, se ainda valer
  useEffect(() => {
    if (!current && pool.length) {
      try {
        const raw = localStorage.getItem(focusKey);
        if (raw) {
          const { id, ts } = JSON.parse(raw) as { id: string; ts: number };
          const item = Date.now() - ts <= 12 * 3600_000 ? pool.find((p) => p.id === id) : undefined;
          if (item) {
            setCurrent(item);
            setPhase("accepted");
            return;
          }
          localStorage.removeItem(focusKey);
        }
      } catch {
        /* dado podre → sorteio normal */
      }
      setCurrent(drawFrom(pool));
      setPhase("drawn");
    }
  }, [pool, current, focusKey]);

  // aceitou → guarda; concluiu/re-sorteou → limpa
  useEffect(() => {
    try {
      if (phase === "accepted" && current)
        localStorage.setItem(focusKey, JSON.stringify({ id: current.id, ts: Date.now() }));
      else localStorage.removeItem(focusKey);
    } catch {
      /* sem persistência, tudo bem */
    }
  }, [phase, current, focusKey]);

  // se a atividade sorteada saiu do pool (gerenciado), re-sorteia ou limpa
  useEffect(() => {
    if (current && !pool.some((p) => p.id === current.id)) {
      // ...MENOS se a pessoa já aceitou esta: com a revalidação no foco o pool muda sozinho (eu
      // mexi no outro aparelho, meu par tirou um item), e trocar a atividade ACEITA seria o app
      // mandando fazer outra coisa no meio do que ela topou fazer. O Agora existe pra destravar
      // quem travou — ele some quieto e devolve o sorteio, nunca empurra uma tarefa nova.
      if (phase === "accepted") {
        setCurrent(null);
        setPhase("drawn");
        return;
      }
      setCurrent(pool.length ? drawFrom(pool) : null);
      setPhase("drawn");
    }
  }, [pool, current, phase]);

  const reshuffle = () => {
    // O texto trocava no mesmo frame, sem nenhum sinal de que algo aconteceu — dava pra clicar e
    // achar que o botão falhou. `drawKey` remonta o título e dispara um fade curto (CSS, ~180ms,
    // desligado em prefers-reduced-motion). É respiro perceptual, não suspense: nada de roleta
    // girando, contador de tentativas ou "quase!" — o Agora existe pra destravar, não pra viciar.
    setDrawKey((n) => n + 1);
    setCurrent(drawFrom(pool, current?.id));
    setPhase("drawn");
  };

  const tColor = current?.color ?? "var(--accent)";

  // fase 2 do fim do Editar (2026-07-25): gerenciar o pool não TROCA mais a página inteira —
  // o painel abre inline, abaixo do fluxo (disclosure), e o sorteio continua à vista.
  return (
    <>
      <section className="eut-now" style={{ ["--t" as string]: tColor } as React.CSSProperties}>
        {/* regra de tela §1: o Agora é portal (não aba) — precisa de volta explícito, o botão do
          navegador não conta. Segue o padrão .src-back (seta + rótulo do destino). */}
        <AppBackButton fallbackTo="/" className="now-back">
          <span className="now-back-arrow" aria-hidden="true">
            ←
          </span>
          {t("common.back")}
        </AppBackButton>

        {sources.isLoading ? null : !current ? (
          // Agora VAZIO (o normal no começo): o título diz pra que serve e convida a guardar a
          // primeira atividade — nunca uma tela seca de "nada aqui".
          <div className="now-content">
            <div className="now-eyebrow">{t("now.eyebrow")}</div>
            <h1 className="now-activity eut-type-section-title">{t("now.emptyTitle")}</h1>
            <p className="now-proposal">{t("now.proposal")}</p>
            <div className="now-actions">
              <button type="button" className="btn-accept" onClick={startManaging} disabled={createSource.isPending}>
                {t("now.addFirst")}
              </button>
            </div>
            {/* chips tocáveis: uma ideia vira atividade ao tocar — sem folha em branco na crise */}
            <div className="now-suggest">
              <div className="now-chips">
                {SUGGEST_KEYS.map((k) => (
                  <button
                    key={k}
                    type="button"
                    className="now-chip"
                    disabled={createSource.isPending || addSuggestion.isPending}
                    onClick={() => addSuggestionTitle(t(`now.suggest.${k}`))}
                  >
                    {t(`now.suggest.${k}`)}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : phase === "drawn" ? (
          <div className="now-content">
            <div className="now-eyebrow">{t("now.eyebrow")}</div>
            <h1 key={drawKey} className="now-activity eut-type-section-title now-activity--fresh">
              {current.title}
            </h1>
            <p className="now-hint">{t("now.hintDrawn")}</p>
            <div className="now-actions">
              <button type="button" className="btn-accept" onClick={() => setPhase("accepted")}>
                {t("now.accept")}
              </button>
              <button type="button" className="btn-ghost" onClick={reshuffle}>
                {t("now.reshuffle")}
              </button>
            </div>
          </div>
        ) : phase === "accepted" ? (
          <div className="now-content">
            <div className="now-check">✓</div>
            <div className="now-eyebrow calm">{t("now.focus")}</div>
            <h1 className="now-activity eut-type-section-title">{current.title}</h1>
            <div className="now-actions">
              <button type="button" className="btn-accept" onClick={() => setPhase("done")}>
                {t("now.complete")}
              </button>
              <button type="button" className="btn-text" onClick={reshuffle}>
                {t("now.reshuffleAgain")}
              </button>
            </div>
          </div>
        ) : (
          <div className="now-content">
            <div className="now-eyebrow calm">{t("now.done")}</div>
            <h1 className="now-activity eut-type-section-title">{t("now.doneTitle")}</h1>
            <div className="now-actions">
              <button type="button" className="btn-accept" onClick={reshuffle}>
                {t("now.next")}
              </button>
            </div>
          </div>
        )}

        {!sources.isLoading && current && !managing && (
          <button type="button" className="now-manage-link" onClick={() => setManaging(true)}>
            <svg className="now-manage-icon" viewBox="0 0 20 20" aria-hidden="true">
              <path d="M3 5h14M3 10h14M3 15h14" />
              <circle cx="7" cy="5" r="1.5" />
              <circle cx="13" cy="10" r="1.5" />
              <circle cx="8" cy="15" r="1.5" />
            </svg>
            {t("now.manage")}
          </button>
        )}
        {managing && poolSource && (
          <div className="now-manage-inline">
            <PoolManager source={poolSource} onClose={() => setManaging(false)} />
          </div>
        )}
      </section>
    </>
  );
}
