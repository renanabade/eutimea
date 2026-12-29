import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { GLOBAL_SCENARIO_TYPES, type Category } from "@shared/types";
import { useCategories, useCreateCategory, useUpdateCategory, useDeleteCategory } from "@/lib/categories";
import { useDeleteSource, useUpdateSource, useUpdateItem, sourceColor, type SourceWithItems } from "@/lib/sources";
import { useScenarios } from "@/lib/scenarios";
import { useSourceLinks } from "@/features/source/SourceLinks";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { DeleteSource } from "@/features/source/DeleteSource";
import { useModalA11y } from "@/lib/useModalA11y";
import { SourceIcon } from "@/components/SourceIcon";
import { ObjectMenu } from "@/components/ObjectMenu";
import { ColorPicker, FolderGlyph, nextCategoryColor, sourceWhisper, NewSourceForm } from "./AreaShared";
import { areaParentOptions, categoryPath } from "./areasModel";
import legacyStyles from "./areas.module.css";
import styles from "./workspace.module.css";

type Target =
  | { kind: "area"; area?: Category; parentId?: string | null }
  | { kind: "source"; source: SourceWithItems; moveOnly?: boolean }
  | { kind: "newSource"; area?: Category; galleryId?: string };
const Management = createContext<{ open: (target: Target) => void; editingAreaId?: string } | null>(null);
export function useAreaManagement() {
  const context = useContext(Management);
  if (!context) throw new Error("Area management requires its provider");
  return context;
}

export function AreaManagementProvider({
  children,
  onAreaDeleted,
}: {
  children: ReactNode;
  onAreaDeleted?: (area: Category) => void;
}) {
  const { t } = useTranslation();
  const categories = useCategories();
  const [target, setTarget] = useState<Target | null>(null),
    [notice, setNotice] = useState("");
  const open = useCallback((next: Target) => {
    setNotice("");
    setTarget(next);
  }, []);
  const close = () => setTarget(null);
  const saved = () => {
    setNotice(t("areas.manage.saved"));
    close();
  };
  // Overlay notice that disappears by itself: it does not push the page (#90 B11).
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  return (
    <Management.Provider value={{ open, editingAreaId: target?.kind === "area" ? target.area?.id : undefined }}>
      {notice && (
        <p className={styles.notice} role="status">
          {notice}
        </p>
      )}
      {children}
      {target?.kind === "area" && (
        <AreaEditor
          key={target.area?.id ?? "new"}
          area={target.area}
          parentId={target.parentId}
          onClose={close}
          onSaved={saved}
          onDeleted={(area) => {
            setNotice(t("areas.manage.areaRemoved"));
            close();
            onAreaDeleted?.(area);
          }}
        />
      )}
      {target?.kind === "source" && (
        <SourceEditor
          key={target.source.id}
          source={target.source}
          moveOnly={target.moveOnly}
          onClose={close}
          onSaved={saved}
          onDeleted={() => {
            setNotice(t("areas.manage.sourceRemoved"));
            close();
          }}
        />
      )}
      {target?.kind === "newSource" && (
        <NewSourceForm
          categoryId={target.area?.id ?? null}
          categoryName={target.area?.name}
          initialGalleryId={target.galleryId}
          categoryOptions={(categories.data ?? []).map((area) => ({
            id: area.id,
            name: categoryPath(categories.data ?? [], area.id),
          }))}
          onDone={close}
        />
      )}
    </Management.Provider>
  );
}

