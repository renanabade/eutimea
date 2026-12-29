import { useEffect, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import { useCategories } from "@/lib/categories";
import { useSources, useSetSourceToday, sourceColor, type SourceWithItems } from "@/lib/sources";
import { useActiveScenario, matchScenario } from "@/lib/scenarios";
import { GLOBAL_SCENARIO_TYPES, type Category, type SourceType } from "@shared/types";
import { displaySourceTitle } from "@/lib/sourceTitle";
import { usePersistedChoice } from "@/lib/usePersisted";
import { SourceIcon } from "@/components/SourceIcon";
import { ObjectMenu } from "@/components/ObjectMenu";
import { AreaManagementProvider, DeleteArea, AreaFolderRow, AreaSourceRow, useAreaManagement } from "./AreaManagement";
import { DeleteSource } from "@/features/source/DeleteSource";
import { indexAreaSources } from "./areasModel";
import { FolderGlyph } from "./AreaShared";
import legacy from "./areas.module.css";
import styles from "./workspace.module.css";

// CARDS (2026-11-11): this screen stopped being a folder archive. It shows everything that can appear on Today,
// with one switch per card, and it is where a new card is added. Areas remain as optional grouping, further down.
const CARD_TYPES: SourceType[] = [
  "rhythm",
  "tasks",
  "calendar",
  "timetable",
  "planner",
  "cycle",
  "workout",
  "list",
  "shopping",
  "note",
  "picker",
];
const FIXED: SourceType[] = ["rhythm", "tasks", "calendar"];

function CardRow({ source }: { source: SourceWithItems }) {
  const { t } = useTranslation();
  const setToday = useSetSourceToday();
  const { open } = useAreaManagement();
  const name = displaySourceTitle(source, t);
  const type = t(`source.type.${source.type}`);
  const on = !source.hide_today;
  const own = source.shared_role !== "member";
  const fixedTo = !own
    ? null
    : source.type === "tasks"
      ? "/tasks"
      : source.type === "calendar"
        ? "/calendar"
        : source.type === "picker"
          ? "/now"
          : null;
  const body = (
    <>
      <span className={styles.icon} aria-hidden="true">
        <SourceIcon type={source.type} size={20} />
      </span>
      <div className={styles.rowCopy}>
        <h3>{name}</h3>
        {type.trim().toLocaleLowerCase() !== name.trim().toLocaleLowerCase() && <p>{type}</p>}
      </div>
    </>
  );
  return (
    <li className={styles.row} style={{ "--row-color": sourceColor(source) } as CSSProperties}>
      {fixedTo ? (
        <Link className={styles.rowLink} to={fixedTo}>
          {body}
        </Link>
      ) : (
        <Link className={styles.rowLink} to="/source/$sourceId" params={{ sourceId: source.id }}>
          {body}
        </Link>
      )}
      <div className={styles.rowActions}>
        <button
          type="button"
          role="switch"
          className={styles.cardSwitch}
          aria-checked={on}
          aria-label={`${t("cards.on")} · ${name}`}
          disabled={setToday.isPending}
          onClick={() => setToday.mutate({ id: source.id, show: !on })}
        >
          {t(on ? "cards.on" : "cards.off")}
        </button>
        {own && (
          <ObjectMenu ariaLabel={`${t("areas.options")} · ${name}`}>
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
                <DeleteSource source={source} onDeleted={close} />
              </>
            )}
          </ObjectMenu>
        )}
      </div>
    </li>
  );
}

export function AreasPage() {
  return (
    <AreaManagementProvider>
      <AreasContent />
    </AreaManagementProvider>
  );
}

function AreaGroup({
  area,
  folders,
  sources,
  countOf,
}: {
  area: Category;
  folders: Category[];
  sources: SourceWithItems[];
  countOf: (id: string) => number;
}) {
  const { t } = useTranslation();
  const { open } = useAreaManagement();
  // Each Area is a card, like those in "For today": folder in its color, name, count and the management "⋯".
  return (
    <section className={styles.group} aria-label={area.name}>
      <header
        className={styles.groupIdentity}
        style={{ "--row-color": area.color ?? "var(--accent)" } as CSSProperties}
      >
        <Link to="/areas/$categoryId" params={{ categoryId: area.id }} className={styles.groupTitle}>
          <span className={styles.icon} aria-hidden="true">
            <FolderGlyph size={20} />
          </span>
          <h3>{area.name}</h3>
        </Link>
        <p>
          {t("areas.manage.areaContents", { count: countOf(area.id) })}
          {area.hidden ? " · " + t("areas.manage.hidden") : ""}
        </p>
        <div className={styles.groupActions}>
          <ObjectMenu ariaLabel={t("areas.options") + " · " + area.name}>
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
                <button
                  type="button"
                  role="menuitem"
                  className="eut-omenu-item"
                  onClick={() => {
                    close();
                    open({ kind: "newSource", area });
                  }}
                >
                  + {t("areas.manage.newSource")}
                </button>
                <DeleteArea area={area} onDeleted={close} />
              </>
            )}
          </ObjectMenu>
        </div>
      </header>
      {folders.length || sources.length ? (
        <ul className={styles.list}>
          {folders.map((folder) => (
            <AreaFolderRow key={folder.id} area={folder} count={countOf(folder.id)} />
          ))}
          {sources.map((source) => (
            <AreaSourceRow key={source.id} source={source} />
          ))}
        </ul>
      ) : null}
      {!countOf(area.id) && <p className={styles.empty}>{t("areas.emptyArea")}</p>}
    </section>
  );
}

