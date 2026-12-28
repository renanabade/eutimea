// src/app/router.tsx — TanStack Router code-based (sem passo de geração de rotas).
// Layouts aninhados casam com Today / Áreas / NOW / Settings (ARCHITECTURE §6).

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

// Áreas abre a própria réplica só quando a tela monta, e até lá mostravam
// "Carregando…" esperando a rede. Abri-las logo depois da primeira pintura deixa a tela pronta.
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
  // tema Premium sem direito (plano acabou) → cai pro padrão e Ajustes explica
  useThemeAccessGuard();
  return (
    <div className="eut-app">
      {auth.data?.id && <NavigationHistoryScope ownerId={auth.data.id} />}
      {/* pular pro conteúdo: invisível até o foco (teclado); mira o <main> abaixo (a11y). */}
      <a href="#eut-main" className="eut-skip-link">
        {t("common.skipToContent")}
      </a>
      {/* Atmosfera é propriedade do shell: temas podem contribuir via --atmosphere, mas a camada
          canônica não depende de inline style e continua visível sob os materiais. */}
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

// página de UMA área (hub → botão → cá; "uncategorized" = órfãs)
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
  // Retorno do Checkout da Stripe (Ajustes → Plano lê ?checkout= ao montar).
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
  // O Histórico passou a morar no Progresso (reforma de 2026-11).
  beforeLoad: () => {
    throw redirect({ to: "/statistics", hash: "progress-history", replace: true });
  },
});
// Ferramentas que saíram na reforma de 2026-11 (shared/retiredTools.ts): os caminhos continuam
// registrados para links antigos e favoritos, e caem no Hoje. Os dados ficam no banco.
const retiredRoute = (path: "/finance" | "/writing" | "/reading") =>
  createRoute({
    getParentRoute: () => rootRoute,
    path,
    validateSearch: (search: Record<string, unknown>): { folder?: string; shelf?: string } => ({
      ...(typeof search.folder === "string" ? { folder: search.folder } : {}),
      ...(typeof search.shelf === "string" ? { shelf: search.shelf } : {}),
    }),
    beforeLoad: () => {
      throw redirect({ to: "/", replace: true });
    },
  });
const financeRoute = retiredRoute("/finance");
const writingRoute = retiredRoute("/writing");
const readingRoute = retiredRoute("/reading");
// /scott era a rotina de exemplo da conta-mascote (removida em 2026-09-19). Link antigo cai no Hoje.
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
// O Assistente saiu na reforma de 2026-11. Checkouts antigos da Stripe ainda voltam para cá:
// o retorno vai para o Plano em Ajustes, que confirma a compra.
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

// alias amigável (teste 20-usuários: bookmark/refresh em /agenda dava Not Found)
const agendaAliasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/agenda",
  beforeLoad: () => {
    throw redirect({ to: "/calendar" });
  },
});

// as rotas nasceram em português (/escrever, /historico) enquanto o resto já era inglês
// (/calendar, /settings, /tasks) — mistureba na URL. Renomeadas pra /writing e /history;
// os caminhos antigos viram alias (mesmo padrão do /agenda acima), pra bookmark de quem
// já usa em produção continuar funcionando.
const escreverAliasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/escrever",
  beforeLoad: () => {
    throw redirect({ to: "/", replace: true });
  },
});
const historicoAliasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/historico",
  beforeLoad: () => {
    throw redirect({ to: "/statistics", hash: "progress-history", replace: true });
  },
});

// Telas que saíram do produto (publicação ICS) ou que moram em Áreas (Listas e Compras).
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

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