function EditorDialog({
  title,
  busy,
  onClose,
  children,
}: {
  title: string;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const id = useId(),
    ref = useModalA11y<HTMLDivElement>(() => {
      if (!busy) onClose();
    });
  useEffect(
    () => () => {
      requestAnimationFrame(() => {
        if (document.activeElement === document.body)
          document.querySelector<HTMLElement>("[data-area-focus-target]")?.focus();
      });
    },
    [],
  );
  return createPortal(
    <div
      className={`${legacyStyles.page} ${styles.backdrop}`}
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className={styles.dialog}
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        aria-busy={busy}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <header>
          <h2 id={id}>{title}</h2>
          <button
            type="button"
            disabled={busy}
            className={styles.close}
            aria-label={t("common.close")}
            onClick={onClose}
          >
            ×
          </button>
        </header>
        {children}
      </div>
    </div>,
    document.body,
  );
}

function Palette({ value, onChange }: { value: string | null; onChange: (value: string | null) => void }) {
  const { t } = useTranslation();
  return (
    <div className={styles.palette}>
      <ColorPicker value={value} onChange={onChange} />
      <button type="button" aria-pressed={value === null} onClick={() => onChange(null)}>
        {t("areas.manage.defaultColor")}
      </button>
    </div>
  );
}

function AreaEditor({
  area,
  parentId,
  onClose,
  onSaved,
  onDeleted,
}: {
  area?: Category;
  parentId?: string | null;
  onClose: () => void;
  onSaved: () => void;
  onDeleted: (area: Category) => void;
}) {
  const { t } = useTranslation();
  const categories = useCategories();
  const create = useCreateCategory(),
    update = useUpdateCategory(),
    remove = useDeleteCategory();
  const [name, setName] = useState(area?.name ?? ""),
    [color, setColor] = useState(area ? area.color : nextCategoryColor(categories.data ?? []));
  const [parent, setParent] = useState(area?.parent_id ?? parentId ?? ""),
    [hidden, setHidden] = useState(!!area?.hidden);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(false),
    [confirming, setConfirming] = useState(false);
  const running = useRef(false),
    nameId = useId(),
    parentLabel = useId();
  const parents = areaParentOptions(categories.data ?? [], area?.id);
  const act = async (deleting = false) => {
    if (running.current || (!deleting && !name.trim())) return;
    running.current = true;
    setBusy(true);
    setError(false);
    try {
      if (deleting && area) {
        await remove.mutateAsync(area.id);
        onDeleted(area);
      } else {
        const data = { name: name.trim(), color, parent_id: parent || null };
        if (area) await update.mutateAsync({ id: area.id, ...data, hidden });
        else await create.mutateAsync(data);
        onSaved();
      }
    } catch {
      setError(true);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return (
    <EditorDialog title={t(area ? "areas.manage.editArea" : "areas.manage.newArea")} busy={busy} onClose={onClose}>
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          void act();
        }}
      >
        <fieldset disabled={busy}>
          <label htmlFor={nameId}>{t("areas.manage.name")}</label>
          <input
            id={nameId}
            autoFocus
            value={name}
            maxLength={120}
            required
            onChange={(event) => setName(event.target.value)}
          />
          <label htmlFor={parentLabel}>{t("areas.manage.parent")}</label>
          <select id={parentLabel} value={parent} onChange={(event) => setParent(event.target.value)}>
            <option value="">{t("areas.manage.root")}</option>
            {parents.map((parentArea) => (
              <option key={parentArea.id} value={parentArea.id}>
                {categoryPath(categories.data ?? [], parentArea.id)}
              </option>
            ))}
          </select>
          <div>
            <span className={styles.label}>{t("areas.color")}</span>
            <Palette value={color} onChange={setColor} />
          </div>
          {area && (
            <label className={styles.checkbox}>
              <input type="checkbox" checked={hidden} onChange={(event) => setHidden(event.target.checked)} />
              {t("areas.manage.hideArea")}
            </label>
          )}
          {error && (
            <p className={styles.error} role="alert">
              {t("first.saveError")}
            </p>
          )}
          <div className={styles.formActions}>
            <button type="button" onClick={onClose}>
              {t("common.cancel")}
            </button>
            <button type="submit" className={styles.primary} disabled={!name.trim()}>
              {busy ? t("common.loading") : t(area ? "common.save" : "areas.create")}
            </button>
          </div>
        </fieldset>
      </form>
      {area && (
        <Removal
          busy={busy}
          confirming={confirming}
          setConfirming={setConfirming}
          label={t("areas.deleteArea")}
          help={t("areas.manage.deleteAreaHelp")}
          onRemove={() => void act(true)}
        />
      )}
    </EditorDialog>
  );
}

export function SourceEditor({
  source,
  moveOnly = false,
  onClose,
  onSaved,
  onDeleted,
}: {
  source: SourceWithItems;
  moveOnly?: boolean;
  onClose: () => void;
  onSaved: () => void;
  onDeleted: () => void;
}) {
  const { t } = useTranslation();
  const categories = useCategories();
  const scenarios = useScenarios();
  const update = useUpdateSource(),
    remove = useDeleteSource();
  const { linkedSectionId, taskSource } = useSourceLinks(source);
  const updateTask = useUpdateItem(taskSource?.id ?? "");
  const linkedTasks = (taskSource?.items ?? []).filter(
    (item) => linkedSectionId && item.payload.section === linkedSectionId && item.payload.state !== "trashed",
  );
  const [name, setName] = useState(source.title),
    [color, setColor] = useState(source.color),
    [selected, setSelected] = useState(source.category_ids.slice());
  const [scenario, setScenario] = useState(source.scenario_id ?? ""),
    [hidden, setHidden] = useState(source.hidden),
    [archived, setArchived] = useState(!!source.archived_at);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(false),
    [confirming, setConfirming] = useState(false);
  const running = useRef(false),
    nameId = useId(),
    scenarioId = useId();
  const canMoveRoutine = !GLOBAL_SCENARIO_TYPES.includes(source.type) && !!scenarios.data?.length;
  const act = async (deleting = false, trashTasks = false) => {
    if (running.current || source.shared_role === "member" || (!deleting && !moveOnly && !name.trim())) return;
    running.current = true;
    setBusy(true);
    setError(false);
    try {
      if (deleting) {
        if (trashTasks)
          for (const item of linkedTasks)
            await updateTask.mutateAsync({
              itemId: item.id,
              payload: { ...item.payload, section: "", state: "trashed" },
            });
        if (source.type === "reading_list")
          await update.mutateAsync({
            id: source.id,
            category_ids: [],
            config: { ...source.config, reading_shelf_archived: true },
          });
        else await remove.mutateAsync(source.id);
        onDeleted();
      } else {
        await update.mutateAsync(
          moveOnly
            ? { id: source.id, category_ids: selected }
            : {
                id: source.id,
                title: name.trim(),
                color,
                category_ids: selected,
                hidden,
                archived,
                ...(canMoveRoutine ? { scenario_id: scenario || null } : {}),
              },
        );
        onSaved();
      }
    } catch {
      setError(true);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return (
    <EditorDialog title={moveOnly ? t("areas.moveTo") : t("areas.manage.editSource")} busy={busy} onClose={onClose}>
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          void act();
        }}
      >
        <fieldset disabled={busy}>
          {moveOnly ? (
            <p className={styles.movingName}>{source.title}</p>
          ) : (
            <>
              <label htmlFor={nameId}>{t("areas.manage.name")}</label>
              <input
                id={nameId}
                autoFocus
                value={name}
                maxLength={160}
                required
                onChange={(event) => setName(event.target.value)}
              />
              <div>
                <span className={styles.label}>{t("areas.color")}</span>
                <Palette value={color} onChange={setColor} />
              </div>
            </>
          )}
          <fieldset className={styles.memberships}>
            <legend>{t("areas.title")}</legend>
            <p>{t("areas.manage.membershipHelp")}</p>
            {(categories.data ?? []).length ? (
              (categories.data ?? []).map((area) => (
                <label key={area.id} className={styles.checkbox}>
                  <input
                    type="checkbox"
                    checked={selected.includes(area.id)}
                    onChange={(event) =>
                      setSelected((ids) =>
                        event.target.checked ? [...ids, area.id] : ids.filter((id) => id !== area.id),
                      )
                    }
                  />
                  {categoryPath(categories.data ?? [], area.id)}
                </label>
              ))
            ) : (
              <p>{t("areas.manage.noAreas")}</p>
            )}
          </fieldset>
          {!moveOnly && (
            <>
              {canMoveRoutine && (
                <>
                  <label htmlFor={scenarioId}>{t("scenario.label")}</label>
                  <select id={scenarioId} value={scenario} onChange={(event) => setScenario(event.target.value)}>
                    <option value="">{t("scenario.base")}</option>
                    {scenarios.data?.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </>
              )}
              <label className={styles.checkbox}>
                <input type="checkbox" checked={hidden} onChange={(event) => setHidden(event.target.checked)} />
                {t("areas.manage.hideSource")}
              </label>
              <label className={styles.checkbox}>
                <input type="checkbox" checked={archived} onChange={(event) => setArchived(event.target.checked)} />
                {t("areas.manage.archiveSource")}
              </label>
            </>
          )}
          {error && (
            <p className={styles.error} role="alert">
              {t("first.saveError")}
            </p>
          )}
          <div className={styles.formActions}>
            <button type="button" onClick={onClose}>
              {t("common.cancel")}
            </button>
            <button type="submit" className={styles.primary} disabled={!moveOnly && !name.trim()}>
              {busy ? t("common.loading") : t("common.save")}
            </button>
          </div>
        </fieldset>
      </form>
      {!moveOnly && (
        <Removal
          busy={busy}
          confirming={confirming}
          setConfirming={setConfirming}
          label={t(source.type === "reading_list" ? "reading.removeShelf" : "areas.deleteSource")}
          help={t(
            source.type === "reading_list"
              ? "reading.removeShelfConfirm"
              : linkedTasks.length
                ? "areas.confirmDeleteSourceTasks"
                : "areas.confirmDeleteSource",
          )}
          confirmLabel={linkedTasks.length ? t("tasks.keepTasks") : undefined}
          alternative={
            linkedTasks.length ? t("tasks.deleteSectionWithTasks", { count: linkedTasks.length }) : undefined
          }
          onRemove={() => void act(true)}
          onAlternative={() => void act(true, true)}
        />
      )}
    </EditorDialog>
  );
}

function Removal({
  busy,
  confirming,
  setConfirming,
  label,
  help,
  confirmLabel,
  alternative,
  onRemove,
  onAlternative,
}: {
  busy: boolean;
  confirming: boolean;
  setConfirming: (value: boolean) => void;
  label: string;
  help: string;
  confirmLabel?: string;
  alternative?: string;
  onRemove: () => void;
  onAlternative?: () => void;
}) {
  const { t } = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null),
    confirm = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirming) confirm.current?.focus();
  }, [confirming]);
  return (
    <div className={styles.removal}>
      {confirming ? (
        <div role="group" aria-label={label}>
          <p>{help}</p>
          <div className={styles.formActions}>
            <button ref={confirm} type="button" disabled={busy} className={styles.danger} onClick={onRemove}>
              {confirmLabel ?? t("areas.delete")}
            </button>
            {alternative && (
              <button type="button" disabled={busy} className={styles.danger} onClick={onAlternative}>
                {alternative}
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setConfirming(false);
                requestAnimationFrame(() => trigger.current?.focus());
              }}
            >
              {t("common.cancel")}
            </button>
          </div>
        </div>
      ) : (
        <button ref={trigger} type="button" disabled={busy} onClick={() => setConfirming(true)}>
          {label}
        </button>
      )}
    </div>
  );
}

