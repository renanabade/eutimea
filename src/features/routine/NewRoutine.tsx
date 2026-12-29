import { useRef, useState, type CSSProperties } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { SourceIcon } from "@/components/SourceIcon";
import { useAddItem, useCreateSource } from "@/lib/sources";
import { ROUTINE_TEMPLATES, type Cadence, type RoutineTemplate } from "./templates";
import styles from "./routine.module.css";

/** One attempt: the ids stay the same on retry, so a dropped connection never creates the routine or a task twice. */
interface Attempt {
  source: string;
  items: Map<number, string>;
  saved: Set<number>;
}

export function NewRoutine({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const create = useCreateSource();
  const add = useAddItem("");
  const [picked, setPicked] = useState<RoutineTemplate | null>(null);
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<Set<number>>(() => new Set());
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const attempt = useRef<Attempt | null>(null);

  const suggestions = picked?.cadence.length ? t(`routine.tpl.${picked.id}.items`).split("|") : [];
  const cadenceLabel = ({ freq, dow }: Cadence) =>
    [
      dow.length ? dow.map((day) => t(`calendar.weekdayShort.${day}`)).join(" · ") : t("cycle.everyDay"),
      freq === "quinzenal" || freq === "mensal" ? t(`cycle.freq.${freq}`) : "",
    ]
      .filter(Boolean)
      .join(" · ");

  const pick = (template: RoutineTemplate) => {
    attempt.current = null;
    setPicked(template);
    setName(t(`routine.tpl.${template.id}.name`));
    setChosen(new Set());
    setFailed(false);
  };

  const save = async () => {
    const title = name.trim();
    if (!picked || !title || pending) return;
    setPending(true);
    setFailed(false);
    const run = (attempt.current ??= { source: crypto.randomUUID(), items: new Map(), saved: new Set() });
    try {
      const { source } = await create.mutateAsync({
        request_id: run.source,
        type: picked.type,
        title,
        color: picked.color,
        config: picked.config,
        category_ids: [],
      });
      for (const index of [...chosen].sort((a, b) => a - b)) {
        if (run.saved.has(index)) continue;
        const cadence = picked.cadence[index]!;
        const request = run.items.get(index) ?? crypto.randomUUID();
        run.items.set(index, request);
        await add.mutateAsync({
          targetSourceId: source.id,
          request_id: request,
          title: suggestions[index]!,
          kind: "chore",
          payload: { dow: cadence.dow, freq: cadence.freq, cycle: "" },
        });
        run.saved.add(index);
      }
      onClose();
      void navigate({ to: "/source/$sourceId", params: { sourceId: source.id } });
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };

  if (!picked)
    return (
      <div className={styles.new}>
        <p className={styles.newLead}>{t("routine.pickTemplate")}</p>
        <div className={styles.templates}>
          {ROUTINE_TEMPLATES.map((template) => (
            <button
              key={template.id}
              type="button"
              className={styles.template}
              style={{ "--row-color": template.color } as CSSProperties}
              onClick={() => pick(template)}
            >
              <span className={styles.icon} aria-hidden="true">
                <SourceIcon type={template.type} size={22} />
              </span>
              <span className={styles.copy}>
                <strong>{t(`routine.tpl.${template.id}.name`)}</strong>
                <small>{t(`routine.tpl.${template.id}.blurb`)}</small>
              </span>
            </button>
          ))}
        </div>
        <button type="button" className="eut-btn-outline" onClick={onClose}>
          {t("common.cancel")}
        </button>
      </div>
    );

  return (
    <form
      className={styles.new}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label className={styles.field}>
        <span>{t("routine.name")}</span>
        <input
          className={styles.input}
          value={name}
          maxLength={160}
          disabled={pending || !!attempt.current}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      {suggestions.length > 0 && (
        <fieldset className={styles.suggestions} disabled={pending}>
          <legend>{t("routine.suggestions")}</legend>
          {suggestions.map((title, index) => (
            <label key={title} className={styles.suggestion}>
              <input
                type="checkbox"
                checked={chosen.has(index)}
                onChange={() =>
                  setChosen((current) => {
                    const next = new Set(current);
                    if (!next.delete(index)) next.add(index);
                    return next;
                  })
                }
              />
              <span>
                {title}
                <small>{cadenceLabel(picked.cadence[index]!)}</small>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {failed && (
        <p className={styles.error} role="alert">
          {t("first.saveError")}
        </p>
      )}
      <div className={styles.actions}>
        <button type="submit" className="eut-btn-solid" disabled={pending || !name.trim()}>
          {t(pending ? "common.loading" : "routine.create")}
        </button>
        <button type="button" className="eut-btn-outline" disabled={pending} onClick={() => setPicked(null)}>
          {t("areas.create2.back")}
        </button>
      </div>
    </form>
  );
}
