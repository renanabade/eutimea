import type { ReactNode } from "react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth";
import { useModDashboard, useModSuggestions, useModWaitlist } from "@/lib/mod";
import type { ModDashboard } from "@/lib/mod";
import { ModTicketsPanel } from "./ModTicketsPanel";
import "./mod.css";

function formatDate(value: string | null, locale: string) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : new Intl.DateTimeFormat(locale, { day: "2-digit", month: "short", year: "numeric" }).format(date);
}

function formatMoney(value: number | null, currency: string | null, locale: string, unavailable: string) {
  if (value === null || !currency) return unavailable;
  return new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
}

function Metric({
  label,
  value,
  detail,
  quiet = false,
}: {
  label: string;
  value: string;
  detail?: string;
  quiet?: boolean;
}) {
  return (
    <article className={`eut-mod-metric${quiet ? " is-quiet" : ""}`}>
      <span className="eut-mod-metric-label">{label}</span>
      <strong>{value}</strong>
      {detail && <span className="eut-mod-metric-detail">{detail}</span>}
    </article>
  );
}

function EmptyState({ children }: { children: ReactNode }) {
  return <p className="eut-mod-muted eut-mod-empty-state">{children}</p>;
}

function PlanName({ plan, t }: { plan: ModDashboard["plans"][number]; t: (key: string) => string }) {
  if (!plan.price) return <>{t("mod.dashboard.planUnknown")}</>;
  return <>{t(`mod.dashboard.plan.${plan.price.cycle}`)}</>;
}

