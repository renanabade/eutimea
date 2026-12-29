// src/features/workout/WorkoutView.tsx: `workout` source (gym / workouts).
//
// Two modes (config.mode): "sequence" (A→B→C… rotation that advances with each completed session; the app shows the
// NEXT one, and missing a day does not mess up the order) and "fixed" (workout tied to weekdays). Checking is by
// DATE (mirror via source_key) and hits the same key as the Today card (CONTRACTS §1–2).

import { withoutPause } from "@shared/routinePause";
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

const DOWS = [1, 2, 3, 4, 5, 6, 0]; // Monday → Sunday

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

  // today's workout(s), already with key + state: the SAME source the Today card uses.
  const todayLines = workoutForDate(withoutPause(source), source.items, keys, today);
  const nextIndex = n > 0 ? workoutSequenceIndex(source, source.items, keys, today) : 0;

  // FLAGSHIP (Phase B): the OPEN session (the one you are doing). Default = the next in the rotation (sequence) or
  // today's (fixed). The tabs switch which session you view/log; checking sets and logging load ALWAYS happens on
  // TODAY (occ).
  const occ = isoDay(today);
  const defaultId =
    mode === "sequence" ? rotation[nextIndex]?.item.id : (todayLines[0]?.item.id ?? rotation[0]?.item.id);
  const [activeIdRaw, setActiveId] = useState<string | null>(null);
  const activeId = activeIdRaw && rotation.some((r) => r.item.id === activeIdRaw) ? activeIdRaw : defaultId;
  const activeLine = rotation.find((r) => r.item.id === activeId);
  const activeEntries = useMemo(() => (activeLine ? sessionEntries(activeLine.item) : []), [activeLine]);

  // 2b, "3 headers → 1": one header block instead of strip + tabs + session name.
  const hasExercises = rotation.some((r) => sessionEntries(r.item).length > 0);
  const revez = useLearned("workout-revez", 3, hasExercises); // the rotation note retires and comes back via "?"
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

  // "Train another plan today" (#90 C2): with the current session done, the next one becomes today's current; the
  // anchor stores the ones done that day and the loop starts counting per session.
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
  // Training days of the rotation (#90 C1). None or all = every day.
  const trainingDays = workoutTrainingDays(source);
  const toggleTrainingDay = (day: number) => {
    const current = trainingDays ?? [];
    const next = current.includes(day) ? current.filter((d) => d !== day) : [...current, day];
    const config = { ...source.config };
    if (next.length === 0 || next.length === 7) delete config.training_days;
    else config.training_days = [...next].sort();
    updateSource.mutate({ id: source.id, config });
  };

  // "See previous days": READ-ONLY history of already completed sessions (dates < today), derived from
  // completion_log (mirror, CONTRACTS §1/§4), with no parallel state. Factual, never a scoreboard (CRITERIOS §3):
  // it is "what you have already trained", with no count, streak or comparison. Hidden behind a calm tap so it does
  // not compete with what is ahead.
  const [showPast, setShowPast] = useState(false);

  // Retro-checking: check a FORGOTTEN session from a past day (audit §6 #29). The rotation depends on it: "next"
  // derives from completedSessionsBefore, so checking yesterday ADVANCES the loop (unblocks the "next workout").
  // Window of the last 7 days (excluding today), most recent first; each day shows the session that was "up" (via
  // workoutForDate) and checks on that date's key.
  const [showRetro, setShowRetro] = useState(false);
  // phase 2 of the end of Editar (2026-07-25): managing sessions/split/mode is a quiet DISCLOSURE
  const [manage, setManage] = useState(false);
  // Editar closes on session change and on Esc: it was about the previous session (#90 C4).
  useEffect(() => {
    setManage(false);
    setChangingCurrent(false);
  }, [activeId]);
  useEffect(() => {
    if (!manage) return;
    const onKey = (event: KeyboardEvent) => {
      // Esc in a field cancels only the field edit.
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
    // The last 7 days stay in the retro-checkable strip right below; the read-only list shows only history OLDER
    // than that (no overlap, the same session does not appear in two places).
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
      if (parsed.occurrenceKey >= retroFloorIso) continue; // recent (7 days) and today: in the strip/highlight
      const info = letterById.get(parsed.itemKey);
      if (!info) continue; // removed/hidden workout disappears from history (as in the global History)
      out.push({ date: parsed.occurrenceKey, ...info });
    }
    return out.sort((a, b) => b.date.localeCompare(a.date)); // most recent first
  }, [keys, source.id, letterById, today]);
  const fmtSessionDay = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, { weekday: "short", day: "numeric", month: "short" }).format(
      dateFromIso(iso),
    );

  const setMode = (next: WorkoutMode) => {
    if (next === mode) return;
    updateSource.mutate({ id: source.id, config: { ...source.config, mode: next } });
  };
  // rest timer: `config.rest_timer` existed with no UI (it could only be turned off by editing the config). Here it
  // becomes a choice, in the source settings disclosure.
  const restOn = restTimerEnabled(source);
  const setRestTimer = (next: boolean) => {
    if (next === restOn) return;
    updateSource.mutate({ id: source.id, config: { ...source.config, rest_timer: next } });
  };

  // Newborn workout (empty, no mode configured): instead of the raw editor, the guided setup "how do you train?"
  // (modality → split) greets the person. `setup:"pending"` (seeded on creation) keeps the setup mounted UNTIL the
  // final config arrives, with no flash of a wrong mode. The 2nd clause covers the "from scratch" path (empty
  // source still with no mode), without reappearing on an already configured workout left without sessions.
  const needsSetup = source.config.setup === "pending" || (!source.config.mode && rotation.length === 0);
  if (needsSetup) {
    return (
      <div className={`wkt ${styles.page}`}>
        <WorkoutSetup source={source} color={color} />
      </div>
    );
  }

  // LOG ADAPTED to the modality. Only the gym uses sets/load; running, swimming, cycling, team sports and other log
  // per session (distance/time/pace, duration/note…).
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
        {/* On mobile the session picker shares the line with Editar; on wide screens the side list is enough. */}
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
      {/* Switching which workout is up is a rare adjustment: it lives in Editar, with the split and mode. On
         mobile, next to the selector and Editar, the frame did not fit and pushed the page sideways. */}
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
      {/* Change split (N28): switch Full body↔AB↔…↔Free WITHOUT recreating the source, inside Editar.
         Non-destructive merge: increasing seeds only what is missing, decreasing hides the extras (they come
         back), load/history intact. STRUCTURAL choice → lives in Editar (CRITERIOS §2.5). */}
      {manage && <WorkoutDivisionChange source={source} mode={mode} visibleCount={n} />}
      {/* switching sequence↔fixed is a STRUCTURAL choice → lives in the disclosure */}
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
      {/* Rest timer: `config.rest_timer` already existed in the model and could ONLY be turned off by editing the
         config by hand. It becomes a visible choice, but behind the disclosure, because it is a source setting,
         not common use. */}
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
        // "Free" (and every workout with no session) stops being a dead end (audit: "Add it in edit"): an empty
        // state that TEACHES and opens the manager with the add session form right there.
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

          {/* week (fixed mode): overview below */}
          {mode === "fixed" && (
            <WeekGrid source={source} color={color} doneKeys={keys} today={today} conclude={concludeSession.conclude} />
          )}
        </>
      )}

      {/* Retro-checking: "I forgot to check a day". Checks a session from a past day (the rotation uses it to
         ADVANCE the next one). Behind a calm tap, without competing with what is ahead. */}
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
                  const lines = workoutForDate(withoutPause(source), source.items, keys, d);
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

      {/* Previous sessions (read-only): "see previous days" in the workout. Only shows if there are any. */}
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

