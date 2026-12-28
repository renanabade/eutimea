// src/features/cycle/CycleView.tsx — fonte `cycle`: rotina que cicla em N semanas (padrão 4).
//
// H3 — a Casa deixou de ser PLANILHA. Antes: N semanas empilhadas × 7 dias, cada dia repetindo
// suas tarefas como tags (uma "Cozinha · Diária" aparecia 28×). Agora, espelhando a MATRIZ do
// Ritmo (Bloco H2): UMA semana por vez, uma LINHA por tarefa × 7 dias — o recorrente é desenhado
// uma vez só (diária = 1 linha com 7 células, não 7 tags). A semana atual é o lar (destaque); um
// navegador anda pelas semanas do ciclo. Passado e hoje são retro-marcáveis (o fluxo do não-feito);
// o futuro é prévia inerte (não se pré-risca uma faxina que ainda não aconteceu). A marca é por
// data (source_key do motor) → espelho perfeito do Hoje e persistência por dia.

import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { getItemsForDate, cycleOfDate, cycleWeeksOf, CYCLE_EPOCH } from "@shared/engines";
import type { SourceItem } from "@shared/types";
import { useAddItem, useDeleteItem, useUpdateItem, useUpdateSource, type SourceWithItems } from "@/lib/sources";
import { useDoneKeys, useToggleCompletion } from "@/lib/completion";
import { useMarkAuthor } from "@/lib/whoMarked";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { SourceEmpty } from "@/components/SourceEmpty";
import { addDays, mondayOf, sameDay, fmtDM } from "@/lib/dates";
import { useToday } from "@/lib/useToday";
import { PenGlyph } from "@/components/PenGlyph";
import "./cycle.css";

const FREQS = ["diaria", "semanal", "quinzenal", "mensal"] as const;
const DOWS = [1, 2, 3, 4, 5, 6, 0]; // segunda → domingo

// #15: sabores da Rotina — o MESMO motor cycle, re-tematizado. Casa é o default sugerido, não o
// único (pesquisa: BasicBeauty/Tody/skincare provam "um motor, vários sabores"). Cada pílula
// nomeia + colore a fonte; NÃO semeia itens (a rotina de um estranho vazaria pro Hoje — Bloco D).
const CYCLE_FLAVORS = [
  { id: "casa", color: "var(--cat-2)" },
  { id: "autocuidado", color: "var(--cat-4)" },
  { id: "beleza", color: "var(--cat-6)" },
  { id: "pets", color: "var(--cat-3)" },
] as const;

/** Atalho de tematização no vazio: um clique nomeia + colore + marca o sabor (config.flavor).
 *  Vive só no empty-state (fonte recém-criada como "Rotina"); depois some, e renomear/recolorir
 *  segue no Editar. */