function AreasContent() {
  const { t } = useTranslation();
  const { open } = useAreaManagement();
  const categories = useCategories(),
    sources = useSources(),
    active = useActiveScenario();
  const [showHidden, setShowHidden] = useState(false);
  const [split, setSplit] = usePersistedChoice<"0" | "1">("today_calendar_split", "0", ["0", "1"]);
  useEffect(() => {
    try {
      const galleryId = sessionStorage.getItem("eut:areas:start-gallery");
      sessionStorage.removeItem("eut:areas:start-gallery");
      if (galleryId) open({ kind: "newSource", galleryId });
    } catch {
      /* optional first-use hint */
    }
  }, [open]);
  const allCats = categories.data ?? [],
    allSources = sources.data ?? [];
  const index = indexAreaSources(allSources, active, showHidden);
  const top = allCats
    .filter((area) => !area.parent_id && (!area.hidden || showHidden))
    .sort((a, b) => a.position - b.position);
  const children = (id: string) =>
    allCats
      .filter((area) => area.parent_id === id && (!area.hidden || showHidden))
      .sort((a, b) => a.position - b.position);
  const countOf = (id: string) => children(id).length + (index.byArea.get(id)?.length ?? 0);
  const hiddenCount = allCats.filter((area) => area.hidden).length + index.hiddenCount;
  const rank = (source: SourceWithItems) => {
    const at = FIXED.indexOf(source.type);
    return at < 0 ? FIXED.length : at;
  };
  const cards = allSources
    .filter((source) => CARD_TYPES.includes(source.type) && !source.archived_at && (!source.hidden || showHidden))
    .filter(
      (source) =>
        source.shared_role === "member" || GLOBAL_SCENARIO_TYPES.includes(source.type) || matchScenario(source, active),
    )
    .sort((a, b) => rank(a) - rank(b) || a.position - b.position);
  const calendars = cards.filter((source) => source.type === "calendar").length;
  return (
    <section className={legacy.page + " " + styles.page}>
      <header className={styles.heading}>
        <div>
          <h1 className="eut-type-page-title">{t("cards.title")}</h1>
          <p className={styles.lead}>{t("cards.lead")}</p>
        </div>
      </header>
      <div className={styles.toolbar}>
        <button
          type="button"
          className={styles.primary}
          data-area-focus-target
          onClick={() => open({ kind: "newSource" })}
        >
          + {t("cards.add")}
        </button>
      </div>
      {categories.isLoading || sources.isLoading ? (
        <p className={styles.empty} role="status">
          {t("common.loading")}
        </p>
      ) : categories.isError || (sources.isError && !sources.data) ? (
        <p role="alert">{t("first.saveError")}</p>
      ) : (
        <>
          <section className={styles.section} aria-label={t("cards.inToday")}>
            <h2>{t("cards.inToday")}</h2>
            {cards.length ? (
              <ul className={styles.list}>
                {cards.map((source) => (
                  <CardRow key={source.id} source={source} />
                ))}
              </ul>
            ) : (
              <p className={styles.empty}>{t("cards.empty")}</p>
            )}
            {calendars > 1 && (
              <label className={styles.hiddenToggle}>
                <input
                  type="checkbox"
                  checked={split === "1"}
                  onChange={(event) => setSplit(event.target.checked ? "1" : "0")}
                />
                {t("cards.calendarSplit")}
              </label>
            )}
          </section>
          <section className={styles.section} aria-label={t("areas.manage.yourAreas")}>
            <div className={styles.sectionHeading}>
              <h2>{t("areas.manage.yourAreas")}</h2>
              <div className={styles.toolbar}>
                <button type="button" onClick={() => open({ kind: "area" })}>
                  + {t("areas.manage.newArea")}
                </button>
              </div>
            </div>
            {top.length ? (
              <div className={styles.groups}>
                {top.map((area) => (
                  <AreaGroup
                    key={area.id}
                    area={area}
                    folders={children(area.id)}
                    sources={index.byArea.get(area.id) ?? []}
                    countOf={countOf}
                  />
                ))}
              </div>
            ) : (
              <p className={styles.empty}>{t("cards.foldersHint")}</p>
            )}
          </section>
          {hiddenCount > 0 && (
            <label className={styles.hiddenToggle}>
              <input type="checkbox" checked={showHidden} onChange={(event) => setShowHidden(event.target.checked)} />
              {t("areas.manage.showHidden", { count: hiddenCount })}
            </label>
          )}
          {index.archived.length > 0 && (
            <details className={styles.archives}>
              <summary>{t("areas.manage.archivedSources", { count: index.archived.length })}</summary>
              <ul className={styles.list}>
                {index.archived.map((source) => (
                  <AreaSourceRow key={source.id} source={source} />
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}
