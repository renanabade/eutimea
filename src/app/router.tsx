// src/app/router.tsx: code-based TanStack Router (no route generation step). Nested layouts match Today / Areas /
// NOW / Settings (ARCHITECTURE §6).

import { syncDocumentTitle } from "@/i18n";
import { FounderBanner } from "@/features/founder/FounderBanner";
import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Link,
  Outlet,
  redirect,
  useLocation,
} from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { BottomNav } from "@/components/BottomNav";
import { GlobalSearch } from "@/components/GlobalSearch";
import { TopNav } from "@/components/TopNav";
import { SideNav } from "@/components/SideNav";
import { EmailVerifyBar } from "@/components/EmailVerifyBar";
import { OfflineAssetsBar } from "@/components/OfflineAssetsBar";
import { ConnectionBar } from "@/components/ConnectionBar";
import { NavigationHistoryScope } from "@/components/AppBackButton";
import { TodayPage } from "@/features/today/TodayPage";
import { NotFoundPage } from "@/app/GlobalStatePage";
import { ErrorFallback } from "@/app/ErrorBoundary";
import { importWithRetry } from "@/lib/lazyWithRetry";
import { isKnownPrivatePath } from "@/app/appPaths";
import { useGoogleCalendarAutoSync } from "@/lib/agenda";
import { useOrganizationConnection } from "@/lib/organization";
import { ACCOUNT_STREAK_KEY } from "@/lib/completion";
import { useToday } from "@/lib/useToday";
import { useThemeAccessGuard } from "@/theme/useThemeAccessGuard";
import { useLocalSession } from "@/lib/sessionMode";
import { useAuth, useLogout } from "@/lib/auth";
import { NativeNotificationsBridge } from "@/lib/nativeNotificationsBridge";
import { NativeWidgetsBridge } from "@/lib/nativeWidgetsBridge";
import { ShareInbox } from "@/features/share/ShareInbox";
import type { WidgetDestination } from "@/lib/nativeWidgets";
import "./shell.css";

function openNotificationEvent({ eventId, occurrenceDate }: { eventId: string; occurrenceDate: string }) {
  void router.navigate({ to: "/calendar", search: { event_id: eventId, date: occurrenceDate } });
}

function openWidgetDestination(target: WidgetDestination) {
  if (target.to === "/source/$sourceId") void router.navigate({ to: target.to, params: { sourceId: target.sourceId } });
  else void router.navigate({ to: target.to });
}

// Areas opens its own replica only when the screen mounts, and until then they showed "Loading…" waiting for the
// network. Opening them right after first paint leaves the screen ready.
function WarmReplicas() {
  const [warm, setWarm] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setWarm(true), 1500);
    return () => window.clearTimeout(timer);
  }, []);
  return warm ? <WarmReplicaConnections /> : null;
}
function WarmReplicaConnections() {
  useOrganizationConnection();
  return null;
}

function GoogleCalendarAutoSync() {
  useGoogleCalendarAutoSync();
  return null;
}

