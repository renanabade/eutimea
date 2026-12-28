// src/features/workout/WorkoutView.tsx — fonte `workout` (Academia / treinos).
//
// Dois modos (config.mode): "sequence" (rotação A→B→C… que avança a cada sessão concluída — o app
// mostra o PRÓXIMO, e faltar um dia não bagunça a ordem) e "fixed" (treino preso a dias da semana).
// Marcar é por DATA (espelho via source_key) — bate na mesma chave do card do Hoje (CONTRACTS §1–2).

import { useEffect, useMemo, useRef, useState, type FormEvent, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import {
  workoutForDate,
  workoutMode,
  workoutRotation,
  workoutDows,
  workoutSequenceIndex,
  makeWorkoutRotationAnchor,
  makeSameDaySessionAnchor,
  workoutTrainingDays,
  workoutSeed,
  workoutLetter,
  planDivisionChange,
  currentDivision,
  sessionEntries,
  sourceModality,
  restTimerEnabled,
  type WorkoutMode,
  type WorkoutDivision,
  type WorkoutSetupKind,
} from "@shared/workout";
import { parseKey, sourceKey } from "@shared/keys";
import {
  useAddItem,
  useDeleteItem,
  useUpdateItem,
  useUpdateSource,
  useSeedWorkout,
  type SourceWithItems,
} from "@/lib/sources";
import type { SourceItem } from "@shared/types";
import { useDoneKeys } from "@/lib/completion";
import { useConcludeSession } from "./useConcludeSession";
import { useToday } from "@/lib/useToday";
import { sameDay, addDays, mondayOf, isoDay, dateFromIso } from "@/lib/dates";
import { Select } from "@/components/Select";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { SourceEmpty } from "@/components/SourceEmpty";
import { useLearned } from "@/lib/useLearned";
import { WorkoutSession } from "./WorkoutSession";
import { WorkoutRunning } from "./WorkoutRunning";
import "./workout.css";
import styles from "./workout.module.css";
import { PenGlyph } from "@/components/PenGlyph";

const DOWS = [1, 2, 3, 4, 5, 6, 0]; // segunda → domingo

export function WorkoutView({ source }: { source: SourceWithItems }) {
  const { t, i18n } = useTranslation();
  const today = useToday();
  const { data: doneKeys } = useDoneKeys("");
  const concludeSession = useConcludeSession(source.id);
  const updateSource = useUpdateSource();
  const color = source.color ?? "var(--accent)";

  const mode = workoutMode(source);
  const keys = doneKeys ?? new Set<string>();
  const rotation = useMemo(() => workoutRotation(source.items), [source.items]);
  const n = rotation.length;

  // o(s) treino(s) de hoje, já com chave + estado — MESMA fonte que o card do Hoje usa.
  const todayLines = workoutForDate(source, source.items, keys, today);
  const nextIndex = n > 0 ? workoutSequenceIndex(source, source.items, keys, today) : 0;

  // FLAGSHIP (Fase B): a sessão ABERTA (a que você está fazendo). Padrão = a próxima da rotação
  // (sequência) ou a de hoje (fixo). As abas trocam qual sessão você vê/registra; marcar séries e
  // registrar carga acontece SEMPRE no dia de HOJE (occ).
  const occ = isoDay(today);
  const defaultId =
    mode === "sequence" ? rotation[nextIndex]?.item.id : (todayLines[0]?.item.id ?? rotation[0]?.item.id);
  const [activeIdRaw, setActiveId] = useState<string | null>(null);
  const activeId = activeIdRaw && rotation.some((r) => r.item.id === activeIdRaw) ? activeIdRaw : defaultId;
  const activeLine = rotation.find((r) => r.item.id === activeId);
  const activeEntries = useMemo(() => (activeLine ? sessionEntries(activeLine.item) : []), [activeLine]);

  // 2b — "3 headers → 1": um bloco de cabeçalho no lugar de strip + abas + nome da sessão.
  const hasExercises = rotation.some((r) => sessionEntries(r.item).length > 0);
  const revez = useLearned("workout-revez", 3, hasExercises); // a nota do revezamento se aposenta e volta pelo "?"
  const activeIdx = activeLine?.index ?? 0;
  const isTodayActive = mode === "sequence" ? activeIdx === nextIndex : todayLines.some((l) => l.item.id === activeId);
  const activeFocus =
    typeof activeLine?.item.payload.focus === "string" ? (activeLine.item.payload.focus as string) : "";
  const relLabel = isTodayActive
    ? t("workout.now")
    : mode === "sequence"
      ? activeIdx < nextIndex
        ? t("workout.rotDone")
        : t("workout.rotNext")
      : t("workout.rotNext");
  const canChangeCurrent = mode === "sequence" && n > 1 && source.shared_role !== "member";
  const [changingCurrent, setChangingCurrent] = useState(false);
  const makeCurrent = (itemId: string) => {
    if (!canChangeCurrent) return;
    updateSource.mutate(
      {
        id: source.id,
        config: {
          ...source.config,
          rotation_anchor: makeWorkoutRotationAnchor(source.id, keys, today, itemId),
        },
      },
      {
        onSuccess: () => {
          setActiveId(itemId);
          setChangingCurrent(false);
        },
      },
    );
  };

  // "Treinar outra ficha hoje" (#90 C2): com a sessão da vez concluída, a seguinte vira a atual
  // hoje; a âncora guarda as feitas no dia e a volta passa a contar por sessão.
  const currentDone =
    mode === "sequence" && n > 1 && keys.has(sourceKey(source.id, isoDay(today), rotation[nextIndex]?.item.id ?? ""));
  const anotherSession = () => {
    const next = rotation[(nextIndex + 1) % n];
    if (!next || source.shared_role === "member") return;
    updateSource.mutate(
      {
        id: source.id,
        config: { ...source.config, rotation_anchor: makeSameDaySessionAnchor(source.id, keys, today, next.item.id) },
      },
      { onSuccess: () => setActiveId(next.item.id) },
    );
  };
  // Dias de treino da rotação (#90 C1). Nenhum ou todos = todo dia.
  const trainingDays = workoutTrainingDays(source);
  const toggleTrainingDay = (day: number) => {
    const current = trainingDays ?? [];
    const next = current.includes(day) ? current.filter((d) => d !== day) : [...current, day];
    const config = { ...source.config };
    if (next.length === 0 || next.length === 7) delete config.training_days;
    else config.training_days = [...next].sort();
    updateSource.mutate({ id: source.id, config });
  };

  // "Ver dias anteriores": histórico READ-ONLY das sessões já concluídas (datas < hoje), derivado
  // do completion_log (espelho — CONTRACTS §1/§4), sem estado paralelo. Factual, nunca placar
  // (CRITERIOS §3): é "o que você já treinou", sem contagem, streak ou comparação. Fica escondido
  // atrás de um toque calmo pra não competir com o que vem pela frente.
  const [showPast, setShowPast] = useState(false);

  // Retro-marcação: marcar uma sessão ESQUECIDA de um dia passado (auditoria §6 #29). A rotação
  // depende disso — o "próximo" deriva de completedSessionsBefore, então marcar ontem faz a volta
  // AVANÇAR (destrava o "próximo treino"). Janela dos últimos 7 dias (fora hoje), recente primeiro;
  // cada dia mostra a sessão que estava "na vez" (via workoutForDate) e marca na chave daquela data.
  const [showRetro, setShowRetro] = useState(false);
  // fase 2 do fim do Editar (2026-07-25): gerenciar sessões/divisão/modo é DISCLOSURE quieta
  const [manage, setManage] = useState(false);
  // O Editar fecha ao trocar de sessão e com Esc: ele falava da sessão anterior (#90 C4).
  useEffect(() => {
    setManage(false);
    setChangingCurrent(false);
  }, [activeId]);
  useEffect(() => {
    if (!manage) return;
    const onKey = (event: KeyboardEvent) => {
      // Esc num campo cancela só a edição do campo.
      if (
        event.key === "Escape" &&
        !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
      )
        setManage(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [manage]);
  const recentDays = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(today, -(i + 1))), [today]);

  const letterById = useMemo(() => {
    const m = new Map<string, { letter: string; title: string }>();
    for (const r of rotation) m.set(r.item.id, { letter: r.letter, title: r.item.title });
    return m;
  }, [rotation]);
  const pastSessions = useMemo(() => {
    // Os últimos 7 dias ficam no strip retro-marcável logo abaixo; a lista read-only mostra só o
    // histórico MAIS ANTIGO que isso (sem sobrepor — a mesma sessão não aparece em dois lugares).
    const retroFloorIso = isoDay(addDays(today, -7));
    const out: { date: string; letter: string; title: string }[] = [];
    for (const k of keys) {
      let parsed;
      try {
        parsed = parseKey(k);
      } catch {
        continue;
      }
      if (parsed.sourceId !== source.id) continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(parsed.occurrenceKey)) continue;
      if (parsed.occurrenceKey >= retroFloorIso) continue; // recentes (7 dias) e hoje: no strip/destaque
      const info = letterById.get(parsed.itemKey);
      if (!info) continue; // treino removido/oculto some do histórico (como no Histórico global)
      out.push({ date: parsed.occurrenceKey, ...info });
    }
    return out.sort((a, b) => b.date.localeCompare(a.date)); // recente primeiro
  }, [keys, source.id, letterById, today]);
  const fmtSessionDay = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, { weekday: "short", day: "numeric", month: "short" }).format(
      dateFromIso(iso),
    );

  const setMode = (next: WorkoutMode) => {
    if (next === mode) return;
    updateSource.mutate({ id: source.id, config: { ...source.config, mode: next } });
  };
  // cronômetro de descanso — `config.rest_timer` existia sem UI nenhuma (só dava pra desligar
  // editando a config). Aqui vira escolha, na disclosure de ajustes da fonte.
  const restOn = restTimerEnabled(source);
  const setRestTimer = (next: boolean) => {
    if (next === restOn) return;
    updateSource.mutate({ id: source.id, config: { ...source.config, rest_timer: next } });
  };

  // Treino recém-nascido (vazio, sem modo configurado): em vez do editor cru, o setup guiado
  // "como você treina?" (modalidade → divisão) recebe a pessoa. `setup:"pending"` (semeado na
  // criação) segura o setup montado ATÉ a config final chegar — sem flash de modo errado. A 2ª
  // cláusula cobre o caminho "do zero" (fonte vazia e ainda sem modo), sem reaparecer num treino
  // já configurado que ficou sem sessões.
  const needsSetup = source.config.setup === "pending" || (!source.config.mode && rotation.length === 0);
  if (needsSetup) {
    return (
      <div className={`wkt ${styles.page}`}>
        <WorkoutSetup source={source} color={color} />
      </div>
    );
  }

  // REGISTRO ADAPTADO por modalidade (D7). Só a Academia (gym) é séries/carga; corrida, natação,
  // ciclismo, coletivo e outro registram por sessão (distância/tempo/ritmo, duração/nota…).
  const modality = sourceModality(source);
  if (modality !== "gym") {
    return (
      <div className={`wkt ${styles.page}`}>
        <div className="wkt-tools">
          <button type="button" className="eut-more-toggle" aria-expanded={manage} onClick={() => setManage((v) => !v)}>
            {t("workout.editSession")}
          </button>
        </div>
        {manage && <WorkoutManager source={source} mode={mode} />}
        <WorkoutRunning source={source} modality={modality} occ={occ} today={today} doneKeys={keys} />
      </div>
    );
  }

  return (
    <div className={`wkt wkt-flag ${styles.page}`} style={{ "--wkt-color": color } as CSSProperties}>
      <div className="wkt-tools">
        {/* No celular a escolha da sessão divide a linha com o Editar; no largo a lista ao lado basta. */}
        {n > 1 && (
          <div className="wkt-session-select">
            <Select
              value={activeId ?? ""}
              onChange={setActiveId}
              ariaLabel={t("workout.rotationLabel")}
              options={rotation.map((r) => ({
                value: r.item.id,
                label: r.item.title.trim()
                  ? `${r.letter} · ${r.item.title.trim()}`
                  : t("workout.sessionFallback", { letter: r.letter }),
              }))}
            />
          </div>
        )}
        <button type="button" className="eut-more-toggle" aria-expanded={manage} onClick={() => setManage((v) => !v)}>
          {t("workout.editSession")}
        </button>
      </div>
      {/* Trocar qual treino é o da vez é ajuste raro: mora no Editar, com a divisão e o modo. No
          celular, ao lado do seletor e do Editar, a moldura não cabia e empurrava a página para o lado. */}
      {manage && canChangeCurrent && (
        <div className="wkt-current-control">
          {!changingCurrent ? (
            <button type="button" className="wkt-change-current" onClick={() => setChangingCurrent(true)}>
              {t("workout.changeCurrent")}
            </button>
          ) : (
            <>
              <span className="wkt-current-prompt">{t("workout.chooseCurrent")}</span>
              <div className="wkt-current-choices" role="group" aria-label={t("workout.chooseCurrent")}>
                {rotation.map((item) => (
                  <button
                    key={item.item.id}
                    type="button"
                    data-current={item.index === nextIndex ? "1" : "0"}
                    disabled={updateSource.isPending || item.index === nextIndex}
                    onClick={() => makeCurrent(item.item.id)}
                  >
                    <span>{item.letter}</span> {item.item.title}
                  </button>
                ))}
              </div>
              <button type="button" className="wkt-current-cancel" onClick={() => setChangingCurrent(false)}>
                {t("common.cancel")}
              </button>
            </>
          )}
        </div>
      )}
      {manage && <WorkoutManager source={source} mode={mode} />}
      {/* Mudar divisão (N28): trocar Corpo inteiro↔AB↔…↔Livre SEM recriar a fonte, dentro do Editar.
          Merge não-destrutivo — aumentar semeia só o que falta, diminuir recolhe as extras (voltam),
          carga/histórico intactos. Escolha ESTRUTURAL → vive no Editar (CRITERIOS §2.5). */}
      {manage && <WorkoutDivisionChange source={source} mode={mode} visibleCount={n} />}
      {/* trocar sequência↔fixo é escolha ESTRUTURAL → vive na disclosure */}
      {manage && n > 0 && (
        <div className="wkt-modes" role="radiogroup" aria-label={t("workout.modeLabel")}>
          <button
            type="button"
            role="radio"
            aria-checked={mode === "sequence"}
            className="wkt-mode"
            data-active={mode === "sequence" ? "1" : "0"}
            onClick={() => setMode("sequence")}
          >
            {t("workout.modeSequence")}
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={mode === "fixed"}
            className="wkt-mode"
            data-active={mode === "fixed" ? "1" : "0"}
            onClick={() => setMode("fixed")}
          >
            {t("workout.modeFixed")}
          </button>
        </div>
      )}
      {manage && n > 0 && mode === "sequence" && (
        <div className="wkt-setting">
          <span className="wkt-setting-label">{t("workout.trainingDays")}</span>
          <div className="wkt-add-days" role="group" aria-label={t("workout.trainingDays")}>
            {DOWS.map((d) => (
              <button
                key={d}
                type="button"
                className="wkt-day-pill"
                aria-pressed={!!trainingDays?.includes(d)}
                data-active={trainingDays?.includes(d) ? "1" : "0"}
                onClick={() => toggleTrainingDay(d)}
              >
                {t(`calendar.weekdayShort.${d}`)}
              </button>
            ))}
          </div>
          <span className="wkt-setting-hint">
            {trainingDays ? t("workout.trainingDaysHint") : t("workout.trainingDaysEvery")}
          </span>
        </div>
      )}
      {/* Cronômetro de descanso: `config.rest_timer` já existia no modelo e SÓ dava pra desligar
          editando a config na mão. Vira escolha visível — mas atrás da disclosure, porque é ajuste
          da fonte, não uso comum. */}
      {manage && (
        <div className="wkt-setting">
          <span className="wkt-setting-label">{t("workout.restTimerLabel")}</span>
          <div className="wkt-modes" role="radiogroup" aria-label={t("workout.restTimerLabel")}>
            <button
              type="button"
              role="radio"
              aria-checked={restOn}
              className="wkt-mode"
              data-active={restOn ? "1" : "0"}
              onClick={() => setRestTimer(true)}
            >
              {t("workout.restTimerOn")}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={!restOn}
              className="wkt-mode"
              data-active={!restOn ? "1" : "0"}
              onClick={() => setRestTimer(false)}
            >
              {t("workout.restTimerOff")}
            </button>
          </div>
        </div>
      )}

      {n === 0 ? (
        // "Livre" (e todo treino sem sessão) deixa de ser beco (auditoria: "Adicione no editar"):
        // empty-state que ENSINA e abre o gerenciador com o form de adicionar sessão ali mesmo.
        manage ? (
          <p className="wkt-empty">{t("workout.empty")}</p>
        ) : (
          <SourceEmpty title={t("workout.emptyTitle")} ctaLabel={t("workout.emptyCta")} onCta={() => setManage(true)} />
        )
      ) : (
        <>
          <div className="wkt-workspace" data-single={n === 1 ? "1" : "0"}>
            {n > 1 && (
              <aside className="wkt-session-nav" aria-label={t("workout.rotationLabel")}>
                <div className="wkt-session-list">
                  {rotation.map((r) => {
                    const isTurn =
                      mode === "sequence" ? r.index === nextIndex : todayLines.some((l) => l.item.id === r.item.id);
                    const status = keys.has(sourceKey(source.id, occ, r.item.id))
                      ? t("workout.rotDone")
                      : isTurn
                        ? t("workout.now")
                        : t("workout.rotNext");
                    return (
                      <button
                        key={r.item.id}
                        type="button"
                        className="wkt-session-choice"
                        aria-pressed={r.item.id === activeId}
                        onClick={() => setActiveId(r.item.id)}
                      >
                        <span className="wkt-session-letter">{r.letter}</span>
                        <span className="wkt-session-label">
                          <span>{r.item.title.trim() || t("workout.sessionFallback", { letter: r.letter })}</span>
                          <small>{status}</small>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </aside>
            )}
            <div className="wkt-sheet">
              <header className="wkt-block">
                <div className="wkt-block-head">
                  {activeLine && (
                    <span className="wkt-block-k" aria-hidden="true">
                      {activeLine.letter}
                    </span>
                  )}
                  <h2 className="wkt-block-name">
                    {activeLine
                      ? activeLine.item.title.trim() || t("workout.sessionFallback", { letter: activeLine.letter })
                      : null}
                  </h2>
                  <span className="wkt-block-rel">
                    {[
                      relLabel,
                      activeEntries.length > 0 ? t("workout.exerciseCount", { count: activeEntries.length }) : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {mode === "sequence" && n > 1 && revez.learned && (
                    <button
                      type="button"
                      className="wkt-help"
                      aria-expanded={revez.reveal}
                      aria-label={t("workout.hintSequence")}
                      onClick={revez.toggleReveal}
                    >
                      ?
                    </button>
                  )}
                </div>
                {activeFocus && <p className="wkt-block-focus">{activeFocus}</p>}
                {currentDone && isTodayActive && source.shared_role !== "member" && (
                  <button
                    type="button"
                    className="wkt-change-current"
                    disabled={updateSource.isPending}
                    onClick={anotherSession}
                  >
                    {t("workout.anotherToday")}
                  </button>
                )}
                {mode === "sequence" && n > 1 && revez.teaching && (
                  <p className="wkt-block-teach">{t("workout.hintSequence")}</p>
                )}
              </header>
              {activeLine && (
                <WorkoutSession
                  key={source.id + ":" + activeLine.item.id + ":" + occ}
                  source={source}
                  item={activeLine.item}
                  entries={activeEntries}
                  occ={occ}
                  doneKeys={keys}
                />
              )}
            </div>
          </div>

          {/* semana (modo fixo) — visão geral abaixo */}
          {mode === "fixed" && (
            <WeekGrid source={source} color={color} doneKeys={keys} today={today} conclude={concludeSession.conclude} />
          )}
        </>
      )}

      {/* Retro-marcação — "esqueci de marcar um dia". Marca uma sessão de um dia passado (a rotação
          usa isso pra AVANÇAR o próximo). Fica atrás de um toque calmo, sem competir com o que vem. */}
      {n > 0 && (
        <section className="wkt-retro">
          {showRetro ? (
            <>
              <div className="wkt-sec-cap" role="heading" aria-level={2}>
                {t("workout.retroLabel")}
              </div>
              <p className="wkt-retro-hint">{t("workout.retroHint")}</p>
              <div className="wkt-retro-list" style={{ "--wkt-color": color } as React.CSSProperties}>
                {recentDays.map((d) => {
                  const iso = isoDay(d);
                  const lines = workoutForDate(source, source.items, keys, d);
                  if (lines.length === 0) {
                    return (
                      <div key={iso} className="wkt-retro-row wkt-retro-row--rest">
                        <span className="wkt-retro-day">{fmtSessionDay(iso)}</span>
                        <span className="wkt-retro-rest">{t("workout.restShort")}</span>
                      </div>
                    );
                  }
                  return lines.map((ln) => (
                    <button
                      key={ln.source_key}
                      type="button"
                      className="wkt-retro-row"
                      data-done={ln.done ? "1" : "0"}
                      onClick={() => concludeSession.conclude(ln.item.id, sessionEntries(ln.item), iso, !ln.done)}
                    >
                      <span className="wkt-retro-day">{fmtSessionDay(iso)}</span>
                      <span className="wkt-letter wkt-letter--sm">{ln.letter}</span>
                      <span className="wkt-retro-name">{ln.item.title}</span>
                      <span className="wkt-retro-check" aria-hidden="true">
                        {ln.done ? "✓" : ""}
                      </span>
                    </button>
                  ));
                })}
              </div>
            </>
          ) : (
            <button type="button" className="wkt-retro-toggle" onClick={() => setShowRetro(true)}>
              {t("workout.retroToggle")}
            </button>
          )}
        </section>
      )}

      {/* Sessões anteriores (read-only) — "ver dias anteriores" no treino. Só aparece se houver. */}
      {pastSessions.length > 0 && (
        <section className="wkt-past">
          {showPast ? (
            <>
              <div className="wkt-sec-cap" role="heading" aria-level={2}>
                {t("workout.pastLabel")}
              </div>
              <ul className="wkt-past-list" style={{ "--wkt-color": color } as React.CSSProperties}>
                {pastSessions.map((s, i) => (
                  <li className="wkt-past-item" key={`${s.date}-${i}`}>
                    <span className="wkt-letter wkt-letter--sm">{s.letter}</span>
                    <span className="wkt-past-name">{s.title}</span>
                    <span className="wkt-past-date">{fmtSessionDay(s.date)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <button type="button" className="wkt-past-toggle" onClick={() => setShowPast(true)}>
              ↓ {t("workout.showPast")}
            </button>
          )}
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Setup guiado "como você treina?" — recebe o treino recém-nascido no lugar do editor cru.
// Passo 1: MODALIDADE (academia / corrida / outra). Passo 2 (só academia): DIVISÃO. A escolha
// SEMEIA as sessões nomeadas (dado no idioma, CONTRACTS §8) e fecha a config (modo + granularidade).
// Corrida e Outra são caminho curto: um toque semeia um começo sensato, editável depois.
// ---------------------------------------------------------------------------
// Escada ÚNICA por nº de sessões (sem duplicação): a escolha é "quantas sessões" (as letras).
// Corpo inteiro (1) → AB (2) → ABC (3) → ABCD (4) → ABCDE (5) → Livre (0).
const DIVISIONS: WorkoutDivision[] = ["fullbody", "ab", "abc", "abcd", "abcde", "free"];

/** Nome padrão de uma ficha nova pela posição (0 → "Treino A"). */
function defaultSessionTitle(t: (key: string, options?: Record<string, unknown>) => string, index: number): string {
  return t("workout.sessionFallback", { letter: workoutLetter(undefined, index) });
}

function WorkoutSetup({ source, color }: { source: SourceWithItems; color: string }) {
  const { t, i18n } = useTranslation();
  const seedWorkout = useSeedWorkout(source.id);
  const [step, setStep] = useState<"modality" | "gym">("modality");
  const [busy, setBusy] = useState(false);
  const style = { "--wkt-color": color } as React.CSSProperties;

  // Semeadura ATÔMICA + IDEMPOTENTE numa chamada só (worker): sessões + config final numa
  // transação. Repetir (retry de rede / duplo-clique) NÃO duplica — a guarda é setup:"pending".
  // Enquanto a config final não chega, o setup fica montado ("montando…"); só quando o
  // setup:"pending" sai é que a página troca pro treino pronto (sem estado intermediário).
  const seed = async (kind: WorkoutSetupKind) => {
    if (busy) return;
    setBusy(true);
    const s = workoutSeed(kind, i18n.language);
    // Cada ficha nasce com um nome padrão editável ("Treino A", "Treino B"…), gravado no idioma
    // de quem cria: depois é dado da pessoa (CONTRACTS §8).
    const sessions = s.sessions.map((session, index) => ({
      ...session,
      title: session.title || defaultSessionTitle(t, index),
    }));
    try {
      await seedWorkout.mutateAsync({ mode: s.mode, modality: s.modality, sessions });
    } catch {
      setBusy(false); // deixa tentar de novo — o retry é idempotente (não duplica)
    }
  };

  if (busy) return <p className="wkt-setup-busy">{t("workout.setup.seeding")}</p>;

  if (step === "gym") {
    return (
      <div className="wkt-setup" style={style}>
        <button type="button" className="wkt-setup-back" onClick={() => setStep("modality")}>
          ← {t("workout.setup.modalityGym")}
        </button>
        <h3 className="wkt-setup-title">{t("workout.setup.divisionTitle")}</h3>
        <p className="wkt-setup-sub">{t("workout.setup.divisionSub")}</p>
        <div className="wkt-setup-list">
          {DIVISIONS.map((d) => (
            <button key={d} type="button" className="wkt-setup-opt" onClick={() => void seed(d)}>
              <span className="wkt-setup-opt-name">{t(`workout.setup.division.${d}`)}</span>
              <span className="wkt-setup-opt-hint">{t(`workout.setup.divisionHint.${d}`)}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="wkt-setup" style={style}>
      <h3 className="wkt-setup-title">{t("workout.setup.title")}</h3>
      <p className="wkt-setup-sub">{t("workout.setup.sub")}</p>
      <div className="wkt-setup-cards">
        <button type="button" className="wkt-setup-card" onClick={() => setStep("gym")}>
          <span className="wkt-setup-card-name">{t("workout.setup.modalityGym")}</span>
          <span className="wkt-setup-card-hint">{t("workout.setup.modalityGymHint")}</span>
        </button>
        <button type="button" className="wkt-setup-card" onClick={() => void seed("running")}>
          <span className="wkt-setup-card-name">{t("workout.setup.modalityRunning")}</span>
          <span className="wkt-setup-card-hint">{t("workout.setup.modalityRunningHint")}</span>
        </button>
        <button type="button" className="wkt-setup-card" onClick={() => void seed("swimming")}>
          <span className="wkt-setup-card-name">{t("workout.setup.modalitySwimming")}</span>
          <span className="wkt-setup-card-hint">{t("workout.setup.modalitySwimmingHint")}</span>
        </button>
        <button type="button" className="wkt-setup-card" onClick={() => void seed("cycling")}>
          <span className="wkt-setup-card-name">{t("workout.setup.modalityCycling")}</span>
          <span className="wkt-setup-card-hint">{t("workout.setup.modalityCyclingHint")}</span>
        </button>
        <button type="button" className="wkt-setup-card" onClick={() => void seed("team")}>
          <span className="wkt-setup-card-name">{t("workout.setup.modalityTeam")}</span>
          <span className="wkt-setup-card-hint">{t("workout.setup.modalityTeamHint")}</span>
        </button>
        <button type="button" className="wkt-setup-card" onClick={() => void seed("other")}>
          <span className="wkt-setup-card-name">{t("workout.setup.modalityOther")}</span>
          <span className="wkt-setup-card-hint">{t("workout.setup.modalityOtherHint")}</span>
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Mudar divisão (N28) — trocar Corpo inteiro↔AB↔ABC↔ABCD↔ABCDE↔Livre SEM recriar a fonte. Reabre a
// MESMA escada do setup, com a divisão atual marcada "· atual" e o aviso calmo de que nada é apagado.
// O merge é NÃO-DESTRUTIVO (planDivisionChange): aumentar reabre as recolhidas / semeia só o que
// falta; diminuir recolhe (hidden) as extras — nunca deleta, então carga e histórico ficam intactos
// e voltam se trocar de novo. Aplica com as mutações estreitas que já existem (revelar/recolher item
// + trocar o modo da fonte); as sessões novas nascem como "Treino <letra>", editável. Vive
// atrás de um toque calmo pra não pesar o Editar. Fica recolhido por padrão (padrão do "?"/retro).
// ---------------------------------------------------------------------------
function WorkoutDivisionChange({
  source,
  mode,
  visibleCount,
}: {
  source: SourceWithItems;
  mode: WorkoutMode;
  visibleCount: number;
}) {
  const { t } = useTranslation();
  const addItem = useAddItem(source.id);
  const updateItem = useUpdateItem(source.id);
  const updateSource = useUpdateSource();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const current = currentDivision(mode, visibleCount);
  const color = source.color ?? "var(--accent)";
  const style = { "--wkt-color": color } as React.CSSProperties;

  const apply = async (kind: WorkoutDivision) => {
    if (busy) return;
    if (kind === current) {
      setOpen(false);
      return;
    } // já é a atual → nada a trocar
    setBusy(true);
    const plan = planDivisionChange(kind, source.items);
    try {
      // 1) reabre as sessões recolhidas (paralelo — não computa posição)
      if (plan.unhide.length)
        await Promise.all(plan.unhide.map((id) => updateItem.mutateAsync({ itemId: id, hidden: false })));
      // 2) cria as que faltam, EM SÉRIE (posição = max+1; paralelo colidiria a posição → letra ambígua)
      for (const [i, sess] of plan.add.entries()) {
        const payload: Record<string, unknown> = {};
        if (sess.focus) payload.focus = sess.focus;
        if (sess.dow && sess.dow.length) payload.dow = sess.dow;
        await addItem.mutateAsync({
          title: sess.title || defaultSessionTitle(t, plan.firstAddIndex + i),
          kind: "workout",
          payload,
        });
      }
      // 3) recolhe as extras (nunca apaga — voltam iguais se trocar de novo)
      if (plan.hide.length)
        await Promise.all(plan.hide.map((id) => updateItem.mutateAsync({ itemId: id, hidden: true })));
      // 4) alvo fixo (corpo inteiro): dá dias a uma sessão herdada da sequência que não tinha nenhum
      //    — senão ela sumiria da semana fixa. Merge no payload (preserva carga/foco/exercícios).
      for (const { id, dow } of plan.setDow) {
        const it = source.items.find((i) => i.id === id);
        await updateItem.mutateAsync({ itemId: id, payload: { ...(it?.payload ?? {}), dow } });
      }
      // 5) o modo da nova divisão (fixo no corpo inteiro; sequência no resto)
      if (plan.mode !== mode)
        await updateSource.mutateAsync({ id: source.id, config: { ...source.config, mode: plan.mode } });
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <div className="wkt-divchg">
        <button type="button" className="wkt-divchg-toggle" onClick={() => setOpen(true)}>
          {t("workout.change.entry")}
        </button>
      </div>
    );
  }

  return (
    <div className="wkt-divchg wkt-divchg--open" style={style}>
      <div className="wkt-sec-cap" role="heading" aria-level={2}>
        {t("workout.change.entry")}
      </div>
      <p className="wkt-divchg-warn">{t("workout.change.warn")}</p>
      <div className="wkt-setup-list">
        {DIVISIONS.map((d) => {
          const isCurrent = d === current;
          return (
            <button
              key={d}
              type="button"
              className="wkt-setup-opt"
              data-current={isCurrent ? "1" : "0"}
              disabled={busy}
              onClick={() => void apply(d)}
            >
              <span className="wkt-setup-opt-name">
                {t(`workout.setup.division.${d}`)}
                {isCurrent && <span className="wkt-divchg-cur"> · {t("workout.change.current")}</span>}
              </span>
              <span className="wkt-setup-opt-hint">{t(`workout.setup.divisionHint.${d}`)}</span>
            </button>
          );
        })}
      </div>
      <div className="wkt-divchg-foot">
        {busy && <span className="wkt-divchg-busy">{t("workout.change.applying")}</span>}
        <button type="button" className="wkt-divchg-cancel" onClick={() => setOpen(false)} disabled={busy}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Semana fixa (modo "fixed"): Seg..Dom, hoje destacado e marcável (espelho).
// ---------------------------------------------------------------------------
function WeekGrid({
  source,
  color,
  doneKeys,
  today,
  conclude,
}: {
  source: SourceWithItems;
  color: string;
  doneKeys: Set<string>;
  today: Date;
  conclude: ReturnType<typeof useConcludeSession>["conclude"];
}) {
  const { t } = useTranslation();
  const baseMon = mondayOf(today);

  // Sessões ainda SEM dia — ao trocar de "sequência" pra "dias fixos", nenhuma pode sumir da tela
  // (auditoria §6 #29: "trocar de modo some com os treinos"). Trocar o modo NUNCA apaga sessão; as
  // que não têm dia ficam aqui, visíveis e rotuladas, com o caminho pra escolher os dias no editar.
  const dayless = workoutRotation(source.items).filter((r) => workoutDows(r.item).length === 0);

  return (
    <section>
      <div className="wkt-sec-cap" role="heading" aria-level={2}>
        {t("workout.weekLabel")}
      </div>
      {dayless.length > 0 && (
        <div className="wkt-nodays" role="note">
          <span className="wkt-nodays-cap">{t("workout.noDayYet")}</span>
          <div className="wkt-nodays-list">
            {dayless.map((r) => (
              <span key={r.item.id} className="wkt-week-tag" style={{ "--wkt-color": color } as React.CSSProperties}>
                <span className="wkt-letter wkt-letter--sm">{r.letter}</span>
                {r.item.title}
              </span>
            ))}
          </div>
          <span className="wkt-nodays-hint">{t("workout.noDayHint")}</span>
        </div>
      )}
      <div className="wkt-week">
        {DOWS.map((_, i) => {
          const cell = addDays(baseMon, i);
          const isToday = sameDay(cell, today);
          const lines = workoutForDate(source, source.items, doneKeys, cell);
          return (
            <div
              key={i}
              className="wkt-week-col"
              data-today={isToday ? "1" : "0"}
              style={{ "--wkt-color": color } as React.CSSProperties}
            >
              <div className="wkt-week-day">{t(`calendar.weekdayShort.${cell.getDay()}`)}</div>
              <div className="wkt-week-body">
                {/* dia sem treino = DESCANSO declarado (parte do plano), nunca vazio-que-parece-buraco */}
                {lines.length === 0 && <span className="wkt-week-rest">{t("workout.restShort")}</span>}
                {lines.map((ln) =>
                  isToday ? (
                    <button
                      key={ln.source_key}
                      type="button"
                      className="wkt-week-tag wkt-week-tag--live"
                      data-done={ln.done ? "1" : "0"}
                      onClick={() => conclude(ln.item.id, sessionEntries(ln.item), isoDay(cell), !ln.done)}
                    >
                      <span className="wkt-letter wkt-letter--sm">{ln.letter}</span>
                      {ln.item.title}
                    </button>
                  ) : (
                    <span key={ln.item.id} className="wkt-week-tag">
                      <span className="wkt-letter wkt-letter--sm">{ln.letter}</span>
                      {ln.item.title}
                    </span>
                  ),
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Gerenciador (modo edição): adicionar/remover treinos; no modo fixo, escolher os dias.
// ---------------------------------------------------------------------------
function WorkoutManager({ source, mode }: { source: SourceWithItems; mode: WorkoutMode }) {
  const { t } = useTranslation();
  const addItem = useAddItem(source.id);
  const deleteItem = useDeleteItem(source.id);
  const updateItem = useUpdateItem(source.id);

  const [name, setName] = useState("");
  const [focus, setFocus] = useState("");
  const [days, setDays] = useState<number[]>([]);

  const rotation = useMemo(() => workoutRotation(source.items), [source.items]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const title = name.trim();
    if (!title) return;
    const payload: Record<string, unknown> = {};
    if (focus.trim()) payload.focus = focus.trim();
    if (mode === "fixed" && days.length) payload.dow = [...days].sort((a, b) => a - b);
    addItem.mutate({ title, kind: "workout", payload });
    setName("");
    setFocus("");
    setDays([]);
  };

  const toggleDay = (d: number) => setDays((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]));

  // Reordena as sessões (a rotação/letra A→B→C deriva da posição): troca a position de dois
  // vizinhos. Reusa a mesma mecânica de mover da lista de compras (mutação estreita, CONTRACTS §10).
  const move = (idx: number, dir: -1 | 1) => {
    const j = idx + dir;
    if (j < 0 || j >= rotation.length) return;
    const a = rotation[idx]!.item,
      b = rotation[j]!.item;
    updateItem.mutate({ itemId: a.id, position: b.position });
    updateItem.mutate({ itemId: b.id, position: a.position });
  };

  // Salva a edição de uma sessão: renomeia + foco; no modo fixo também os dias. Preserva o resto
  // do payload (ex.: label). No modo sequência os dias são irrelevantes → não mexe em payload.dow.
  const saveSession = (item: SourceItem, title: string, focusVal: string, dowsVal: number[]) => {
    const payload: Record<string, unknown> = { ...item.payload };
    if (focusVal.trim()) payload.focus = focusVal.trim();
    else delete payload.focus;
    if (mode === "fixed") {
      if (dowsVal.length) payload.dow = [...dowsVal].sort((a, b) => a - b);
      else delete payload.dow;
    }
    updateItem.mutate({ itemId: item.id, title, payload });
  };

  return (
    <div className="wkt-manage">
      <h3 className="wkt-manage-title">{t("workout.manage")}</h3>

      <ul className="wkt-manage-list">
        {rotation.length === 0 && <li className="wkt-manage-empty">{t("workout.empty")}</li>}
        {rotation.map((r, idx) => (
          <WorkoutSessionRow
            key={r.item.id}
            item={r.item}
            letter={r.letter}
            mode={mode}
            isFirst={idx === 0}
            isLast={idx === rotation.length - 1}
            onMove={(dir) => move(idx, dir)}
            onSave={(title, focusVal, dowsVal) => saveSession(r.item, title, focusVal, dowsVal)}
            onDelete={() => deleteItem.mutate(r.item.id)}
          />
        ))}
      </ul>

      <form className="wkt-add" onSubmit={submit}>
        <input
          className="wkt-add-name"
          value={name}
          placeholder={t("workout.fieldName")}
          onChange={(e) => setName(e.target.value)}
        />
        <input
          className="wkt-add-focus"
          value={focus}
          placeholder={t("workout.fieldFocus")}
          onChange={(e) => setFocus(e.target.value)}
        />
        {mode === "fixed" && (
          <div className="wkt-add-days" role="group" aria-label={t("workout.fieldDays")}>
            {DOWS.map((d) => (
              <button
                key={d}
                type="button"
                className="wkt-day-pill"
                data-active={days.includes(d) ? "1" : "0"}
                onClick={() => toggleDay(d)}
              >
                {t(`calendar.weekdayShort.${d}`)}
              </button>
            ))}
          </div>
        )}
        <button type="submit" className="wkt-add-btn" disabled={!name.trim()}>
          + {t("workout.add")}
        </button>
      </form>
    </div>
  );
}

// Uma sessão do treino, editável inline (T5): RENOMEIA (o setup prometia "é só renomear" e não
// entregava), edita foco e — no modo fixo — os dias; reordena (↑/↓) mudando a letra A→B→C. REUSA
// os mesmos campos/chips do form de adicionar.
function WorkoutSessionRow({
  item,
  letter,
  mode,
  isFirst,
  isLast,
  onMove,
  onSave,
  onDelete,
}: {
  item: SourceItem;
  letter: string;
  mode: WorkoutMode;
  isFirst: boolean;
  isLast: boolean;
  onMove: (dir: -1 | 1) => void;
  onSave: (title: string, focus: string, dows: number[]) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(item.title);
  const [focus, setFocus] = useState(typeof item.payload.focus === "string" ? item.payload.focus : "");
  const [days, setDays] = useState<number[]>(workoutDows(item));
  const editRowRef = useRef<HTMLLIElement | null>(null);

  // No celular, abrir a edição a partir de uma lista longa costumava deixar o primeiro campo
  // colado no rodapé da viewport (o autofocus fazia o navegador rolar só o suficiente para
  // enxergá-lo). Reposicionamos a linha inteira depois da montagem, deixando o formulário e
  // seus botões como uma unidade legível e alcançável.
  useEffect(() => {
    if (!editing || !window.matchMedia("(max-width: 40rem)").matches) return;
    const frame = window.requestAnimationFrame(() => {
      editRowRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [editing]);

  const start = () => {
    setName(item.title);
    setFocus(typeof item.payload.focus === "string" ? item.payload.focus : "");
    setDays(workoutDows(item));
    setEditing(true);
  };
  const save = () => {
    const ti = name.trim();
    if (!ti) return;
    onSave(ti, focus, days);
    setEditing(false);
  };
  const toggleDay = (d: number) => setDays((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]));

  if (editing) {
    return (
      <li ref={editRowRef} className="wkt-manage-item wkt-mi--edit">
        <span className="wkt-letter wkt-letter--sm">{letter}</span>
        <div className="wkt-mi-editform">
          <input
            className="wkt-add-name"
            autoFocus
            value={name}
            placeholder={t("workout.fieldName")}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") save();
              if (e.key === "Escape") setEditing(false);
            }}
          />
          <input
            className="wkt-add-focus"
            value={focus}
            placeholder={t("workout.fieldFocus")}
            onChange={(e) => setFocus(e.target.value)}
          />
          {mode === "fixed" && (
            <div className="wkt-add-days" role="group" aria-label={t("workout.fieldDays")}>
              {DOWS.map((d) => (
                <button
                  key={d}
                  type="button"
                  className="wkt-day-pill"
                  data-active={days.includes(d) ? "1" : "0"}
                  onClick={() => toggleDay(d)}
                >
                  {t(`calendar.weekdayShort.${d}`)}
                </button>
              ))}
            </div>
          )}
          <div className="wkt-mi-editactions">
            <button type="button" className="wkt-add-btn" disabled={!name.trim()} onClick={save}>
              {t("common.save")}
            </button>
            <button type="button" className="wkt-mi-cancel" onClick={() => setEditing(false)}>
              {t("common.cancel")}
            </button>
          </div>
        </div>
      </li>
    );
  }

  const f = typeof item.payload.focus === "string" ? item.payload.focus : "";
  const dows = workoutDows(item);
  return (
    <li className="wkt-manage-item">
      <span className="wkt-mi-reorder">
        <button
          type="button"
          className="wkt-mi-move"
          disabled={isFirst}
          aria-label={t("workout.moveUp")}
          title={t("workout.moveUp")}
          onClick={() => onMove(-1)}
        >
          ↑
        </button>
        <button
          type="button"
          className="wkt-mi-move"
          disabled={isLast}
          aria-label={t("workout.moveDown")}
          title={t("workout.moveDown")}
          onClick={() => onMove(1)}
        >
          ↓
        </button>
      </span>
      <span className="wkt-letter wkt-letter--sm">{letter}</span>
      <button type="button" className="wkt-mi-body wkt-mi-bodybtn" title={t("workout.editSession")} onClick={start}>
        <span className="wkt-name">{item.title}</span>
        {f && <span className="wkt-focus">{f}</span>}
        {mode === "fixed" && (
          <span className="wkt-mi-days">
            {dows.length === 0 ? t("workout.noDays") : dows.map((d) => t(`calendar.weekdayShort.${d}`)).join(" · ")}
          </span>
        )}
      </button>
      <button
        type="button"
        className="wkt-mi-edit"
        aria-label={t("workout.editSession")}
        title={t("workout.editSession")}
        onClick={start}
      >
        <PenGlyph size={16} />
      </button>
      <ConfirmDelete
        triggerClassName="wkt-mi-del"
        label={t("workout.delete")}
        question={t("source.confirmDeleteItem")}
        confirmLabel={t("areas.delete")}
        onConfirm={onDelete}
      />
    </li>
  );
}