// --- Guided setup "how do you train?": greets the newborn workout in place of the raw editor. Step 1: MODALITY
// (gym / running / other). Step 2 (gym only): SPLIT. The choice SEEDS the named sessions (data in the person's
// language, CONTRACTS §8) and closes the config (mode + granularity). Running and Other are a short path: one tap
// seeds a sensible start, editable later. ---
// SINGLE ladder by number of sessions (no duplication): the choice is "how many sessions" (the letters). Full body
// (1) → AB (2) → ABC (3) → ABCD (4) → ABCDE (5) → Free (0).
const DIVISIONS: WorkoutDivision[] = ["fullbody", "ab", "abc", "abcd", "abcde", "free"];

/** Default name of a new plan by position (0 → "Treino A"). */
function defaultSessionTitle(t: (key: string, options?: Record<string, unknown>) => string, index: number): string {
  return t("workout.sessionFallback", { letter: workoutLetter(undefined, index) });
}

function WorkoutSetup({ source, color }: { source: SourceWithItems; color: string }) {
  const { t, i18n } = useTranslation();
  const seedWorkout = useSeedWorkout(source.id);
  const [step, setStep] = useState<"modality" | "gym">("modality");
  const [busy, setBusy] = useState(false);
  const style = { "--wkt-color": color } as React.CSSProperties;

  // ATOMIC + IDEMPOTENT seeding in a single call (worker): sessions + final config in one transaction. Repeating
  // (network retry / double click) does NOT duplicate: the guard is setup:"pending". Until the final config arrives
  // the setup stays mounted ("montando…"); only when setup:"pending" is removed does the page switch to the ready
  // workout (no intermediate state).
  const seed = async (kind: WorkoutSetupKind) => {
    if (busy) return;
    setBusy(true);
    const s = workoutSeed(kind, i18n.language);
    // Each plan is born with an editable default name ("Treino A", "Treino B"…), saved in the language of whoever
    // creates it: afterwards it is the person's data (CONTRACTS §8).
    const sessions = s.sessions.map((session, index) => ({
      ...session,
      title: session.title || defaultSessionTitle(t, index),
    }));
    try {
      await seedWorkout.mutateAsync({ mode: s.mode, modality: s.modality, sessions });
    } catch {
      setBusy(false); // allow trying again: the retry is idempotent (does not duplicate)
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

// --- Change split (N28): switch Full body↔AB↔ABC↔ABCD↔ABCDE↔Free WITHOUT recreating the source. Reopens the SAME
// setup ladder, with the current split marked "· atual" and the calm notice that nothing is deleted. The merge is
// NON-DESTRUCTIVE (planDivisionChange): increasing reopens the hidden ones / seeds only what is missing; decreasing
// hides the extras, never deletes, so load and history stay intact and come back if you switch again. Applies with
// the existing narrow mutations (reveal/hide item + change the source mode); new sessions are born as "Treino
// <letter>", editable. Lives behind a calm tap so it does not weigh down Editar. Collapsed by default (the
// "?"/retro pattern). ---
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
    } // already the current one → nothing to switch
    setBusy(true);
    const plan = planDivisionChange(kind, source.items);
    try {
      // 1) reopens the hidden sessions (parallel, does not compute position)
      if (plan.unhide.length)
        await Promise.all(plan.unhide.map((id) => updateItem.mutateAsync({ itemId: id, hidden: false })));
      // 2) creates the missing ones, IN SERIES (position = max+1; in parallel the position would collide →
      //    ambiguous letter)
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
      // 3) hides the extras (never deletes; they come back the same if you switch again)
      if (plan.hide.length)
        await Promise.all(plan.hide.map((id) => updateItem.mutateAsync({ itemId: id, hidden: true })));
      // 4) fixed target (full body): gives days to a session inherited from the sequence that had none, otherwise
      //    it would disappear from the fixed week. Merge into the payload (preserves load/focus/exercises).
      for (const { id, dow } of plan.setDow) {
        const it = source.items.find((i) => i.id === id);
        await updateItem.mutateAsync({ itemId: id, payload: { ...(it?.payload ?? {}), dow } });
      }
      // 5) the mode of the new split (fixed for full body; sequence for the rest)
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

// --- Fixed week ("fixed" mode): Mon..Sun, today highlighted and checkable (mirror). ---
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

  // Sessions still WITHOUT a day: when switching from "sequence" to "fixed days", none may disappear from the
  // screen (audit §6 #29: "switching mode makes the workouts vanish"). Switching mode NEVER deletes a session;
  // those without days stay here, visible and labeled, with the way to pick days in edit.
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
          const lines = workoutForDate(withoutPause(source), source.items, doneKeys, cell);
          return (
            <div
              key={i}
              className="wkt-week-col"
              data-today={isToday ? "1" : "0"}
              style={{ "--wkt-color": color } as React.CSSProperties}
            >
              <div className="wkt-week-day">{t(`calendar.weekdayShort.${cell.getDay()}`)}</div>
              <div className="wkt-week-body">
                {/* a day with no workout = declared REST (part of the plan), never an empty slot that looks like
                   a hole */}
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

// --- Manager (edit mode): add/remove workouts; in fixed mode, pick the days. ---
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

  // Reorders the sessions (the rotation/letter A→B→C derives from position): swaps the position of two neighbors.
  // Reuses the same move mechanics as the shopping list (narrow mutation, CONTRACTS §10).
  const move = (idx: number, dir: -1 | 1) => {
    const j = idx + dir;
    if (j < 0 || j >= rotation.length) return;
    const a = rotation[idx]!.item,
      b = rotation[j]!.item;
    updateItem.mutate({ itemId: a.id, position: b.position });
    updateItem.mutate({ itemId: b.id, position: a.position });
  };

  // Saves a session edit: rename + focus; in fixed mode also the days. Preserves the rest of the payload (e.g.
  // label). In sequence mode the days are irrelevant → payload.dow is not touched.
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

// One workout session, editable inline (T5): RENAMES (the setup promised "just rename it" and did not deliver),
// edits focus and, in fixed mode, the days; reorders (↑/↓), changing the letter A→B→C. REUSES the same fields/chips
// as the add form.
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

  // On mobile, opening the edit from a long list used to leave the first field glued to the bottom of the viewport
  // (autofocus made the browser scroll just enough to see it). We reposition the whole row after mount, leaving the
  // form and its buttons as a readable, reachable unit.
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