export function ModPage() {
  const { t, i18n } = useTranslation();
  const { data: user, isLoading: authLoading } = useAuth();
  const dashboard = useModDashboard(user);
  const suggestions = useModSuggestions(user);
  const waitlist = useModWaitlist(user);

  useEffect(() => {
    if (!authLoading && (!user || user.role !== "mod")) window.location.replace("/");
  }, [authLoading, user]);

  if (authLoading || !user || user.role !== "mod") return <div className="eut-mod-page" aria-hidden="true" />;

  const data = dashboard.data;
  const overview = data?.overview;
  const entries = waitlist.data?.waitlist ?? [];
  const suggestionsList = suggestions.data?.suggestions ?? [];
  const maxRegion = Math.max(1, ...(data?.regions ?? []).map((row) => row.users));

  return (
    <div className="eut-mod-page">
      <header className="eut-mod-header">
        <div>
          <span className="eut-mod-kicker">{t("mod.dashboard.kicker")}</span>
          <h1>{t("mod.dashboard.title")}</h1>
          <p>{t("mod.dashboard.subtitle")}</p>
        </div>
        {data && (
          <time dateTime={data.generated_at}>
            {t("mod.dashboard.updated", { when: formatDate(data.generated_at, i18n.language) })}
          </time>
        )}
      </header>

      {dashboard.isLoading && (
        <div className="eut-mod-loading" role="status">
          {t("mod.loading")}
        </div>
      )}
      {dashboard.isError && (
        <div className="eut-mod-alert" role="alert">
          {t("mod.error")}
        </div>
      )}

      {overview && (
        <>
          <section className="eut-mod-kpis" aria-label={t("mod.dashboard.overview")}>
            <Metric
              label={t("mod.dashboard.mrr")}
              value={formatMoney(overview.mrr, overview.mrr_currency, i18n.language, t("mod.dashboard.unavailable"))}
              detail={overview.mrr_available ? t("mod.dashboard.mrrDetail") : t("mod.dashboard.unavailableStripe")}
              quiet={!overview.mrr_available}
            />
            <Metric
              label={t("mod.dashboard.subscribers")}
              value={String(overview.active_subscribers)}
              detail={t("mod.dashboard.activeNow")}
            />
            <Metric
              label={t("mod.dashboard.users")}
              value={String(overview.total_users)}
              detail={t("mod.dashboard.newUsers", { count: overview.new_users_30d })}
            />
            <Metric
              label={t("mod.dashboard.activation")}
              value={`${Math.round(overview.activation_rate * 100)}%`}
              detail={t("mod.dashboard.activatedCount", { count: overview.activated_users })}
            />
            <Metric
              label={t("mod.dashboard.churn")}
              value={t("mod.dashboard.unavailable")}
              detail={t("mod.dashboard.noChurnHistory")}
              quiet
            />
            <Metric
              label={t("mod.dashboard.cac")}
              value={t("mod.dashboard.unavailable")}
              detail={t("mod.dashboard.noAcquisitionData")}
              quiet
            />
          </section>

          <div className="eut-mod-layout">
            <section className="eut-mod-panel eut-mod-activation" aria-labelledby="mod-activation-title">
              <div className="eut-mod-panel-head">
                <div>
                  <span className="eut-mod-section-label">{t("mod.dashboard.health")}</span>
                  <h2 id="mod-activation-title">{t("mod.dashboard.activationTitle")}</h2>
                </div>
                <span className="eut-mod-panel-note">{t("mod.dashboard.activationWindow")}</span>
              </div>
              <div className="eut-mod-funnel">
                <div className="eut-mod-funnel-row">
                  <span>{t("mod.dashboard.createdAccounts")}</span>
                  <strong>{overview.total_users}</strong>
                </div>
                <div className="eut-mod-funnel-track">
                  <span style={{ width: "100%" }} />
                </div>
                <div className="eut-mod-funnel-row">
                  <span>{t("mod.dashboard.activatedAccounts")}</span>
                  <strong>{overview.activated_users}</strong>
                </div>
                <div className="eut-mod-funnel-track">
                  <span style={{ width: `${Math.min(100, overview.activation_rate * 100)}%` }} />
                </div>
              </div>
              <p className="eut-mod-panel-footnote">{t("mod.dashboard.activationDefinition")}</p>
            </section>
            <section className="eut-mod-panel" aria-labelledby="mod-plans-title">
              <div className="eut-mod-panel-head">
                <div>
                  <span className="eut-mod-section-label">{t("mod.dashboard.revenue")}</span>
                  <h2 id="mod-plans-title">{t("mod.dashboard.plansTitle")}</h2>
                </div>
              </div>
              {data.plans.length === 0 ? (
                <EmptyState>{t("mod.dashboard.noSubscribers")}</EmptyState>
              ) : (
                <ul className="eut-mod-breakdown">
                  {data.plans.map((plan, index) => (
                    <li key={`${plan.price_id ?? "unknown"}-${plan.status}-${index}`}>
                      <span>
                        <PlanName plan={plan} t={t} />
                        <small>{t(`mod.dashboard.status.${plan.status}`, { defaultValue: plan.status })}</small>
                      </span>
                      <strong>{plan.subscribers}</strong>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <div className="eut-mod-layout eut-mod-layout-bottom">
            <section className="eut-mod-panel" aria-labelledby="mod-regions-title">
              <div className="eut-mod-panel-head">
                <div>
                  <span className="eut-mod-section-label">{t("mod.dashboard.audience")}</span>
                  <h2 id="mod-regions-title">{t("mod.dashboard.regionsTitle")}</h2>
                </div>
                <span className="eut-mod-panel-note">
                  {t("mod.dashboard.regionCount", { count: data.regions.length })}
                </span>
              </div>
              {data.regions.length === 0 ? (
                <EmptyState>{t("mod.dashboard.noRegions")}</EmptyState>
              ) : (
                <ul className="eut-mod-regions">
                  {data.regions.slice(0, 8).map((row) => (
                    <li key={row.region}>
                      <div>
                        <span>{row.region === "unknown" ? t("mod.dashboard.unknownRegion") : row.region}</span>
                        <strong>{row.users}</strong>
                      </div>
                      <span className="eut-mod-region-track">
                        <i style={{ width: `${(row.users / maxRegion) * 100}%` }} />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <div className="eut-mod-locale-summary">
                <span className="eut-mod-section-label">{t("mod.dashboard.localeTitle")}</span>
                {data.locales.map((row) => (
                  <span key={row.locale}>
                    <b>{row.locale}</b> {row.users}
                  </span>
                ))}
              </div>
            </section>
            <section className="eut-mod-panel" aria-labelledby="mod-status-title">
              <div className="eut-mod-panel-head">
                <div>
                  <span className="eut-mod-section-label">{t("mod.dashboard.billing")}</span>
                  <h2 id="mod-status-title">{t("mod.dashboard.statusTitle")}</h2>
                </div>
              </div>
              {data.statuses.length === 0 ? (
                <EmptyState>{t("mod.dashboard.noBilling")}</EmptyState>
              ) : (
                <ul className="eut-mod-breakdown">
                  {data.statuses.map((row) => (
                    <li key={row.status}>
                      <span>{t(`mod.dashboard.status.${row.status}`, { defaultValue: row.status })}</span>
                      <strong>{row.subscribers}</strong>
                    </li>
                  ))}
                </ul>
              )}
              <div className="eut-mod-unavailable">
                <strong>{t("mod.dashboard.ltvCac")}</strong>
                <span>{t("mod.dashboard.noLtvCac")}</span>
              </div>
            </section>
          </div>

          <section className="eut-mod-panel eut-mod-subscribers" aria-labelledby="mod-subscribers-title">
            <div className="eut-mod-panel-head">
              <div>
                <span className="eut-mod-section-label">{t("mod.dashboard.billing")}</span>
                <h2 id="mod-subscribers-title">{t("mod.dashboard.subscriberListTitle")}</h2>
              </div>
              <span className="eut-mod-panel-note">{data.subscribers.length}</span>
            </div>
            {data.subscribers.length === 0 ? (
              <EmptyState>{t("mod.dashboard.noSubscribers")}</EmptyState>
            ) : (
              <div className="eut-mod-table-wrap" tabIndex={0} role="region" aria-labelledby="mod-subscribers-title">
                <table className="eut-mod-table">
                  <thead>
                    <tr>
                      <th>{t("mod.dashboard.person")}</th>
                      <th>{t("mod.dashboard.planLabel")}</th>
                      <th>{t("mod.dashboard.statusLabel")}</th>
                      <th>{t("mod.dashboard.regionLabel")}</th>
                      <th>{t("mod.dashboard.nextBilling")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.subscribers.map((subscriber) => {
                      const plan = data.plans.find((candidate) => candidate.price_id === subscriber.price_id);
                      return (
                        <tr key={subscriber.user_id}>
                          <td>
                            <strong>{subscriber.display_name || subscriber.email || t("mod.anonymous")}</strong>
                            {subscriber.email && subscriber.display_name && <small>{subscriber.email}</small>}
                          </td>
                          <td>{plan ? <PlanName plan={plan} t={t} /> : t("mod.dashboard.planUnknown")}</td>
                          <td>
                            <span className="eut-mod-status">
                              {t(`mod.dashboard.status.${subscriber.status}`, { defaultValue: subscriber.status })}
                            </span>
                            {subscriber.cancel_at_period_end === 1 && <small>{t("mod.dashboard.canceling")}</small>}
                          </td>
                          <td>{subscriber.region || t("mod.dashboard.unknownRegion")}</td>
                          <td>{formatDate(subscriber.current_period_end, i18n.language)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      <ModTicketsPanel user={user} />

      <div className="eut-mod-legacy-grid">
        <section className="eut-mod-section" aria-labelledby="mod-suggestions-title">
          <div className="eut-mod-section-head">
            <h2 id="mod-suggestions-title">{t("mod.suggestions")}</h2>
            <span className="eut-mod-count">{suggestionsList.length}</span>
          </div>
          {suggestions.isLoading && <EmptyState>{t("mod.loading")}</EmptyState>}
          {suggestions.isError && <EmptyState>{t("mod.error")}</EmptyState>}
          {!suggestions.isLoading && !suggestions.isError && suggestionsList.length === 0 && (
            <EmptyState>{t("mod.empty")}</EmptyState>
          )}
          {suggestionsList.length > 0 && (
            <ul className="eut-mod-list">
              {suggestionsList.slice(0, 8).map((item) => (
                <li key={item.id} className="eut-mod-item">
                  <p className="eut-mod-text">{item.text}</p>
                  <p className="eut-mod-meta">
                    {item.display_name || t("mod.anonymous")} ·{" "}
                    {new Date(item.created_at).toLocaleString(i18n.language)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="eut-mod-section" aria-labelledby="mod-waitlist-title">
          <div className="eut-mod-section-head">
            <h2 id="mod-waitlist-title">{t("mod.waitlist")}</h2>
            <span className="eut-mod-count">{entries.length}</span>
          </div>
          {waitlist.isLoading && <EmptyState>{t("mod.loading")}</EmptyState>}
          {waitlist.isError && <EmptyState>{t("mod.error")}</EmptyState>}
          {!waitlist.isLoading && !waitlist.isError && entries.length === 0 && (
            <EmptyState>{t("mod.waitlistEmpty")}</EmptyState>
          )}
          {entries.length > 0 && (
            <ul className="eut-mod-list">
              {entries.slice(0, 8).map((entry) => (
                <li key={entry.id} className="eut-mod-item">
                  <p className="eut-mod-text">{entry.email}</p>
                  <p className="eut-mod-meta">
                    {entry.platform ? t(`app.platform.${entry.platform}`) : t("mod.waitlistNoPlatform")}
                    {entry.contact ? ` · ${t(`app.channel.${entry.contact_channel}`)}: ${entry.contact}` : ""}
                    {entry.locale ? ` · ${entry.locale}` : ""} ·{" "}
                    {new Date(entry.created_at).toLocaleString(i18n.language)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
