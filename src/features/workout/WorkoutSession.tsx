// src/features/workout/WorkoutSession.tsx: the panel of ONE workout session (Phase B, "Living Plan" direction). The
// exercises (payload.entries) become cards with ONE ROW PER SET: weight × reps recorded one by one (item_flags on
// the key `sessão:exercício:sN`) + the set's ✓ (completion, the SAME key). Checking a set does NOT advance the
// rotation; only "Concluir treino" (the session key) does.
//
// WHY A ROW PER SET (and not the square + one load per day): the old format stored ONE value per (day, exercise)
// and no reps done, so drop sets, pyramids and ramps did not fit, and "what I did" was never recorded, only what
// was prescribed. See the header of shared/workoutLog.ts for the full argument and the invariant that protects the
// rotation.
//
// Nothing is written without an EXPLICIT ACT: the suggested values are a PLACEHOLDER (ghost). Tapping ✓ on an empty
// set materializes the ghost and checks at once ([[eutimea-empty-ghost]]).

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  executedSheet,
  setKey,
  entryDoneCount,
  prescription,
  suggestedExercises,
  mmss,
  restTimerEnabled,
  type WorkoutEntry,
} from "@shared/workout";
import { buildWorkoutLog, dayLog, daysBefore, formatSets, setSuggestion } from "@shared/workoutLog";
import { sourceKey } from "@shared/keys";
import { useToggleCompletion, useItemFlags, useSetFlag } from "@/lib/completion";
import { useUpdateItem, type SourceWithItems } from "@/lib/sources";
import { useConcludeSession } from "./useConcludeSession";
import { useLearned } from "@/lib/useLearned";
import { dateFromIso } from "@/lib/dates";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { measurementSystemForRegion } from "@shared/region";
import { useAuth } from "@/lib/auth";
import { PenGlyph } from "@/components/PenGlyph";

