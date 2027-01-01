// Desktop navigation: sidebar that collapses into an icon column. The choice stays on this device (localStorage);
// below 900px it is always the icon column. Does not appear on mobile.

import { lazy, Suspense, useState, type ReactNode } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  AreasNavIcon,
  CalendarNavIcon,
  FriendsNavIcon,
  NotebookNavIcon,
  PremiumNavIcon,
  ProgressNavIcon,
  RhythmNavIcon,
  SettingsNavIcon,
  SidebarNavIcon,
  TasksNavIcon,
  TodayNavIcon,
} from "./NavIcons";
import { useUIStore } from "@/lib/store";
import { useSources } from "@/lib/sources";
import { matchScenario, useActiveScenario } from "@/lib/scenarios";
import { BrandMark } from "./BrandMark";
import { SourceIcon } from "./SourceIcon";
import { SearchGlyph } from "./GlobalSearch";
import { useRhythmNavActive } from "./useRhythmNavActive";
import { notifyWritingHome } from "@/features/writing/writingEntry";
import { useBillingStatus } from "@/lib/assistant";
import "./nav.css";

const PremiumModal = lazy(() => import("@/features/premium/PremiumModal").then((m) => ({ default: m.PremiumModal })));

const COLLAPSED_KEY = "eut:sidenav_collapsed";

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

function Label({ children }: { children: ReactNode }) {
  return <span className="eut-sidenav-label">{children}</span>;
}

export function SideNav() {
  const { t } = useTranslation();
  const setSearchOpen = useUIStore((s) => s.setSearchOpen);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const scenario = useActiveScenario();
  const sources = useSources().data;
  // Shopping gets a shortcut when the person already has a list (the first visible one of the active routine).
  const shopping = sources?.find(
    (source) =>
      source.type === "shopping" && !source.hidden && !source.archived_at && matchScenario(source, scenario ?? null),
  );
  const free = useBillingStatus().data?.status === "free";
  const [premiumOpen, setPremiumOpen] = useState(false);
  const rhythmActive = useRhythmNavActive();
  const location = useRouterState({
    select: (s) => ({ pathname: s.location.pathname, hash: s.location.hash, search: s.location.searchStr }),
  });
  const inProgress = location.pathname === "/statistics";
  const inFriends =
    inProgress &&
    (location.hash.replace(/^#/, "") === "progress-friends" ||
      new URLSearchParams(location.search).get("tab") === "friends");

  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem(COLLAPSED_KEY, next ? "1" : "0");
    } catch {
      /* valid for this session only */
    }
  };

  const item = "eut-sidenav-item";
  const active = { className: "active" };
  return (
    <nav className={`eut-sidenav${collapsed ? " is-collapsed" : ""}`}>
      <div className="eut-sidenav-head">
        <Link to="/" className="eut-sidenav-brand" activeOptions={{ exact: true }}>
          <BrandMark />
          <span className="eut-wordmark">{t("app.wordmark")}</span>
        </Link>
        <button
          type="button"
          className="eut-sidenav-toggle"
          aria-label={collapsed ? t("nav.expand") : t("nav.collapse")}
          title={collapsed ? t("nav.expand") : t("nav.collapse")}
          aria-expanded={!collapsed}
          onClick={toggle}
        >
          <SidebarNavIcon />
        </button>
      </div>
      <div className="eut-sidenav-group">
        <Link to="/" className={item} title={t("nav.today")} activeOptions={{ exact: true }} activeProps={active}>
          <TodayNavIcon size={20} />
          <Label>{t("nav.today")}</Label>
        </Link>
        <Link
          to="/rhythm"
          className={`${item}${rhythmActive ? " active" : ""}`}
          title={t("nav.rhythm")}
          aria-current={rhythmActive ? "page" : undefined}
        >
          <RhythmNavIcon size={20} />
          <Label>{t("nav.rhythm")}</Label>
        </Link>
        <Link to="/tasks" className={item} title={t("nav.tasks")} activeProps={active}>
          <TasksNavIcon size={20} />
          <Label>{t("nav.tasks")}</Label>
        </Link>
        <Link to="/calendar" className={item} title={t("nav.calendar")} activeProps={active}>
          <CalendarNavIcon size={20} />
          <Label>{t("nav.calendar")}</Label>
        </Link>
        <Link
          to="/writing"
          className={item}
          title={t("writing.title")}
          activeProps={active}
          onClick={notifyWritingHome}
        >
          <NotebookNavIcon size={20} />
          <Label>{t("writing.title")}</Label>
        </Link>
        <Link to="/areas" className={item} title={t("nav.areas")} activeProps={active}>
          <AreasNavIcon size={20} />
          <Label>{t("nav.areas")}</Label>
        </Link>
        {shopping && (
          <Link
            to="/source/$sourceId"
            params={{ sourceId: shopping.id }}
            className={item}
            title={t("areas.gallery.compras.label")}
            activeProps={active}
          >
            <SourceIcon type="shopping" size={20} />
            <Label>{t("areas.gallery.compras.label")}</Label>
          </Link>
        )}
      </div>
      <div className="eut-sidenav-group eut-sidenav-tools">
        <button
          type="button"
          className={item}
          title={`${t("search.title")} (Ctrl K / ⌘K)`}
          aria-keyshortcuts="Control+K Meta+K"
          onClick={() => setSearchOpen(true)}
        >
          <SearchGlyph size={20} />
          <Label>{t("search.title")}</Label>
        </button>
        <Link
          to="/statistics"
          activeProps={{ className: "" }}
          className={`${item}${inProgress && !inFriends ? " active" : ""}`}
          title={t("progress.title")}
          aria-current={inProgress && !inFriends ? "page" : undefined}
        >
          <ProgressNavIcon size={20} />
          <Label>{t("progress.title")}</Label>
        </Link>
        <Link
          to="/statistics"
          search={{ tab: "friends" } as never}
          activeProps={{ className: "" }}
          className={`${item}${inFriends ? " active" : ""}`}
          title={t("friends.title")}
          aria-current={inFriends ? "page" : undefined}
        >
          <FriendsNavIcon size={20} />
          <Label>{t("friends.title")}</Label>
        </Link>
        {free && (
          <button
            type="button"
            className={item}
            title="Premium"
            aria-haspopup="dialog"
            onClick={() => setPremiumOpen(true)}
          >
            <PremiumNavIcon size={20} />
            <Label>Premium</Label>
          </button>
        )}
        <Link to="/settings" className={item} title={t("nav.settings")} activeProps={active}>
          <SettingsNavIcon size={20} />
          <Label>{t("nav.settings")}</Label>
        </Link>
      </div>
      {premiumOpen && (
        <Suspense fallback={null}>
          <PremiumModal onClose={() => setPremiumOpen(false)} />
        </Suspense>
      )}
    </nav>
  );
}