function RootLayout() {
  const { t } = useTranslation();
  const auth = useAuth();
  const localSession = useLocalSession();
  const today = useToday();
  const previousDay = useRef(today);
  const queryClient = useQueryClient();
  useEffect(() => {
    if (previousDay.current === today) return;
    previousDay.current = today;
    if (!localSession) void queryClient.invalidateQueries({ queryKey: ACCOUNT_STREAK_KEY });
  }, [localSession, queryClient, today]);
  const path = useLocation({ select: (location) => location.pathname });
  const localRouteAvailable =
    ["/", "/rhythm", "/tasks", "/calendar", "/areas"].includes(path) || path.startsWith("/source/");
  const localRouteBlocked = localSession && isKnownPrivatePath(path) && !localRouteAvailable;
  const logout = useLogout();
  // Premium theme without entitlement (plan ended) → falls back to the default and Settings explains
  useThemeAccessGuard();
  return (
    <div className="eut-app">
      {auth.data?.id && <NavigationHistoryScope ownerId={auth.data.id} />}
      {/* skip to content: invisible until focused (keyboard); targets the <main> below (a11y). */}
      <a href="#eut-main" className="eut-skip-link">
        {t("common.skipToContent")}
      </a>
      {/* Atmosphere belongs to the shell: themes may contribute via --atmosphere, but the canonical layer does
         not depend on inline style and stays visible under the materials. */}
      <div className="eut-atmo" aria-hidden="true" />
      {!localSession && <GoogleCalendarAutoSync />}
      {!localSession && <WarmReplicas />}
      {!localSession && <NativeNotificationsBridge onOpenEvent={openNotificationEvent} />}
      {!localSession && <NativeWidgetsBridge onOpen={openWidgetDestination} />}
      {!localSession && <ShareInbox />}
      <SideNav />
      <div className="eut-shell-notices">
        <ConnectionBar />
        <OfflineAssetsBar />
        <EmailVerifyBar />
        {!localSession && <FounderBanner path={path} />}
      </div>
      <TopNav />
      <main id="eut-main" className="eut-main">
        {localRouteBlocked ? (
          <div className="eut-global-state" role="status">
            <section className="eut-global-state-panel">
              <p className="eut-global-state-code" aria-hidden="true">
                offline
              </p>
              <h1>{t("finance.sync.offlineArea")}</h1>
              <div className="eut-global-state-actions">
                <Link className="eut-global-state-action" to="/">
                  {t("nav.today")}
                </Link>
                <button
                  className="eut-global-state-action eut-global-state-action--secondary"
                  type="button"
                  onClick={() => logout.mutate()}
                  disabled={logout.isPending}
                >
                  {t("finance.sync.signOut")}
                </button>
              </div>
            </section>
          </div>
        ) : (
          <Outlet />
        )}
      </main>
      <BottomNav />
      <GlobalSearch />
    </div>
  );
}

const rootRoute = createRootRoute({
  component: RootLayout,
  notFoundComponent: NotFoundPage,
});

// The introduction no longer has a screen of its own: old links open Today.
const onboardingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/onboarding",
  beforeLoad: () => {
    throw redirect({ to: "/", replace: true });
  },
});
const statisticsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/statistics",
  component: lazyRouteComponent(
    () => importWithRetry(() => import("@/features/statistics/StatisticsPage")),
    "StatisticsPage",
  ),
});

const rhythmRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/rhythm",
  component: lazyRouteComponent(() => importWithRetry(() => import("@/features/source/RhythmPage")), "RhythmPage"),
});

const todayRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: TodayPage,
});

const areasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/areas",
  component: lazyRouteComponent(() => importWithRetry(() => import("@/features/areas/AreasPage")), "AreasPage"),
});

// page of ONE area (hub → button → here; "uncategorized" = orphans)
const areaRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/areas/$categoryId",
  component: lazyRouteComponent(() => importWithRetry(() => import("@/features/areas/AreaPage")), "AreaPage"),
});

const sourceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/source/$sourceId",
  component: lazyRouteComponent(() => importWithRetry(() => import("@/features/source/SourcePage")), "SourcePage"),
});
const nowRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/now",
  component: lazyRouteComponent(() => importWithRetry(() => import("@/features/now/NowPage")), "NowPage"),
});
const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  // Return from Stripe Checkout (Settings → Plan reads ?checkout= on mount).
  validateSearch: (search: Record<string, unknown>): { checkout?: "success" | "cancel" } =>
    search.checkout === "success" || search.checkout === "cancel" ? { checkout: search.checkout } : {},
  component: lazyRouteComponent(
    () => importWithRetry(() => import("@/features/settings/SettingsPage")),
    "SettingsPage",
  ),
});
const calendarRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/calendar",
  component: lazyRouteComponent(
    () => importWithRetry(() => import("@/features/calendar/CalendarPage")),
    "CalendarPage",
  ),
});
const tasksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/tasks",
  component: lazyRouteComponent(() => importWithRetry(() => import("@/features/tasks/TasksPage")), "TasksPage"),
});
const historyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/history",
  // History now lives in Progress (2026-11 redesign).
  beforeLoad: () => {
    throw redirect({ to: "/statistics", hash: "progress-history", replace: true });
  },
});
// The Notebook came back on 2026-12-28. The text editor loads only on its route.
const writingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/writing",
  validateSearch: (search: Record<string, unknown>): { folder?: string; page?: string } => ({
    ...(typeof search.folder === "string" ? { folder: search.folder } : {}),
    ...(typeof search.page === "string" ? { page: search.page } : {}),
  }),
  component: lazyRouteComponent(() => importWithRetry(() => import("@/features/writing/WritingPage")), "WritingPage"),
});
// Tools removed in the 2026-11 redesign (shared/retiredTools.ts): the paths stay registered for old links and
// bookmarks, and fall back to Today. The data stays in the database.
const retiredRoute = (path: "/finance" | "/reading") =>
  createRoute({
    getParentRoute: () => rootRoute,
    path,
    validateSearch: (search: Record<string, unknown>): { shelf?: string } => ({
      ...(typeof search.shelf === "string" ? { shelf: search.shelf } : {}),
    }),
    beforeLoad: () => {
      throw redirect({ to: "/", replace: true });
    },
  });