export function AreaSourceRow({ source, displayName }: { source: SourceWithItems; displayName?: string }) {
  const { t } = useTranslation();
  const { open } = useAreaManagement();
  const name = displayName ?? (source.title.trim() || t("tasks.untitled"));
  const preview = sourceWhisper(source);
  // The type only appears when it says something the name does not ("Shopping" under "Market", not "Workout" under
  // "Workout").
  const type = t(`source.type.${source.type}`);
  const meta = [
    type.trim().toLocaleLowerCase() === name.trim().toLocaleLowerCase() ? "" : type,
    source.owner_name && source.shared_role === "member" ? source.owner_name : "",
    source.hidden ? t("areas.manage.hidden") : "",
    source.archived_at ? t("areas.manage.archived") : "",
  ].filter(Boolean);
  return (
    <li
      className={styles.row}
      data-hidden={source.hidden || undefined}
      style={{ "--row-color": sourceColor(source) } as CSSProperties}
    >
      <Link
        className={styles.rowLink}
        to="/source/$sourceId"
        params={{ sourceId: source.id }}
        aria-label={t("areas.manage.openSource") + " · " + name}
      >
        <span className={styles.icon} aria-hidden="true">
          <SourceIcon type={source.type} size={20} />
        </span>
        <div className={styles.rowCopy}>
          <h3>{name}</h3>
          {meta.length > 0 && <p>{meta.join(" · ")}</p>}
          {preview && <p className={styles.preview}>{preview}</p>}
        </div>
      </Link>
      {/* Management in the usual "⋯": the row is left for opening the source, without two buttons per item. */}
      {source.shared_role !== "member" && (
        <div className={styles.rowActions}>
          <ObjectMenu ariaLabel={t("areas.options") + " · " + name}>
            {(close) => (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="eut-omenu-item"
                  onClick={() => {
                    close();
                    open({ kind: "source", source });
                  }}
                >
                  {t("areas.manage.edit")}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="eut-omenu-item"
                  onClick={() => {
                    close();
                    open({ kind: "source", source, moveOnly: true });
                  }}
                >
                  {t("areas.moveTo")}
                </button>
                <DeleteSource source={source} onDeleted={close} />
              </>
            )}
          </ObjectMenu>
        </div>
      )}
    </li>
  );
}

