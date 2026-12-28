// src/features/workout/WorkoutRunning.tsx — REGISTRO ADAPTADO por modalidade (D7). Para os esportes
// de "log por sessão" (corrida, natação, ciclismo, coletivo, outro) — o oposto da Academia
// (séries/carga). Cada sessão vira um card onde você registra o que fez HOJE, com os campos que a
// modalidade pede: corrida = distância·tempo·(RITMO min/km); ciclismo = distância·tempo·(VELOCIDADE
// km/h — nenhum ciclista lê o pedal em min/km, TR1); natação = distância(m)·tempo·(RITMO /100m, não
// /km, TR2)·estilo (texto livre); coletivo/outro = duração·nota. Valores em item_flags; feito na
// chave de sessão. Mesma gramática, só o vocabulário muda — "o registro toma a forma do que você
// pratica".

import { useTranslation } from "react-i18next";
import { workoutRotation, workoutDows, workoutMode, pacePerKm, speedKmH, pacePer100m } from "@shared/workout";
import { sourceKey } from "@shared/keys";
import { useItemFlags, useSetFlag } from "@/lib/completion";
import { measurementSystemForRegion } from "@shared/region";
import type { SourceWithItems } from "@/lib/sources";
import type { CSSProperties } from "react";
import { useAuth } from "@/lib/auth";
import { useConcludeSession } from "./useConcludeSession";

interface Field {
  flag: string;
  labelKey: string;
  unit: string;
}
// campos numéricos por modalidade (labelKey → i18n workout.*)
const FIELDS: Record<string, Field[]> = {
  running: [
    { flag: "dist", labelKey: "rDist", unit: "km" },
    { flag: "time", labelKey: "rTime", unit: "min" },
  ],
  cycling: [
    { flag: "dist", labelKey: "rDist", unit: "km" },
    { flag: "time", labelKey: "rTime", unit: "min" },
  ],
  swimming: [
    { flag: "dist", labelKey: "rDist", unit: "m" },
    { flag: "time", labelKey: "rTime", unit: "min" },
  ],
  team: [{ flag: "dur", labelKey: "rDur", unit: "min" }],
  other: [{ flag: "dur", labelKey: "rDur", unit: "min" }],
};
const PACE = new Set(["running"]); // ritmo derivado, min/km
const SPEED = new Set(["cycling"]); // velocidade derivada, km/h — nunca min/km (TR1)
const PACE100 = new Set(["swimming"]); // ritmo derivado, por 100m — não por km (TR2)
const DERIVED = new Set([...PACE, ...SPEED, ...PACE100]); // mostra algum valor calculado (dica de registro)
const NOTE = new Set(["team", "other"]); // ganha um campo de nota livre
const STYLE = new Set(["swimming"]); // ganha um campo de estilo livre (crawl, peito, costas… — TR2)
const KM_PER_MILE = 1.609344;
const METRES_PER_YARD = 0.9144;

function compactNumber(value: number, digits: number): string {
  return Number(value.toFixed(digits)).toString();
}

/** Distância fica canônica (km/m) nas flags; só a máscara regional muda. */
export function workoutDistanceForDisplay(value: string, modality: string, imperial: boolean): string {
  const parsed = Number(value);
  if (!value || !Number.isFinite(parsed) || !imperial) return value;
  return modality === "swimming" ? compactNumber(parsed / METRES_PER_YARD, 1) : compactNumber(parsed / KM_PER_MILE, 2);
}

export function workoutDistanceToCanonical(value: string, modality: string, imperial: boolean): string {
  const parsed = Number(value.trim().replace(",", "."));
  if (!Number.isFinite(parsed)) return value.trim();
  if (!imperial) return compactNumber(parsed, 3);
  return modality === "swimming" ? compactNumber(parsed * METRES_PER_YARD, 1) : compactNumber(parsed * KM_PER_MILE, 3);
}