function CycleFlavors({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  const updateSource = useUpdateSource();
  const current = typeof source.config.flavor === "string" ? source.config.flavor : "";
  const pick = (f: (typeof CYCLE_FLAVORS)[number]) =>
    updateSource.mutate({
      id: source.id,
      title: t(`cycle.flavor.${f.id}`),
      color: f.color,
      config: { ...source.config, flavor: f.id },
    });
  return (
    <div className="cyc-flavors">
      <span className="cyc-flavors-lbl">{t("cycle.flavorLabel")}</span>
      <div className="cyc-flavors-row">
        {CYCLE_FLAVORS.map((f) => (
          <button
            key={f.id}
            type="button"
            className="cyc-flavor-opt"
            data-on={current === f.id ? "1" : "0"}
            style={{ "--flavor-accent": f.color } as CSSProperties}
            onClick={() => pick(f)}
          >
            {t(`cycle.flavor.${f.id}`)}
          </button>
        ))}
      </div>
    </div>
  );
}
const WEEK_MIN = 1;
// seletor de N semanas do ciclo (auditoria T13/#27: antes travado em 4, depois em 6).
// 6 matava ciclos domésticos mais longos — filtro de ar, cuidados sazonais, rodízios do casal.
// 13 semanas (~1 trimestre) cobre esse desenho; intervalos automáticos seguem sua própria linha
// do tempo e não mudam só porque o ciclo ficou maior.
const WEEK_MAX = 13;

const freqOf = (it?: SourceItem) => {
  const f = it?.payload.freq;
  return typeof f === "string" && (FREQS as readonly string[]).includes(f) ? f : "semanal";
};

type RepeatMode = "weekly" | "biweekly" | "fourWeekly" | "specific";

const repeatModeOf = (it: SourceItem, weeks: number): RepeatMode => {
  if (cycleWeeksOf(it.payload.cycle, weeks).length > 0) return "specific";
  const freq = freqOf(it);
  if (freq === "quinzenal") return "biweekly";
  if (freq === "mensal") return "fourWeekly";
  return "weekly";
};

const freqForRepeat = (repeat: RepeatMode, allDays: boolean): string => {
  if (repeat === "biweekly") return "quinzenal";
  if (repeat === "fourWeekly") return "mensal";
  return allDays ? "diaria" : "semanal";
};

const cadenceKeyOf = (it: SourceItem, weeks: number): string =>
  cycleWeeksOf(it.payload.cycle, weeks).length > 0 ? "especifica" : freqOf(it);

/** Dias de uma tarefa. Lista = os dias; escalar = legado; vazio = todo dia (regra de `hitsDow`). */
const dowsOf = (it: SourceItem): number[] => {
  const d = it.payload.dow;
  if (d == null || d === "") return [];
  return (Array.isArray(d) ? d : [d]).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
};

/** Ordena por dia mais cedo da semana (seg→dom). "Todo dia" vem primeiro. */
const dowRank = (it: SourceItem): number => {
  const ds = dowsOf(it);
  if (ds.length === 0) return -1;
  return Math.min(...ds.map((d) => (d + 6) % 7));
};

type TFn = (k: string, o?: Record<string, unknown>) => string;

/** "Seg·Qua·Sex" — ou "todo dia" quando nenhum dia foi aceso. */
const daysLabel = (t: TFn, it: SourceItem): string => {
  if (freqOf(it) === "diaria") return t("cycle.everyDay");
  const ds = dowsOf(it);
  if (ds.length === 0) return t("cycle.everyDay");
  return DOWS.filter((d) => ds.includes(d))
    .map((d) => t(`calendar.weekdayShort.${d}`))
    .join("·");
};

/**
 * Chips de dia — a MESMA linguagem do Ritmo (`src-wl-day-chip` em SourcePage), e agora a mesma
 * capacidade: acender vários. Era um `<select>` de UM dia, e foi por isso que o Ryan levou as
 * tarefas de casa pro Ritmo. Nenhum aceso = todo dia.
 */
function DayChips({
  days,
  onToggle,
  onClear,
  t,
}: {
  days: Set<number>;
  onToggle: (d: number) => void;
  onClear: () => void;
  t: TFn;
}) {
  return (
    <div className="cyc-days-wrap">
      <button type="button" className="cyc-day-all" aria-pressed={days.size === 0} onClick={onClear}>
        {t("cycle.everyDay")}
      </button>
      <div className="cyc-days" role="group" aria-label={t("cycle.fieldDays")}>
        {DOWS.map((d) => (
          <button key={d} type="button" className="cyc-day-chip" aria-pressed={days.has(d)} onClick={() => onToggle(d)}>
            {t(`calendar.weekdayShort.${d}`)}
          </button>
        ))}
      </div>
    </div>
  );
}

const toggleIn = (set: Set<number>, d: number) => {
  const next = new Set(set);
  if (next.has(d)) next.delete(d);
  else next.add(d);
  return next;
};

const selectedDaysLabel = (t: TFn, days: Set<number>): string =>
  days.size === 0
    ? t("cycle.everyDay")
    : DOWS.filter((d) => days.has(d))
        .map((d) => t(`calendar.weekdayShort.${d}`))
        .join(" · ");

const repeatLabel = (t: TFn, repeat: RepeatMode, selectedWeeks: Set<number>): string => {
  if (repeat === "specific") {
    const list = [...selectedWeeks].sort((a, b) => a - b).join(" · ");
    return list ? t("cycle.onWeeks", { weeks: list }) : t("cycle.pickWeekHint");
  }
  if (repeat === "biweekly") return t("cycle.autoEvery", { count: 2 });
  if (repeat === "fourWeekly") return t("cycle.autoEvery", { count: 4 });
  return t("cycle.everyWeek");
};

function RepeatControls({
  days,
  setDays,
  repeat,
  setRepeat,
  selectedWeeks,
  setSelectedWeeks,
  weeks,
  t,
}: {
  days: Set<number>;
  setDays: (value: Set<number>) => void;
  repeat: RepeatMode;
  setRepeat: (value: RepeatMode) => void;
  selectedWeeks: Set<number>;
  setSelectedWeeks: (value: Set<number>) => void;
  weeks: number;
  t: TFn;
}) {
  const repeatOptions: Array<{ value: RepeatMode; label: string }> = [
    { value: "weekly", label: t("cycle.everyWeek") },
    { value: "biweekly", label: t("cycle.autoEvery", { count: 2 }) },
    { value: "fourWeekly", label: t("cycle.autoEvery", { count: 4 }) },
    { value: "specific", label: t("cycle.specificWeeks") },
  ];
  return (
    <>
      <div className="cyc-field-group">
        <span className="cyc-field-label">{t("cycle.fieldDays")}</span>
        <DayChips days={days} onToggle={(d) => setDays(toggleIn(days, d))} onClear={() => setDays(new Set())} t={t} />
      </div>
      <div className="cyc-field-group">
        <span className="cyc-field-label">{t("cycle.fieldWhen")}</span>
        <div className="cyc-repeat-options" role="radiogroup" aria-label={t("cycle.fieldWhen")}>
          {repeatOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              className="cyc-repeat-option"
              role="radio"
              aria-checked={repeat === option.value}
              onClick={() => setRepeat(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
      {repeat === "specific" && (
        <div className="cyc-specific-weeks">
          <span className="cyc-field-label">{t("cycle.specificWeeks")}</span>
          <div className="cyc-weeks-seg" role="group" aria-label={t("cycle.specificWeeks")}>
            {Array.from({ length: weeks }, (_, i) => i + 1).map((n) => (
              <button
                key={n}
                type="button"
                className="cyc-weeks-opt"
                aria-pressed={selectedWeeks.has(n)}
                data-selected={selectedWeeks.has(n) ? "1" : "0"}
                onClick={() => setSelectedWeeks(toggleIn(selectedWeeks, n))}
              >
                {n}
              </button>
            ))}
          </div>
          {selectedWeeks.size === 0 && <span className="cyc-specific-hint">{t("cycle.pickWeekHint")}</span>}
        </div>
      )}
      <p className="cyc-add-summary">
        {t("cycle.repeatSummary", { days: selectedDaysLabel(t, days), cadence: repeatLabel(t, repeat, selectedWeeks) })}
      </p>
    </>
  );
}

/** Rótulo relativo da semana à de hoje: passada / esta / próxima / N atrás / em N. */
function weekRel(t: TFn, diff: number): string {
  if (diff === 0) return t("cycle.relThis");
  if (diff === -1) return t("cycle.relLast");
  if (diff === 1) return t("cycle.relNext");
  if (diff < 0) return t("cycle.relAgo", { n: -diff });
  return t("cycle.relIn", { n: diff });
}

export function CycleView({ source }: { source: SourceWithItems }) {
  const { t, i18n } = useTranslation();
  const { data: doneKeys } = useDoneKeys("");
  const toggle = useToggleCompletion("");
  // FC1: fonte compartilhada mostra QUEM marcou — ✓ é meu; inicial no círculo é do outro membro
  const markAuthor = useMarkAuthor(source, "");

  const weeks = Math.max(1, Number(source.config.cycle_weeks ?? 4));
  const epoch = typeof source.config.epoch === "string" ? source.config.epoch : CYCLE_EPOCH;

  const today = useToday();
  const baseMon = mondayOf(today);

  // Navegação do ciclo: 0 = ESTA semana (o lar). Passado (retro-marcável) até um ciclo atrás;
  // futuro (prévia) até fechar o ciclo à frente — além disso a semana se repete (é um ciclo).
  const [weekOffset, setWeekOffset] = useState(0);
  // linha-fantasma "+ tarefa" (uso comum) — abre o form de adicionar
  const [adding, setAdding] = useState(false);
  // fase 2 do fim do Editar (2026-07-25): o gerenciador (N semanas + lista) é DISCLOSURE quieta
  const [manage, setManage] = useState(false);
  const minOffset = -weeks;
  const maxOffset = weeks - 1;
  const offset = Math.min(maxOffset, Math.max(minOffset, weekOffset));

  const wMon = useMemo(() => addDays(baseMon, offset * 7), [baseMon, offset]);
  const wSun = addDays(wMon, 6);
  const cyc = cycleOfDate(wMon, epoch, weeks);

  // A semana em foco, montada pelo MOTOR: cada dia com suas linhas (source_key pronta).
  const days = useMemo(
    () =>
      DOWS.map((_, dd) => {
        const date = addDays(wMon, dd);
        return { date, dow: date.getDay(), lines: getItemsForDate(source, source.items, date) };
      }),
    [wMon, source],
  );

  // UMA linha por tarefa que CAI nesta semana (posição = ordem do motor). As que não caem aqui
  // (ex.: a mensal fora da semana 1) COLAPSAM — nada de linha vazia nem repetição (T13).
  const rows = useMemo(
    () =>
      source.items
        .filter((i) => !i.hidden)
        .filter((it) => days.some((d) => d.lines.some((l) => l.item_id === it.id)))
        .sort((a, b) => a.position - b.position),
    [source.items, days],
  );

  const hasAny = source.items.some((i) => !i.hidden);

  // Vazia (nasce assim, Bloco D): a rotina de um apê específico saiu. Empty-state que ENSINA e
  // monta o ciclo ali mesmo (o CTA abre o gerenciador). DEPOIS de todos os hooks (ordem estável).
  if (!hasAny && !manage) {
    return (
      <div className="cyc">
        <SourceEmpty title={t("cycle.emptyTitle")} ctaLabel={t("cycle.emptyCta")} onCta={() => setManage(true)} />
        {/* #15: a Rotina é UM motor; "começar como" tematiza (Casa é só o default sugerido). Um
            clique nomeia + colore a fonte — depois é só montar o ciclo. Sem semear nada. */}
        <CycleFlavors source={source} />
      </div>
    );
  }

  const isCurrent = offset === 0;

  // Agrupa as tarefas da semana por CADÊNCIA (ordem fixa) → bandas coloridas na matriz.
  const FREQ_ORDER = ["diaria", "semanal", "quinzenal", "mensal", "especifica"] as const;
  const bands = FREQ_ORDER.map((f) => ({
    freq: f as string,
    items: rows.filter((it) => cadenceKeyOf(it, weeks) === f),
  })).filter((band) => band.items.length > 0);

  return (
    <div className="cyc">
      <div className="cyc-toolbar">
        <button
          type="button"
          className="cyc-add-ghost"
          aria-expanded={adding}
          onClick={() => {
            setAdding((v) => !v);
            setManage(false);
          }}
        >
          <span aria-hidden="true">+</span>
          {t("cycle.add")}
        </button>
        <button
          type="button"
          className="cyc-manage-toggle"
          aria-expanded={manage}
          onClick={() => {
            setManage((v) => !v);
            setAdding(false);
          }}
        >
          {t("cycle.manage")}
        </button>
      </div>
      {manage && <CycleManager source={source} weeks={weeks} />}
      {adding && <CycleAddForm source={source} weeks={weeks} onClose={() => setAdding(false)} />}
      {toggle.isError && (
        <p className="cyc-error" role="alert">
          {t("source.changeError", "Não foi possível concluir a alteração. Tente novamente.")}
        </p>
      )}

      {/* cabeçalho editorial + navegador de GEMAS do ciclo (semana atual = lar) */}
      <div className="cyc2-head">
        <div className="cyc2-title">
          <h2 className="cyc2-h1" role="heading" aria-level={2}>
            {weekRel(t, offset)}
          </h2>
          <p className="cyc2-sub">
            {fmtDM(wMon)} – {fmtDM(wSun)}
            {isCurrent && (
              <>
                {" "}
                &nbsp;·&nbsp;{" "}
                <span className="cyc2-hoje">
                  {t("cycle.todayIs", {
                    day: new Intl.DateTimeFormat(i18n.language, { weekday: "long" }).format(today),
                  })}
                </span>
              </>
            )}
          </p>
        </div>
        <nav className="cyc2-wknav" aria-label={t("cycle.cyclePos", { n: cyc, total: weeks })}>
          <div className="cyc2-wknav-row">
            <button
              type="button"
              className="cyc2-navb"
              aria-label={t("cycle.prevWeek")}
              disabled={offset <= minOffset}
              onClick={() => setWeekOffset((n) => Math.max(minOffset, n - 1))}
            >
              ‹
            </button>
            <span className="cyc2-wknav-cap">{t("cycle.cyclePos", { n: cyc, total: weeks })}</span>
            <button
              type="button"
              className="cyc2-navb"
              aria-label={t("cycle.nextWeek")}
              disabled={offset >= maxOffset}
              onClick={() => setWeekOffset((n) => Math.min(maxOffset, n + 1))}
            >
              ›
            </button>
          </div>
          {!isCurrent && (
            <button type="button" className="cyc2-voltar" onClick={() => setWeekOffset(0)}>
              <span className="cyc2-voltar-arrow" aria-hidden="true">
                ←
              </span>
              {t("cycle.backToday")}
            </button>
          )}
        </nav>
      </div>

      {/* MATRIZ · direção "Matriz" (Fase B): bandas por CADÊNCIA (régua no tom), 1 linha por tarefa ×
          7 dias, o sinal é um CÍRCULO na cor da frequência — feito(preenche+✓) / por-fazer(aro,
          passado+hoje marcável) / prévia(ponto, futuro inerte). Hoje = coluna destacada. */}
      {rows.length > 0 ? (
        <section className="cyc2-card" aria-label={t("cycle.matrixLabel")}>
          <p className="cyc2-scroll-hint">{t("cycle.scrollDays")}</p>
          <div className="cyc2-matrix" tabIndex={0} role="region" aria-label={t("cycle.matrixLabel")}>
            <div className="cyc2-grid">
              <div className="cyc2-row cyc2-mhead">
                <div className="cyc2-corner" aria-hidden="true" />
                {days.map(({ date, dow }) => {
                  const isToday = sameDay(date, today);
                  const wkend = dow === 0 || dow === 6;
                  const wd = t(`calendar.weekdayShort.${dow}`);
                  // rótulo mínimo (mobile, célula de 34px): charAt(0) sozinho era ambíguo (S T Q Q S S D).
                  // A célula é bem mais estreita que o precedente já testado (.cyc-day-chip precisou
                  // de ~44px pra caber "DOM" na mesma fonte/tamanho — este cyc2-dh tem só 34px), então
                  // 3 letras não cabem nem reduzindo o corpo; 1ª+3ª letra distingue os 7 dias sem
                  // precisar de chave i18n nova. Nome completo vai no title (fica no aria também).
                  const wdMin = `${wd.charAt(0)}${wd.charAt(2) || wd.charAt(1) || ""}`;
                  const wdFull = new Intl.DateTimeFormat(i18n.language, { weekday: "long" }).format(date);
                  return (
                    <div
                      key={dow}
                      className={`cyc2-dh${isToday ? " is-today" : ""}${wkend ? " is-wkend" : ""}`}
                      role="columnheader"
                      title={wdFull}
                    >
                      <span className="cyc2-dow">
                        <span className="cyc2-dow-full">{wd}</span>
                        <span className="cyc2-dow-min">{wdMin}</span>
                      </span>
                      <span className="cyc2-num">{date.getDate()}</span>
                    </div>
                  );
                })}
              </div>
              {bands.map((band) => (
                <div key={band.freq} className={`cyc2-band cyc2-band-${band.freq}`}>
                  {band.items.map((it) => (
                    <div key={it.id} className="cyc2-row" role="row">
                      <div className="cyc2-name">{it.title}</div>
                      {days.map(({ date, dow, lines }) => {
                        const isToday = sameDay(date, today);
                        const isFuture = date > today;
                        const wkend = dow === 0 || dow === 6;
                        const line = lines.find((l) => l.item_id === it.id);
                        const cls = `cyc2-cell${isToday ? " is-today" : ""}${wkend ? " is-wkend" : ""}`;
                        if (!line) return <span key={dow} className={cls} aria-hidden="true" />;
                        const dayLabel = t(`calendar.weekdayShort.${dow}`);
                        if (isFuture) {
                          return (
                            <span key={dow} className={cls}>
                              <span
                                className="cyc2-dot"
                                role="img"
                                aria-label={t("cycle.cellFuture", { item: it.title, day: dayLabel })}
                              />
                            </span>
                          );
                        }
                        const done = doneKeys?.has(line.source_key) ?? false;
                        const by = done ? markAuthor(line.source_key) : null;
                        const byOther = by && !by.isMe ? by : null;
                        return (
                          <span key={dow} className={cls}>
                            <button
                              type="button"
                              className={`cyc2-mark${isToday ? " is-today" : ""}`}
                              aria-pressed={done}
                              title={byOther?.name}
                              aria-label={
                                t("cycle.cellLabel", { item: it.title, day: dayLabel }) + (by ? ` · ${by.name}` : "")
                              }
                              onClick={() => toggle.mutate({ source_key: line.source_key, done: !done })}
                            >
                              <span className="cyc2-sig" aria-hidden="true" data-by={byOther ? "1" : undefined}>
                                {byOther ? (
                                  <span className="cyc2-by">{byOther.name.trim().charAt(0).toUpperCase()}</span>
                                ) : null}
                              </span>
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
          <div className="cyc2-legend" aria-label={t("cycle.cadences")}>
            {FREQ_ORDER.map((f) => (
              <span key={f} className={`cyc2-leg cyc2-leg-${f}`}>
                <i aria-hidden="true" />
                {t(`cycle.freq.${f}`)}
              </span>
            ))}
          </div>
          <p className="cyc2-foot">{t("cycle.matrixFoot")}</p>
        </section>
      ) : (
        <p className="cyc-week-free">{t("cycle.weekFree")}</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Gerenciador de tarefas do ciclo (só em modo edição) + seletor de N semanas
// ---------------------------------------------------------------------------
function CycleManager({ source, weeks }: { source: SourceWithItems; weeks: number }) {
  const { t } = useTranslation();
  const deleteItem = useDeleteItem(source.id);
  const updateItem = useUpdateItem(source.id);
  const updateSource = useUpdateSource();

  // Ao entrar em edição (o gerenciador só monta aqui), traz-se pra vista e foca o campo —
  // o modo edição vira VISÍVEL na hora (auditoria #11 "clicar Editar não mudava nada").
  const rootRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      rootRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      labelRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, []);

  const setWeeks = (n: number) => {
    const v = Math.min(WEEK_MAX, Math.max(WEEK_MIN, n));
    if (v === weeks) return;
    updateSource.mutate({ id: source.id, config: { ...source.config, cycle_weeks: v } });
  };

  const sorted = useMemo(
    () =>
      [...source.items]
        .filter((i) => !i.hidden)
        .sort((a, b) => dowRank(a) - dowRank(b) || a.title.localeCompare(b.title)),
    [source.items],
  );

  // Sufixo só quando semanas foram escolhidas à mão. Aceita o número legado e a lista nova.
  const explicitWeek = (c: unknown) => {
    const selected = cycleWeeksOf(c, weeks);
    return selected.length === 0 ? "" : ` · ${t("cycle.onWeeks", { weeks: selected.join(" · ") })}`;
  };

  return (
    <div className="cyc-manage" ref={rootRef}>
      <h3 className="cyc-manage-title">{t("cycle.manage")}</h3>

      {/* Seletor de N semanas do ciclo (1–6) — antes travado em 4 (auditoria T13/#27). */}
      <div className="cyc-weeks-sel">
        <span className="cyc-weeks-lbl" id={`cyc-weeks-${source.id}`}>
          {t("cycle.weekCount")}
        </span>
        <div className="cyc-weeks-seg" role="radiogroup" aria-labelledby={`cyc-weeks-${source.id}`}>
          {Array.from({ length: WEEK_MAX - WEEK_MIN + 1 }, (_, i) => i + WEEK_MIN).map((n) => (
            <button
              key={n}
              type="button"
              className="cyc-weeks-opt"
              role="radio"
              aria-checked={n === weeks}
              onClick={() => setWeeks(n)}
            >
              {n}
            </button>
          ))}
        </div>
        <p className="cyc-weeks-hint">{t("cycle.weekCountHint")}</p>
      </div>

      <ul className="cyc-manage-list">
        {sorted.length === 0 && <li className="cyc-manage-empty">{t("cycle.empty")}</li>}
        {sorted.map((it) => (
          <CycleItemRow
            key={it.id}
            item={it}
            weeks={weeks}
            explicitWeek={explicitWeek}
            onSave={async (title, payload) => {
              await updateItem.mutateAsync({ itemId: it.id, title, payload });
            }}
            onDelete={() => deleteItem.mutate(it.id)}
          />
        ))}
      </ul>

      {deleteItem.isError && (
        <p className="cyc-error" role="alert">
          {t("source.changeError", "Não foi possível concluir a alteração. Tente novamente.")}
        </p>
      )}
      <CycleAddForm source={source} weeks={weeks} inputRef={labelRef} />
    </div>
  );
}

/** A criação usa os mesmos campos no gerenciador e na ação principal acima da semana. */
function CycleAddForm({
  source,
  weeks,
  inputRef,
  onClose,
}: {
  source: SourceWithItems;
  weeks: number;
  inputRef?: RefObject<HTMLInputElement | null>;
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  const addItem = useAddItem(source.id);
  const [label, setLabel] = useState("");
  // Dias: começam VAZIOS (teste 20-usuários: a Segunda pré-marcada passava batida e a tarefa
  // nascia "Seg·Sáb" sem a pessoa perceber). Vazio agora significa explicitamente "todo dia".
  const [days, setDays] = useState<Set<number>>(() => new Set());
  const [repeat, setRepeat] = useState<RepeatMode>("weekly");
  const [selectedWeeks, setSelectedWeeks] = useState<Set<number>>(() => new Set());

  const needsWeek = repeat === "specific" && selectedWeeks.size === 0;
  const busy = useRef(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const title = label.trim();
    if (!title || needsWeek || busy.current) return;
    busy.current = true;
    try {
      await addItem.mutateAsync({
        title,
        kind: "chore",
        payload: {
          dow: DOWS.filter((d) => days.has(d)),
          freq: freqForRepeat(repeat, days.size === 0),
          cycle: repeat === "specific" ? [...selectedWeeks].sort((a, b) => a - b) : "",
        },
      });
      setLabel("");
      setDays(new Set());
      setRepeat("weekly");
      setSelectedWeeks(new Set());
      onClose?.();
    } catch {
      /* Keep the draft available for retry. */
    } finally {
      busy.current = false;
    }
  };

  return (
    <form className="cyc-add" onSubmit={submit}>
      <fieldset disabled={addItem.isPending}>
        <legend>{t("cycle.add")}</legend>
        <input
          ref={inputRef}
          autoFocus={!inputRef}
          aria-label={t("cycle.fieldLabel")}
          className="cyc-add-label"
          value={label}
          placeholder={t("cycle.fieldLabel")}
          onChange={(e) => setLabel(e.target.value)}
        />
        <RepeatControls
          days={days}
          setDays={setDays}
          repeat={repeat}
          setRepeat={setRepeat}
          selectedWeeks={selectedWeeks}
          setSelectedWeeks={setSelectedWeeks}
          weeks={weeks}
          t={t}
        />
        <div className="cyc-add-row">
          <button type="submit" className="cyc-add-btn" disabled={!label.trim() || needsWeek || addItem.isPending}>
            + {t("cycle.add")}
          </button>
          {onClose && (
            <button type="button" className="cyc-mi-cancel" onClick={onClose}>
              {t("common.cancel")}
            </button>
          )}
        </div>
        {addItem.isError && (
          <p className="cyc-error" role="alert">
            {t("first.saveError")}
          </p>
        )}
      </fieldset>
    </form>
  );
}

// Uma tarefa do ciclo, editável inline (T5): renomeia + muda dia/frequência/semana REUSANDO os
// mesmos campos do form de adicionar — nunca "apagar e refazer". O backend já aceita (PATCH payload).
function CycleItemRow({
  item,
  weeks,
  explicitWeek,
  onSave,
  onDelete,
}: {
  item: SourceItem;
  weeks: number;
  explicitWeek: (c: unknown) => string;
  onSave: (title: string, payload: Record<string, unknown>) => Promise<void>;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const [label, setLabel] = useState(item.title);
  const [days, setDays] = useState<Set<number>>(() => new Set(dowsOf(item)));
  const [repeat, setRepeat] = useState<RepeatMode>(() => repeatModeOf(item, weeks));
  const [selectedWeeks, setSelectedWeeks] = useState<Set<number>>(
    () => new Set(cycleWeeksOf(item.payload.cycle, weeks)),
  );

  const start = () => {
    setLabel(item.title);
    setDays(new Set(dowsOf(item)));
    setRepeat(repeatModeOf(item, weeks));
    setSelectedWeeks(new Set(cycleWeeksOf(item.payload.cycle, weeks)));
    setFailed(false);
    setEditing(true);
  };
  const save = async () => {
    const title = label.trim();
    if (!title || busy.current || (repeat === "specific" && selectedWeeks.size === 0)) return;
    busy.current = true;
    setPending(true);
    setFailed(false);
    try {
      await onSave(title, {
        ...item.payload,
        dow: DOWS.filter((d) => days.has(d)),
        freq: freqForRepeat(repeat, days.size === 0),
        cycle: repeat === "specific" ? [...selectedWeeks].sort((a, b) => a - b) : "",
      });
      setEditing(false);
    } catch {
      setFailed(true);
    } finally {
      busy.current = false;
      setPending(false);
    }
  };

  if (editing) {
    return (
      <li className="cyc-manage-item cyc-mi-editing">
        <fieldset disabled={pending}>
          <legend>{t("cycle.editTask")}</legend>
          <input
            autoFocus
            aria-label={t("cycle.fieldLabel")}
            className="cyc-add-label"
            value={label}
            placeholder={t("cycle.fieldLabel")}
            onChange={(e) => setLabel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") save();
              if (e.key === "Escape") setEditing(false);
            }}
          />
          <RepeatControls
            days={days}
            setDays={setDays}
            repeat={repeat}
            setRepeat={setRepeat}
            selectedWeeks={selectedWeeks}
            setSelectedWeeks={setSelectedWeeks}
            weeks={weeks}
            t={t}
          />
          <div className="cyc-add-row">
            <button
              type="button"
              className="cyc-add-btn"
              disabled={!label.trim() || (repeat === "specific" && selectedWeeks.size === 0)}
              onClick={save}
            >
              {t("common.save")}
            </button>
            <button type="button" className="cyc-mi-cancel" onClick={() => setEditing(false)}>
              {t("common.cancel")}
            </button>
          </div>
          {failed && (
            <p className="cyc-error" role="alert">
              {t("first.saveError")}
            </p>
          )}
        </fieldset>
      </li>
    );
  }

  return (
    <li className="cyc-manage-item">
      <span className="cyc-mi-dot" data-freq={cadenceKeyOf(item, weeks)} aria-hidden="true" />
      <button type="button" className="cyc-mi-title cyc-mi-titlebtn" title={t("cycle.editTask")} onClick={start}>
        {item.title}
      </button>
      <span className="cyc-mi-meta">
        {/* "Diária" não tem dia fixo (aparece nos 7) — não mostrar um weekday enganoso. */}
        {`${daysLabel(t, item)} · ${t(`cycle.freq.${cadenceKeyOf(item, weeks)}`)}`}
        {explicitWeek(item.payload.cycle)}
      </span>
      <button
        type="button"
        className="cyc-mi-edit"
        aria-label={t("cycle.editTask")}
        title={t("cycle.editTask")}
        onClick={start}
      >
        <PenGlyph size={16} />
      </button>
      <ConfirmDelete triggerClassName="cyc-mi-del" label={t("cycle.delete")} onConfirm={onDelete} />
    </li>
  );
}