/** "Delete" in the "⋯" of an Area. What is inside is not deleted, and the question says so. */
export function DeleteArea({ area, onDeleted }: { area: Category; onDeleted: () => void }) {
  const { t } = useTranslation();
  const remove = useDeleteCategory();
  return (
    <>
      {remove.isError && (
        <p className="eut-omenu-note" role="alert">
          {t("card.deleteError")}
        </p>
      )}
      <ConfirmDelete
        wrapClassName="eut-omenu-del"
        label={t("common.delete")}
        triggerLabel={t("common.delete")}
        question={t("areas.manage.deleteAreaHelp")}
        onConfirm={() => void remove.mutateAsync(area.id).then(onDeleted, () => {})}
      />
    </>
  );
}

export function AreaFolderRow({ area, count }: { area: Category; count: number }) {
  const { t } = useTranslation();
  const { open } = useAreaManagement();
  const name = area.name.trim() || t("tasks.untitled");
  return (
    <li
      className={styles.row}
      data-hidden={area.hidden || undefined}
      style={{ "--row-color": area.color ?? "var(--accent)" } as CSSProperties}
    >
      <Link
        className={styles.rowLink}
        to="/areas/$categoryId"
        params={{ categoryId: area.id }}
        aria-label={t("areas.manage.openArea") + " · " + name}
      >
        <span className={styles.icon} aria-hidden="true">
          <FolderGlyph size={20} />
        </span>
        <div className={styles.rowCopy}>
          <h3>
            {name}
            <span className={styles.folderArrow} aria-hidden="true">
              →
            </span>
          </h3>
          <p>
            {t("areas.manage.areaContents", { count })}
            {area.hidden ? " · " + t("areas.manage.hidden") : ""}
          </p>
        </div>
      </Link>
      <div className={styles.rowActions}>
        <ObjectMenu ariaLabel={t("areas.options") + " · " + name}>
          {(close) => (
            <>
              <button
                type="button"
                role="menuitem"
                className="eut-omenu-item"
                onClick={() => {
                  close();
                  open({ kind: "area", area });
                }}
              >
                {t("areas.manage.editArea")}
              </button>
              <DeleteArea area={area} onDeleted={close} />
            </>
          )}
        </ObjectMenu>
      </div>
    </li>
  );
}