export function WorkoutRunning({
  source,
  modality,
  occ,
  today,
  doneKeys,
}: {
  source: SourceWithItems;
  modality: string;
  occ: string;
  today: Date;
  doneKeys: Set<string>;
}) {
  const { t, i18n } = useTranslation();
  const imperial = measurementSystemForRegion(useAuth().data?.region) === "imperial";
  const concludeSession = useConcludeSession(source.id);
  const flags = useItemFlags(source.id);
  const setFlag = useSetFlag(source.id);
  const color = source.color ?? "var(--accent)";
  const rotation = workoutRotation(source.items);
  const dow = today.getDay();
  const fixed = workoutMode(source) === "fixed";
  const fields = (FIELDS[modality] ?? FIELDS.other).map((field) =>
    field.flag === "dist" ? { ...field, unit: imperial ? (modality === "swimming" ? "yd" : "mi") : field.unit } : field,
  );

  const flagOf = (sessionId: string, flag: string) =>
    flags.data?.get(sourceKey(source.id, occ, sessionId))?.get(flag) ?? "";
  const commit = (sessionId: string, flag: string, value: string) =>
    setFlag.mutate({ source_key: sourceKey(source.id, occ, sessionId), flag, value: value.trim() || null });

  return (
    <div className="wkt wkt-flag wkt-run" style={{ "--wkt-color": color } as CSSProperties}>
      <p className="wkt-run-hint">{DERIVED.has(modality) ? t("workout.runHint") : t("workout.logHint")}</p>
      {rotation.map((r) => {
        const sid = r.item.id;
        const focus = typeof r.item.payload.focus === "string" ? r.item.payload.focus : "";
        const isToday = fixed ? workoutDows(r.item).includes(dow) : false;
        const done = doneKeys.has(sourceKey(source.id, occ, sid));
        const displayDistance = workoutDistanceForDisplay(flagOf(sid, "dist"), modality, imperial);
        const pace = PACE.has(modality) ? pacePerKm(Number(displayDistance), Number(flagOf(sid, "time"))) : "";
        const speed = SPEED.has(modality)
          ? speedKmH(Number(displayDistance), Number(flagOf(sid, "time")), i18n.language)
          : "";
        const pace100 = PACE100.has(modality) ? pacePer100m(Number(displayDistance), Number(flagOf(sid, "time"))) : "";
        return (
          <article key={sid} className="wkt-run-card" data-today={isToday ? "1" : "0"} data-done={done ? "1" : "0"}>
            <div className="wkt-run-head">
              <h3 className="wkt-run-name">{r.item.title}</h3>
              {isToday && <span className="wkt-run-today">{t("workout.now")}</span>}
            </div>
            {focus && <p className="wkt-run-focus">{focus}</p>}
            <div className="wkt-run-fields">
              {fields.map((f) => {
                const raw = flagOf(sid, f.flag);
                const v = f.flag === "dist" ? workoutDistanceForDisplay(raw, modality, imperial) : raw;
                return (
                  <label key={f.flag} className="wkt-run-f">
                    {t(`workout.${f.labelKey}`)}
                    <span className="wkt-run-input">
                      <input
                        key={`${imperial ? "i" : "m"}:${v}`}
                        inputMode="decimal"
                        defaultValue={v}
                        onBlur={(e) => {
                          if (e.target.value === v) return;
                          commit(
                            sid,
                            f.flag,
                            f.flag === "dist"
                              ? workoutDistanceToCanonical(e.target.value, modality, imperial)
                              : e.target.value,
                          );
                        }}
                      />
                      <i>{f.unit}</i>
                    </span>
                  </label>
                );
              })}
              {PACE.has(modality) && (
                <div className="wkt-run-f">
                  {t("workout.rPace")}
                  <span className="wkt-run-pace">{pace ? `${pace} ${imperial ? "/mi" : "/km"}` : "—"}</span>
                </div>
              )}
              {SPEED.has(modality) && (
                <div className="wkt-run-f">
                  {t("workout.rSpeed")}
                  <span className="wkt-run-pace">
                    {speed ? `${speed} ${imperial ? "mph" : t("workout.rSpeedUnit")}` : "—"}
                  </span>
                </div>
              )}
              {PACE100.has(modality) && (
                <div className="wkt-run-f">
                  {t("workout.rPace")}
                  <span className="wkt-run-pace">
                    {pace100 ? `${pace100} ${imperial ? "/100 yd" : t("workout.rPace100Unit")}` : "—"}
                  </span>
                </div>
              )}
            </div>
            {NOTE.has(modality) && (
              <label className="wkt-run-note">
                {t("workout.rNote")}
                <input
                  defaultValue={flagOf(sid, "note")}
                  onBlur={(e) => {
                    if (e.target.value !== flagOf(sid, "note")) commit(sid, "note", e.target.value);
                  }}
                />
              </label>
            )}
            {STYLE.has(modality) && (
              <label className="wkt-run-note">
                {t("workout.rStyle")}
                <input
                  defaultValue={flagOf(sid, "style")}
                  onBlur={(e) => {
                    if (e.target.value !== flagOf(sid, "style")) commit(sid, "style", e.target.value);
                  }}
                />
              </label>
            )}
            <button
              type="button"
              className="wkt-run-done"
              data-done={done ? "1" : "0"}
              onClick={() => concludeSession.conclude(sid, [], occ, !done)}
            >
              {done ? t("workout.doneToday") : t("workout.markLogged")}
            </button>
          </article>
        );
      })}
    </div>
  );
}