const newEntryId = () => "e" + Math.random().toString(36).slice(2, 8);
const toNum = (v: string): number | undefined => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : undefined;
};
const toLoad = (v: string): number | undefined => {
  if (!v.trim()) return undefined;
  const n = Number(v.trim().replace(",", "."));
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

type EntryDraft = {
  name: string;
  target: string;
  sets: string;
  repMin: string;
  repMax: string;
  unit: string;
  load: string;
  restSec: string;
  rir: string;
  cue: string;
  alt: string;
};
const draftFromEntry = (e: WorkoutEntry): EntryDraft => ({
  name: e.name,
  target: e.target ?? "",
  sets: String(e.sets),
  repMin: e.repMin == null ? "" : String(e.repMin),
  repMax: e.repMax == null ? "" : String(e.repMax),
  unit: e.unit ?? "kg",
  load: e.load == null ? "" : String(e.load),
  restSec: e.restSec == null ? "" : String(e.restSec),
  rir: e.rir == null ? "" : String(e.rir),
  cue: e.cue ?? "",
  alt: e.alt ?? "",
});
const blankEntryDraft = (unit: string, name = ""): EntryDraft => ({
  name,
  target: "",
  sets: "",
  repMin: "",
  repMax: "",
  unit,
  load: "",
  restSec: "",
  rir: "",
  cue: "",
  alt: "",
});

function EntryEdit({
  entry,
  initial,
  onSave,
  onClose,
  onRemove,
  t,
}: {
  entry?: WorkoutEntry;
  initial: EntryDraft;
  onSave: (draft: EntryDraft) => Promise<void>;
  onClose: () => void;
  onRemove?: () => void;
  t: (key: string) => string;
}) {
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const change = (key: keyof EntryDraft) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setDraft((d) => ({ ...d, [key]: e.target.value }));
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (savingRef.current) return;
    const sets = toNum(draft.sets),
      min = toNum(draft.repMin),
      max = toNum(draft.repMax);
    if (
      !draft.name.trim() ||
      !sets ||
      sets < 1 ||
      sets > 12 ||
      (min == null && max == null) ||
      (min != null && min < 0) ||
      (max != null && max < 0) ||
      (min != null && max != null && min > max)
    ) {
      setError(t("workout.validation"));
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
      onClose();
    } catch {
      setError(t("workout.saveError"));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  return (
    <form className="wkt-ex-form" onSubmit={save} noValidate>
      <label className="wkt-f">
        {t("workout.fName")}
        <input autoFocus value={draft.name} onChange={change("name")} />
      </label>
      <label className="wkt-f">
        {t("workout.fTarget")}
        <input value={draft.target} onChange={change("target")} />
      </label>
      <div className="wkt-f-row">
        <label className="wkt-f sm">
          {t("workout.fSets")}
          <input inputMode="numeric" value={draft.sets} onChange={change("sets")} />
        </label>
        <label className="wkt-f sm">
          {t("workout.fRepMin")}
          <input inputMode="numeric" value={draft.repMin} onChange={change("repMin")} />
        </label>
        <label className="wkt-f sm">
          {t("workout.fRepMax")}
          <input inputMode="numeric" value={draft.repMax} onChange={change("repMax")} />
        </label>
      </div>
      <div className="wkt-f-row">
        <label className="wkt-f sm">
          {t("workout.fUnit")}
          <select value={draft.unit} onChange={change("unit")}>
            <option value="kg">kg</option>
            <option value="lb">lb</option>
          </select>
        </label>
        <label className="wkt-f sm">
          {t("workout.fLoad")}
          <input inputMode="decimal" value={draft.load} onChange={change("load")} />
        </label>
        <label className="wkt-f sm">
          {t("workout.fRest")}
          <input inputMode="numeric" value={draft.restSec} onChange={change("restSec")} />
        </label>
      </div>
      <label className="wkt-f sm">
        {t("workout.fRir")}
        <input inputMode="numeric" value={draft.rir} onChange={change("rir")} />
      </label>
      <label className="wkt-f">
        {t("workout.fCue")}
        <input value={draft.cue} onChange={change("cue")} />
      </label>
      <label className="wkt-f">
        {t("workout.fAlt")}
        <input value={draft.alt} onChange={change("alt")} />
      </label>
      {error && (
        <p className="wkt-f-error" role="alert">
          {error}
        </p>
      )}
      <div className="wkt-f-actions">
        <button type="submit" className="wkt-f-done" disabled={saving}>
          {t("common.save")}
        </button>
        <button type="button" className="wkt-mi-cancel" disabled={saving} onClick={onClose}>
          {t("common.cancel")}
        </button>
        {entry && onRemove && (
          <ConfirmDelete
            onConfirm={onRemove}
            label={t("workout.removeExercise")}
            triggerLabel={t("workout.removeExercise")}
            triggerClassName="wkt-ex-del"
            question={t("workout.confirmRemoveExercise")}
          />
        )}
      </div>
    </form>
  );
}

export function WorkoutSession({
  source,
  item,
  entries,
  occ,
  doneKeys,
}: {
  source: SourceWithItems;
  item: { id: string; title: string; payload: Record<string, unknown> };
  entries: WorkoutEntry[];
  occ: string;
  doneKeys: Set<string>;
}) {
  const { t, i18n } = useTranslation();
  const region = useAuth().data?.region;
  const defaultUnit: "kg" | "lb" = measurementSystemForRegion(region) === "imperial" ? "lb" : "kg";
  const toggle = useToggleCompletion("");
  const flags = useItemFlags(source.id);
  const setFlag = useSetFlag(source.id);
  const updateItem = useUpdateItem(source.id);
  const concludeSession = useConcludeSession(source.id);
  const rirTeach = useLearned("workout-rir"); // 2b: the RIR note retires and comes back via "?"
  const sid = item.id;
  const [addName, setAddName] = useState("");
  const [adding, setAdding] = useState(false);

  // ── Rest TIMER: DISCREET countdown, inline on the exercise (client-only, nothing in D1). ONE at a time (checking
  // another set replaces it); zero = it DISAPPEARS quietly, no sound or alarm (no vibration, [[philosophy]]
  // anti-nag). Opt-out via config.rest_timer === false. ──
  const restOn = restTimerEnabled(source);
  const [timer, setTimer] = useState<{ exId: string; endsAt: number; left: number } | null>(null);
  useEffect(() => {
    if (!timer) return;
    if (!restOn) {
      setTimer(null);
      return;
    }
    // A suspended tab must not lengthen the prescribed rest.
    const tick = () =>
      setTimer((tm) => {
        if (!tm) return null;
        const left = Math.max(0, Math.ceil((tm.endsAt - Date.now()) / 1000));
        return left > 0 ? { ...tm, left } : null;
      });
    const interval = setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [timer?.endsAt, restOn]);
  const startTimer = (exId: string, sec: number) => {
    if (restOn && sec > 0) setTimer({ exId, endsAt: Date.now() + sec * 1000, left: sec });
  };

  // ── THE LOG: an index exId → day → sets, built in ONE pass over the source flags + the done-keys (reads the
  // per-set format AND the legacy one-value-per-day load). Previously each exercise scanned the whole Map: O(N×F)
  // per render. ──
  const log = useMemo(
    () => buildWorkoutLog(source.id, sid, flags.data, doneKeys),
    [source.id, sid, flags.data, doneKeys],
  );
  const ghostOf = (e: WorkoutEntry, j: number) =>
    setSuggestion(log, e.id, occ, j, { load: e.load, repMin: e.repMin, repMax: e.repMax });
  const setsToday = (e: WorkoutEntry) => dayLog(log, e.id, occ)?.sets;
  const recOf = (e: WorkoutEntry, j: number) => setsToday(e)?.find((s) => s.n === j);
  const writeSet = (e: WorkoutEntry, j: number, flag: "load" | "reps", value: string | null) =>
    setFlag.mutate({ source_key: setKey(source.id, occ, sid, e.id, j), flag, value });

  // ── check a set. On a STILL EMPTY set, ✓ materializes the ghost (what is gray in the field) and checks at once:
  // one tap, phone in hand, between sets. Unchecking NEVER deletes what was recorded (the value is information; the
  // check is something else). ──
  const markSet = (e: WorkoutEntry, j: number, next: boolean, row: HTMLLIElement | null) => {
    if (next) {
      const rec = recOf(e, j);
      const ghost = ghostOf(e, j);
      // Blur already started the write, but the flags may not have updated yet. The mounted fields keep that value
      // until the ack; do not write the ghost over it.
      const enteredLoad = row?.querySelector<HTMLInputElement>('input[name="load"]')?.value.trim();
      const enteredReps = row?.querySelector<HTMLInputElement>('input[name="reps"]')?.value.trim();
      if (!rec?.load && !enteredLoad && ghost.load) writeSet(e, j, "load", ghost.load);
      if (!rec?.reps && !enteredReps && ghost.reps) writeSet(e, j, "reps", ghost.reps);
    }
    toggle.mutate({ source_key: setKey(source.id, occ, sid, e.id, j), done: next });
    if (next && e.restSec) startTimer(e.id, e.restSec);
  };

  // ── "before": the last sessions of this exercise, as TEXT. Collapsed per exercise. ──
  const [openBefore, setOpenBefore] = useState<Record<string, boolean>>({});
  const fmtDay = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, { weekday: "short", day: "2-digit", month: "2-digit" }).format(
      dateFromIso(iso),
    );

  // ── conclude the session (checks the SESSION key → advances the rotation) ──
  const sessKey = sourceKey(source.id, occ, sid);
  const sessionDone = doneKeys.has(sessKey);
  // The summary of a completed day reads the EXECUTED plan (the snapshot saved on conclusion); without a snapshot
  // (days from before this rule), the current plan.
  const summaryEntries: { id: string; name: string }[] = executedSheet(source.id, occ, sid, flags.data) ?? entries;

  // ── exercise editing (behind Editar): PATCH of the session payload ──
  const writeEntries = (next: WorkoutEntry[]) =>
    updateItem.mutate({ itemId: sid, payload: { ...item.payload, entries: next } });
  const addNamed = (name: string) => {
    setAddName(name.trim());
    setAdding(true);
  };
  const addEntry = () => {
    setAddName("");
    setAdding(true);
  };
  // ghost suggestions only when the session is empty (autocomplete pattern: accept over it or type your own)
  const ghosts = entries.length === 0 ? suggestedExercises(item, i18n.language) : [];
  const removeEntry = (id: string) => writeEntries(entries.filter((e) => e.id !== id));
  const [editingId, setEditingId] = useState<string | null>(null);

  return (
    <section className="wkt-sess" aria-label={item.title}>
      {!adding && (
        <div className="wkt-sess-tools">
          <button type="button" className="wkt-ex-add" onClick={addEntry}>
            {t("workout.addExercise")}
          </button>
        </div>
      )}
      {/* ONE bar for rest and conclude: floats above the tab bar on mobile and stays at the top on wide screens.
         The timer is discreet: tapping skips, "+15" extends, zero disappears quietly. */}
      <div className="wkt-session-action" data-timer={timer ? "1" : "0"}>
        {timer && (
          <div className="wkt-resttimer" role="timer" aria-live="off">
            <button
              type="button"
              className="wkt-resttimer-skip"
              aria-label={t("workout.restSkipAria")}
              onClick={() => setTimer(null)}
            >
              <span className="wkt-resttimer-w">{t("workout.rest")}</span>
              <span className="wkt-resttimer-t">{mmss(timer.left)}</span>
            </button>
            <button
              type="button"
              className="wkt-resttimer-plus"
              aria-label={t("workout.plus15Aria")}
              onClick={() =>
                setTimer((tm) =>
                  tm
                    ? {
                        ...tm,
                        endsAt: tm.endsAt + 15000,
                        left: Math.max(0, Math.ceil((tm.endsAt + 15000 - Date.now()) / 1000)),
                      }
                    : tm,
                )
              }
            >
              {t("workout.plus15")}
            </button>
          </div>
        )}
        <button
          type="button"
          className="wkt-conclude"
          data-done={sessionDone ? "1" : "0"}
          aria-pressed={sessionDone}
          disabled={concludeSession.pending}
          onClick={() => {
            setTimer(null);
            concludeSession.conclude(sid, entries, occ, !sessionDone);
          }}
        >
          {sessionDone ? t("workout.doneToday") : t("workout.concludeSession")}
        </button>
      </div>
      {adding && (
        <EntryEdit
          initial={blankEntryDraft(defaultUnit, addName)}
          onSave={async (draft) => {
            const entry: WorkoutEntry = {
              id: newEntryId(),
              order: entries.length,
              name: draft.name.trim(),
              sets: Number(draft.sets),
              repMin: toNum(draft.repMin),
              repMax: toNum(draft.repMax),
              unit: draft.unit || undefined,
              load: toLoad(draft.load),
              restSec: toNum(draft.restSec),
              rir: toNum(draft.rir),
              target: draft.target.trim() || undefined,
              cue: draft.cue.trim() || undefined,
              alt: draft.alt.trim() || undefined,
            };
            await updateItem.mutateAsync({ itemId: sid, payload: { ...item.payload, entries: [...entries, entry] } });
          }}
          onClose={() => {
            setAdding(false);
            setAddName("");
          }}
          t={t}
        />
      )}
      {/* 2b: session name + focus (groups) moved to the SINGLE WorkoutView header (it was the 3rd repeated
         "Superior"). Only the plan stays here: exercises + conclude. */}
      {entries.length === 0 ? (
        // ghosts only when the session NAME suggests a family (otherwise the app would be guessing in a void).
        // Without a suggestion the legend does not show, only the "new exercise" field below.
        ghosts.length > 0 ? (
          <div className="wkt-sess-suggest">
            <p className="wkt-sess-suggest-cap">{t("workout.suggestCap")}</p>
            <div className="wkt-ghosts">
              {ghosts.map((name) => (
                <button key={name} type="button" className="wkt-ghost" onClick={() => addNamed(name)}>
                  <span className="wkt-ghost-plus" aria-hidden="true">
                    +
                  </span>
                  {name}
                </button>
              ))}
            </div>
          </div>
        ) : null
      ) : (
        entries.map((e, i) => {
          const doneCount = entryDoneCount(source.id, occ, sid, e, doneKeys);
          const full = doneCount >= e.sets;
          // "before": the last sessions of this exercise as text. Pure information: no arrow, no record, no goal,
          // no progress color.
          const before = daysBefore(log, e.id, occ, 5);
          const openB = !!openBefore[e.id];
          const unit = e.unit || "kg";
          return (
            <article key={e.id} className="wkt-ex" data-done={full ? "1" : "0"}>
              <div className="wkt-ex-head">
                <span className="wkt-ex-num">{String(i + 1).padStart(2, "0")}</span>
                <div className="wkt-ex-title">
                  <h3 className="wkt-ex-name">{e.name}</h3>
                  {/* Rest and RIR as TEXT under the name. Rest stays clickable (starts the timer), but quiet; RIR
                     is just the note. */}
                  <div className="wkt-ex-meta">
                    <span className="wkt-ex-presc">{prescription(e)}</span>
                    {e.restSec ? (
                      <button
                        type="button"
                        className="wkt-rest"
                        disabled={!restOn}
                        onClick={() => startTimer(e.id, e.restSec!)}
                      >
                        {t("workout.rest")} {mmss(e.restSec)}
                      </button>
                    ) : null}
                    {e.rir != null && <span className="wkt-rir">RIR {e.rir}</span>}
                  </div>
                </div>
                {/* information that the sets are closed, never a celebration: same ✓ as the rest of the plan
                   (line 258), not the ritual star of Today/cycle matrix. ✦ is exclusive to those two screens
                   (STEP 3.5 of the redesign). */}
                {full && (
                  <span className="wkt-ex-check" aria-hidden="true">
                    ✓
                  </span>
                )}
                {editingId !== e.id && (
                  <div className="wkt-ex-edittools">
                    <button
                      type="button"
                      className="wkt-ex-editbtn"
                      aria-label={t("workout.editExercise")}
                      title={t("workout.editExercise")}
                      onClick={() => setEditingId(e.id)}
                    >
                      <PenGlyph size={16} />
                    </button>
                    <ConfirmDelete
                      onConfirm={() => removeEntry(e.id)}
                      label={t("workout.removeExercise")}
                      triggerClassName="wkt-ex-del"
                      question={t("workout.confirmRemoveExercise")}
                    />
                  </div>
                )}
              </div>
              {editingId === e.id && (
                <EntryEdit
                  entry={e}
                  initial={draftFromEntry(e)}
                  onSave={async (draft) => {
                    await updateItem.mutateAsync({
                      itemId: sid,
                      payload: {
                        ...item.payload,
                        entries: entries.map((current) =>
                          current.id === e.id
                            ? {
                                ...current,
                                ...({
                                  ...draft,
                                  sets: Number(draft.sets),
                                  repMin: toNum(draft.repMin),
                                  repMax: toNum(draft.repMax),
                                  load: toLoad(draft.load),
                                  restSec: toNum(draft.restSec),
                                  rir: toNum(draft.rir),
                                  name: draft.name.trim(),
                                  target: draft.target.trim() || undefined,
                                  cue: draft.cue.trim() || undefined,
                                  alt: draft.alt.trim() || undefined,
                                } as WorkoutEntry),
                              }
                            : current,
                        ),
                      },
                    });
                  }}
                  onClose={() => setEditingId(null)}
                  onRemove={() => {
                    removeEntry(e.id);
                    setEditingId(null);
                  }}
                  t={t}
                />
              )}
              {e.target && <p className="wkt-ex-target">{e.target}</p>}
              <div className="wkt-ex-rule" aria-hidden="true" />
              {/* ONE ROW PER SET: weight × reps + ✓. The fields start EMPTY with the suggested value in gray
                 (placeholder, never defaultValue): ✓ on an empty row materializes the gray and checks along with
                 it. The `key` follows the saved value so the uncontrolled field reflects the materialization
                 without becoming parallel state (§1). */}
              <div className="wkt-set-heading" aria-hidden="true">
                <span>{t("workout.setColumn")}</span>
                <span>
                  {t("workout.fLoad")} · {unit}
                </span>
                <span>{t("workout.repsColumn")}</span>
                <span>{t("workout.doneColumn")}</span>
              </div>
              <ol className="wkt-setlist">
                {Array.from({ length: e.sets }, (_, j) => {
                  const on = doneKeys.has(setKey(source.id, occ, sid, e.id, j));
                  const rec = recOf(e, j);
                  const ghost = ghostOf(e, j);
                  return (
                    <li key={j} className="wkt-setrow" data-done={on ? "1" : "0"}>
                      <span className="wkt-set-n" aria-hidden="true">
                        {j + 1}
                      </span>
                      <label className="wkt-cell">
                        <input
                          key={`l${rec?.load ?? ""}`}
                          className="wkt-cell-in"
                          name="load"
                          inputMode="decimal"
                          maxLength={8}
                          defaultValue={rec?.load ?? ""}
                          placeholder={ghost.load ?? ""}
                          aria-label={`${t("workout.setLoadAria", { n: j + 1 })} (${unit})`}
                          onBlur={(ev) => {
                            const v = ev.target.value.trim();
                            if (v !== (rec?.load ?? "")) writeSet(e, j, "load", v || null);
                          }}
                        />
                      </label>
                      <label className="wkt-cell wkt-cell--reps">
                        <input
                          key={`r${rec?.reps ?? ""}`}
                          className="wkt-cell-in"
                          name="reps"
                          inputMode="numeric"
                          maxLength={4}
                          defaultValue={rec?.reps ?? ""}
                          placeholder={ghost.reps ?? ""}
                          aria-label={t("workout.setRepsAria", { n: j + 1 })}
                          onBlur={(ev) => {
                            const v = ev.target.value.trim();
                            if (v !== (rec?.reps ?? "")) writeSet(e, j, "reps", v || null);
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        className="wkt-set-check"
                        aria-pressed={on}
                        aria-label={t("workout.setN", { n: j + 1 })}
                        onClick={(ev) => markSet(e, j, !on, ev.currentTarget.closest("li"))}
                      >
                        <span className="wkt-check-box" aria-hidden="true">
                          {on ? "✓" : ""}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
              {/* "before", collapsed: the last session's line stays visible (no hollow button) and the tap opens
                 the last 5, as text. No chart, no arrow, no record. */}
              {before.length > 0 && (
                <div className="wkt-before">
                  <button
                    type="button"
                    className="wkt-before-toggle"
                    aria-expanded={openB}
                    onClick={() => setOpenBefore((o) => ({ ...o, [e.id]: !o[e.id] }))}
                  >
                    <span className="wkt-before-cap">{t("workout.lastTime")}</span>
                    <span className="wkt-before-day">{fmtDay(before[0]!.occ)}</span>
                    <span className="wkt-before-sets">{formatSets(before[0]!)}</span>
                  </button>
                  {openB && (
                    <div className="wkt-before-list">
                      <p className="wkt-before-listcap">{t("workout.before")}</p>
                      <ul className="wkt-before-items">
                        {before.map((d) => (
                          <li key={d.occ} className="wkt-before-item">
                            <span className="wkt-before-day">{fmtDay(d.occ)}</span>
                            <span className="wkt-before-sets">{formatSets(d)}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
              {e.cue && <p className="wkt-ex-cue">{e.cue}</p>}
              {e.alt && (
                <p className="wkt-ex-alt">
                  {t("workout.busyAlt")} <b>{e.alt}</b>
                </p>
              )}
            </article>
          );
        })
      )}

      {/* 2b: the RIR explanation retires after the 1st visits; a quiet "?" reopens it. */}
      {entries.some((e) => e.rir != null) && (
        <div className="wkt-legend-row">
          {rirTeach.teaching && <p className="wkt-legend">{t("workout.rirLegend")}</p>}
          {rirTeach.learned && (
            <button
              type="button"
              className="wkt-help"
              aria-expanded={rirTeach.reveal}
              aria-label={t("workout.rirLegend")}
              onClick={rirTeach.toggleReveal}
            >
              ?
            </button>
          )}
        </div>
      )}

      {/* conclude the day's workout: checks the SESSION (advances the loop). Calm, information. */}
      <div className="wkt-sess-foot">
        {/* Concluding stops being a toggle and nothing more: the SUMMARY gives back what was recorded, exercise
           by exercise. Factual and quiet: no tonnage (kg×reps is a scoreboard), no "3/5", no duration, no
           comparison, no congratulations. An exercise with no record gets a dash: never "0", never red, not
           doing does not become a failure with its own shape. */}
        {sessionDone && summaryEntries.length > 0 && (
          <div className="wkt-summary">
            <p className="wkt-summary-cap">{t("workout.summaryCap")}</p>
            <ul className="wkt-summary-list">
              {summaryEntries.map((e) => {
                const d = dayLog(log, e.id, occ);
                return (
                  <li key={e.id} className="wkt-summary-item">
                    <span className="wkt-summary-name">{e.name}</span>
                    <span className="wkt-summary-sets">{(d && formatSets(d)) || "—"}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
