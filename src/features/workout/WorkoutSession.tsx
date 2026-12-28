// src/features/workout/WorkoutSession.tsx — o painel de UMA sessão de treino (Fase B, direção
// "Ficha Viva"). Os exercícios (payload.entries) viram cards com uma LINHA POR SÉRIE: peso × reps
// registrados um a um (item_flags na chave `sessão:exercício:sN`) + o ✓ da série (completion, a
// MESMA chave). Marcar uma série NÃO avança a rotação — só "Concluir treino" (a chave de sessão).
//
// POR QUE LINHA POR SÉRIE (e não o quadrado + uma carga por dia): o formato antigo guardava UM
// valor por (dia, exercício) e nenhuma repetição feita — dropset, pirâmide e rampa não cabiam, e
// "o que eu fiz" nunca era gravado, só o que estava prescrito. Ver o cabeçalho de
// shared/workoutLog.ts pro argumento inteiro e pra invariante que protege a rotação.
//
// Nada é gravado sem ATO EXPLÍCITO: os valores sugeridos são PLACEHOLDER (fantasma) — tocar o ✓
// numa série vazia materializa o fantasma e marca de uma vez ([[eutimea-empty-ghost]]).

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
  const rirTeach = useLearned("workout-rir"); // 2b: a nota do RIR se aposenta e volta pelo "?"
  const sid = item.id;
  const [addName, setAddName] = useState("");
  const [adding, setAdding] = useState(false);

  // ── CRONÔMETRO de descanso: contador regressivo DISCRETO, inline no exercício (client-only, nada
  //    no D1). UM de cada vez (marcar outra série substitui); zero = SOME quieto, sem som nem alarme
  //    (nada de vibração — [[philosophy]] anti-nag). Opt-out por config.rest_timer === false. ──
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

  // ── O REGISTRO: um índice exId → dia → séries, montado em UMA passada sobre as flags da fonte
  //    + as done-keys (lê o formato por série E a carga legada de um valor por dia). Antes cada
  //    exercício varria o Map inteiro — O(N×F) por render. ──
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

  // ── marcar uma série. Numa série AINDA VAZIA, o ✓ materializa o fantasma (o que está cinza no
  //    campo) e marca de uma vez — um toque só, celular na mão, entre séries. Desmarcar NUNCA
  //    apaga o que foi registrado (o valor é informação; a marca é outra coisa). ──
  const markSet = (e: WorkoutEntry, j: number, next: boolean, row: HTMLLIElement | null) => {
    if (next) {
      const rec = recOf(e, j);
      const ghost = ghostOf(e, j);
      // Blur já iniciou a escrita, mas as flags podem ainda não ter atualizado.
      // Os campos montados preservam esse valor até o ack; não gravar o fantasma por cima.
      const enteredLoad = row?.querySelector<HTMLInputElement>('input[name="load"]')?.value.trim();
      const enteredReps = row?.querySelector<HTMLInputElement>('input[name="reps"]')?.value.trim();
      if (!rec?.load && !enteredLoad && ghost.load) writeSet(e, j, "load", ghost.load);
      if (!rec?.reps && !enteredReps && ghost.reps) writeSet(e, j, "reps", ghost.reps);
    }
    toggle.mutate({ source_key: setKey(source.id, occ, sid, e.id, j), done: next });
    if (next && e.restSec) startTimer(e.id, e.restSec);
  };

  // ── "antes": as últimas sessões deste exercício, em TEXTO. Recolhido por exercício. ──
  const [openBefore, setOpenBefore] = useState<Record<string, boolean>>({});
  const fmtDay = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, { weekday: "short", day: "2-digit", month: "2-digit" }).format(
      dateFromIso(iso),
    );

  // ── concluir a sessão (marca a chave de SESSÃO → avança a rotação) ──
  const sessKey = sourceKey(source.id, occ, sid);
  const sessionDone = doneKeys.has(sessKey);
  // O resumo de um dia concluído lê a ficha EXECUTADA (a foto gravada ao concluir); sem foto (dias
  // de antes desta regra), a ficha atual.
  const summaryEntries: { id: string; name: string }[] = executedSheet(source.id, occ, sid, flags.data) ?? entries;

  // ── edição de exercícios (atrás do Editar): PATCH do payload da sessão ──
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
  // sugestões-fantasma só quando a sessão está vazia (padrão autocomplete — aceita por cima ou digita o seu)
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
      {/* UMA barra para o descanso e o concluir: flutua sobre a barra de abas no celular e fica
            no alto no largo. O cronômetro é discreto: tocar pula, "+15" estende, zero some quieto. */}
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
      {/* 2b: nome da sessão + foco (grupos) migraram pro cabeçalho ÚNICO do WorkoutView (era o 3º
          "Superior" repetido). Aqui fica só a ficha: exercícios + concluir. */}
      {entries.length === 0 ? (
        // fantasmas só quando o NOME da sessão sugere uma família (senão o app estaria chutando num
        // vazio). Sem sugestão, a legenda não aparece — só o campo "novo exercício" abaixo.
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
          // "antes": as últimas sessões deste exercício em texto. Informação pura — sem seta, sem
          // recorde, sem meta, sem cor de progresso.
          const before = daysBefore(log, e.id, occ, 5);
          const openB = !!openBefore[e.id];
          const unit = e.unit || "kg";
          return (
            <article key={e.id} className="wkt-ex" data-done={full ? "1" : "0"}>
              <div className="wkt-ex-head">
                <span className="wkt-ex-num">{String(i + 1).padStart(2, "0")}</span>
                <div className="wkt-ex-title">
                  <h3 className="wkt-ex-name">{e.name}</h3>
                  {/* Descanso e RIR em TEXTO sob o nome. O descanso segue clicável (dispara o
                      cronômetro), mas quieto; RIR é só a nota. */}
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
                {/* informação de que as séries fecharam, nunca celebração: mesmo ✓ do resto da
                    ficha (linha 258), não a estrela ritual do Hoje/matriz do ciclo — ✦ é exclusiva
                    dessas duas telas (ETAPA 3.5 do redesign). */}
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
              {/* UMA LINHA POR SÉRIE: peso × reps + o ✓. Os campos nascem VAZIOS com o valor
                  sugerido em cinza (placeholder, nunca defaultValue) — o ✓ numa linha vazia
                  materializa o cinza e marca junto. O `key` acompanha o valor gravado pro campo
                  não-controlado refletir a materialização sem virar estado paralelo (§1). */}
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
              {/* "antes" — recolhido: a linha da última sessão fica à vista (nada de botão oco) e
                  o toque abre as últimas 5, em texto. Sem gráfico, sem seta, sem recorde. */}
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

      {/* 2b: a explicação do RIR se aposenta depois das 1ªs visitas; um "?" quieto a reabre. */}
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

      {/* concluir o treino do dia — marca a SESSÃO (avança a volta). Calmo, informação. */}
      <div className="wkt-sess-foot">
        {/* Concluir deixa de ser um toggle e nada mais: o RESUMO devolve o que ficou registrado,
            exercício por exercício. Factual e quieto — sem tonelagem (kg×reps é placar), sem
            "3/5", sem duração, sem comparação, sem parabéns. Exercício sem registro leva um
            travessão: nunca "0", nunca vermelho — não fazer não vira falha com forma própria. */}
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