const financeRoute = retiredRoute("/finance");
const readingRoute = retiredRoute("/reading");
// /scott was the sample routine of the mascot account (removed on 2026-09-19). An old link falls back to Today.
const scottRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/scott",
  beforeLoad: () => {
    throw redirect({ to: "/" });
  },
});
const modRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/mod",
  component: lazyRouteComponent(() => importWithRetry(() => import("@/features/mod/ModPage")), "ModPage"),
});
// The Assistant was removed in the 2026-11 redesign. Old Stripe checkouts still return here: the return goes to
// Plan in Settings, which confirms the purchase.
const assistantRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/assistant",
  beforeLoad: ({ location }) => {
    const checkout = (location.search as { checkout?: unknown } | undefined)?.checkout;
    throw redirect({
      to: "/settings",
      search: checkout === "success" || checkout === "cancel" ? { checkout } : {},
      hash: "settings-plan",
      replace: true,
    });
  },
});

// friendly alias (bookmark/refresh on /agenda gave Not Found)
const agendaAliasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/agenda",
  beforeLoad: () => {
    throw redirect({ to: "/calendar" });
  },
});

// the routes were born in Portuguese (/escrever, /historico) while the rest was already English (/calendar,
// /settings, /tasks): a mix in the URL. Renamed to /writing and /history; the old paths become aliases (same
// pattern as /agenda above), so bookmarks of people already using it in production keep working.
const escreverAliasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/escrever",
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/writing", search, replace: true });
  },
});
const historicoAliasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/historico",
  beforeLoad: () => {
    throw redirect({ to: "/statistics", hash: "progress-history", replace: true });
  },
});

// Screens that left the product (ICS publishing) or that live in Areas (Lists and Shopping).
const redirectRoute = (path: string, to: "/calendar" | "/areas") =>
  createRoute({
    getParentRoute: () => rootRoute,
    path,
    beforeLoad: () => {
      throw redirect({ to, replace: true });
    },
  });
const calendarFeedsAliasRoute = redirectRoute("/calendar-feeds", "/calendar");
const listsAliasRoute = redirectRoute("/lists", "/areas");
const shoppingAliasRoute = redirectRoute("/shopping", "/areas");

const notFoundRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "$",
  component: NotFoundPage,
});

const routeTree = rootRoute.addChildren([
  agendaAliasRoute,
  calendarFeedsAliasRoute,
  listsAliasRoute,
  shoppingAliasRoute,
  escreverAliasRoute,
  historicoAliasRoute,
  areasRoute,
  areaRoute,
  sourceRoute,
  nowRoute,
  settingsRoute,
  calendarRoute,
  tasksRoute,
  financeRoute,
  readingRoute,
  historyRoute,
  writingRoute,
  scottRoute,
  modRoute,
  assistantRoute,
  notFoundRoute,
  todayRoute,
  rhythmRoute,
  onboardingRoute,
  statisticsRoute,
]);

export const router = createRouter({
  routeTree,
  defaultNotFoundComponent: NotFoundPage,
  defaultErrorComponent: ErrorFallback,
});

// Signing in does not reload the page: without this the tab kept the title of the login screen.
router.subscribe("onResolved", syncDocumentTitle);

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
