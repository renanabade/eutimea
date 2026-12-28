import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useCategories } from "@/lib/categories";
import { useSources } from "@/lib/sources";
import { useActiveScenario } from "@/lib/scenarios";
import { AreaManagementProvider, AreaFolderRow, AreaSourceRow, useAreaManagement } from "./AreaManagement";
import { categoryPath, indexAreaSources } from "./areasModel";
import legacy from "./areas.module.css";
import styles from "./workspace.module.css";

export function AreaPage() {
  const { categoryId } = useParams({ from: "/areas/$categoryId" });
  const navigate = useNavigate();
  return (
    <AreaManagementProvider
      onAreaDeleted={(area) => {
        if (area.id === categoryId)
          void navigate({
            to: area.parent_id ? "/areas/$categoryId" : "/areas",
            params: area.parent_id ? { categoryId: area.parent_id } : undefined,
          });
      }}
    >
      <AreaContent />
    </AreaManagementProvider>
  );
}
function AreaContent() {
  const { t } = useTranslation();
  const { categoryId } = useParams({ from: "/areas/$categoryId" }),
    navigate = useNavigate();
  const { open, editingAreaId } = useAreaManagement();
  const categories = useCategories(),
    sources = useSources(),
    active = useActiveScenario();
  const [showHidden, setShowHidden] = useState(false);
  const allCats = categories.data ?? [],
    isUnassigned = categoryId === "uncategorized",
    category = allCats.find((area) => area.id === categoryId);
  const loading = categories.isLoading || sources.isLoading;
  useEffect(() => {
    if (!loading && !categories.isError && !isUnassigned && !category && editingAreaId !== categoryId)
      void navigate({ to: "/areas" });
  }, [loading, categories.isError, isUnassigned, category, editingAreaId, categoryId, navigate]);
  const index = indexAreaSources(sources.data ?? [], active, showHidden);
  const visible = isUnassigned ? index.loose : (index.byArea.get(categoryId) ?? []);
  const children = allCats.filter((area) => area.parent_id === categoryId).sort((a, b) => a.position - b.position);
  const visibleChildren = children.filter((area) => !area.hidden || showHidden);
  const archived = index.archived.filter((source) =>
    isUnassigned ? source.category_ids.length === 0 : source.category_ids.includes(categoryId),
  );
  const withHidden = indexAreaSources(sources.data ?? [], active, true);
  const hiddenCount =
    children.filter((area) => area.hidden).length +
    (isUnassigned ? withHidden.loose : (withHidden.byArea.get(categoryId) ?? [])).filter((source) => source.hidden)
      .length;
  const name = category?.name.trim() || t(isUnassigned ? "areas.manage.unassigned" : "tasks.untitled");
  return (
    <section className={legacy.page + " " + styles.page}>
      <nav aria-label={t("areas.manage.location")}>
        <ul className={styles.breadcrumbs}>
          <li>
            <Link to="/areas" className={styles.back}>
              <span aria-hidden="true">←</span>
              {t("cards.title")}
            </Link>
          </li>
          {category?.parent_id && (
            <li>
              <Link to="/areas/$categoryId" params={{ categoryId: category.parent_id }} className={styles.back}>
                {categoryPath(allCats, category.parent_id)}
              </Link>
            </li>
          )}
        </ul>
      </nav>
      <header className={styles.heading}>
        <div>
          <h1 className="eut-type-page-title">{name}</h1>
          <p>{t("areas.manage.areaSubtitle")}</p>
        </div>
        {category && (
          <button
            type="button"
            aria-label={t("areas.manage.editArea") + " · " + name}
            onClick={() => open({ kind: "area", area: category })}
          >
            {t("areas.manage.editArea")}
          </button>
        )}
      </header>
      <div className={styles.toolbar}>
        <button
          type="button"
          data-area-focus-target
          className={styles.primary}
          onClick={() => open({ kind: "newSource", area: category })}
        >
          + {t("areas.manage.newSource")}
        </button>
        {category && (
          <button type="button" onClick={() => open({ kind: "area", parentId: category.id })}>
            + {t("areas.manage.newSubarea")}
          </button>
        )}
      </div>
      {loading ? (
        <p role="status">{t("common.loading")}</p>
      ) : categories.isError || (sources.isError && !sources.data) ? (
        <p role="alert">{t("first.saveError")}</p>
      ) : (
        <>
          {visibleChildren.length > 0 && (
            <section className={styles.section} aria-label={t("areas.manage.subareas")}>
              <h2>{t("areas.manage.subareas")}</h2>
              <ul className={styles.list}>
                {visibleChildren.map((area) => (
                  <AreaFolderRow
                    key={area.id}
                    area={area}
                    count={
                      (index.byArea.get(area.id) ?? []).length +
                      allCats.filter((child) => child.parent_id === area.id && (!child.hidden || showHidden)).length
                    }
                  />
                ))}
              </ul>
            </section>
          )}
          <section className={styles.section} aria-label={t("areas.sourcesLabel")}>
            <h2>{t("areas.sourcesLabel")}</h2>
            {visible.length ? (
              <ul className={styles.list}>
                {visible.map((source) => (
                  <AreaSourceRow key={source.id} source={source} />
                ))}
              </ul>
            ) : (
              <p className={styles.empty}>{t("areas.emptyArea")}</p>
            )}
          </section>
          {hiddenCount > 0 && (
            <label className={styles.hiddenToggle}>
              <input type="checkbox" checked={showHidden} onChange={(event) => setShowHidden(event.target.checked)} />
              {t("areas.manage.showHidden", { count: hiddenCount })}
            </label>
          )}
          {archived.length > 0 && (
            <details className={styles.archives}>
              <summary>{t("areas.manage.archivedSources", { count: archived.length })}</summary>
              <ul className={styles.list}>
                {archived.map((source) => (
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
