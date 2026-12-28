// src/features/waitlist/AppPage.tsx: public /app page.
//
// The question it answers is simple: "where is the Android and iPhone app?". The native apps are in development;
// the product that exists today is the web version, which works in the phone browser. The page shows that without
// selling a PWA as a replacement for the native app and keeps the waitlist as a secondary path for those who want
// to be told when the stores arrive.
//
// No signup counter, queue, countdown or artificial urgency. Outside the router (the router only mounts when logged
// in, CONTRACTS §11): navigation via <a href>.

import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { PublicFooter, SUPPORT_EMAIL } from "@/components/PublicFooter";
import { useUIStore } from "@/lib/store";
import { Turnstile } from "@/features/auth/Turnstile";
import { api, ApiError } from "@/lib/api";
import { APP_LOCALES } from "@/i18n";
import { useResolvedMode } from "@/theme/useResolvedMode";
import { StoreButtons } from "@/components/StoreButtons";
import "./waitlist.css";

// Same regime as sign-up (src/features/auth/LoginPage.tsx): the real key is locked to the domain, so localhost uses
// Cloudflare's public TEST key for the widget to work in dev.
const TURNSTILE_TEST_KEY = "1x00000000000000000000AA";
const IS_LOCALHOST =
  typeof window !== "undefined" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
const TURNSTILE_SITE_KEY = IS_LOCALHOST ? TURNSTILE_TEST_KEY : import.meta.env.VITE_TURNSTILE_SITE_KEY;

// WHERE to reach the person. It exists because email alone is a weak channel: it lands in spam, goes unanswered,
// and a launch notice nobody opens has notified nobody. Instead of a free "Instagram or WhatsApp" field, the person
// picks the channel and only that field shows.
const CHANNELS = ["whatsapp", "instagram", "telegram", "email"] as const;
type Channel = (typeof CHANNELS)[number];

/** Keyboard per channel. `email` has no field: the email was already asked above. */
const CHANNEL_INPUT: Record<Exclude<Channel, "email">, { type: string; inputMode: "tel" | "text" }> = {
  whatsapp: { type: "tel", inputMode: "tel" },
  instagram: { type: "text", inputMode: "text" },
  telegram: { type: "text", inputMode: "text" },
};

// iPhone waitlist turned off in the redesign: /app shows only Android and web, with no "coming soon". When the App
// Store badge goes in (launchFlags), the list loses its purpose; turn it back on only if needed.
const IOS_WAITLIST = false;

export function AppPage() {
  const { t, i18n } = useTranslation();
  const lng = useUIStore((s) => s.locale);
  const mode = useResolvedMode();

  const [email, setEmail] = useState("");
  const [channel, setChannel] = useState<Channel>("whatsapp");
  const [contact, setContact] = useState("");
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaBlocked, setCaptchaBlocked] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (sending) return;
    setSending(true);
    setError(null);
    const lang = i18n.language?.slice(0, 2);
    try {
      await api.post("/waitlist", {
        email: email.trim(),
        // The Android app is already on Google Play: the list is only for those waiting for the iPhone.
        platform: "ios",
        contact_channel: channel,
        contact: channel === "email" ? undefined : contact.trim() || undefined,
        locale: (APP_LOCALES as readonly string[]).includes(lang) ? lang : undefined,
        turnstile_token: captchaToken ?? undefined,
      });
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 429 ? "rate" : "generic");
    } finally {
      setSending(false);
    }
  }

  return (
    <main className="ap-shell">
      <div className="eut-atmo" aria-hidden="true" />

      <header className="ap-top">
        <a className="ap-back" href="/">
          <span aria-hidden="true">←</span>
          {t("legal.back").replace(/^\s*←\s*/, "")}
        </a>
        <span className="ap-wordmark">eutimea</span>
      </header>

      {/* FIRST SCREEN: shows the product that exists today and makes clear the stores come later. */}
      <section className="ap-hero">
        <div className="ap-copy">
          <h1 className="ap-title">{t("app.title")}</h1>
          <p className="ap-lede">{t("app.lede")}</p>
          <StoreButtons className="ap-stores" />
          <div className="ap-ctas">
            <a className="ap-btn ap-btn--primary" href="/signup">
              {t("app.cta.use")}
            </a>
            {IOS_WAITLIST && (
              <a className="ap-btn ap-btn--ghost" href="#avisar">
                {t("app.cta.notify")}
              </a>
            )}
          </div>
        </div>

        <figure className="ap-phone">
          <img
            src={`/landing/${lng}/${mode}/hoje-mobile.webp`}
            alt={t("lp.app.alt")}
            width={716}
            height={869}
            fetchPriority="high"
          />
        </figure>
      </section>

      {/* Secondary path: whoever got here wants to be told when the native apps ship. */}
      {IOS_WAITLIST && (
        <section className="ap-wait" id="avisar">
          <div className="ap-wait-head">
            <h2 className="ap-wait-title">{t("app.wait.title")}</h2>
            <p className="ap-wait-text">{t("app.wait.text")}</p>
          </div>

          {done ? (
            <div className="ap-done" role="status">
              <p className="ap-done-title">{t("app.done.title")}</p>
              <p className="ap-done-text">{t("app.done.text")}</p>

              <div className="ap-ctas">
                <a className="ap-btn ap-btn--primary" href="/signup">
                  {t("app.done.cta")}
                </a>
                <a className="ap-btn ap-btn--ghost" href="/">
                  {t("app.done.back")}
                </a>
              </div>
            </div>
          ) : (
            <form className="ap-form" onSubmit={submit} aria-label={t("app.form.title")}>
              <label className="ap-field">
                <span className="ap-label">{t("app.form.email")}</span>
                <input
                  className="ap-input"
                  type="email"
                  required
                  autoComplete="email"
                  inputMode="email"
                  maxLength={254}
                  placeholder={t("app.form.emailPlaceholder")}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>

              <fieldset className="ap-fieldset">
                <legend className="ap-label">{t("app.form.channel")}</legend>
                <div className="ap-choices">
                  {CHANNELS.map((ch) => (
                    <label key={ch} className={`ap-choice${channel === ch ? " is-on" : ""}`}>
                      <input
                        type="radio"
                        name="channel"
                        value={ch}
                        checked={channel === ch}
                        onChange={() => setChannel(ch)}
                      />
                      {t(`app.channel.${ch}`)}
                    </label>
                  ))}
                </div>
                {channel !== "email" ? (
                  <label className="ap-field ap-field--channel">
                    <span className="ap-label">{t(`app.channelField.${channel}`)}</span>
                    <input
                      className="ap-input"
                      type={CHANNEL_INPUT[channel].type}
                      inputMode={CHANNEL_INPUT[channel].inputMode}
                      maxLength={120}
                      placeholder={t(`app.channelPlaceholder.${channel}`)}
                      value={contact}
                      onChange={(e) => setContact(e.target.value)}
                    />
                  </label>
                ) : null}
              </fieldset>

              {TURNSTILE_SITE_KEY ? (
                <Turnstile
                  siteKey={TURNSTILE_SITE_KEY}
                  action="waitlist"
                  onToken={setCaptchaToken}
                  onLoadError={() => setCaptchaBlocked(true)}
                />
              ) : null}
              {captchaBlocked ? <p className="ap-hint">{t("auth.captchaBlocked")}</p> : null}

              {error ? (
                <p className="ap-error" role="alert">
                  {error === "rate" ? t("app.form.errorRate") : t("app.form.error")}
                </p>
              ) : null}

              <button className="ap-btn ap-btn--primary ap-submit" type="submit" disabled={sending}>
                {sending ? t("app.form.sending") : t("app.form.submit")}
              </button>
            </form>
          )}

          <p className="ap-privacy">
            {t("app.privacy")} <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
          </p>
        </section>
      )}

      <PublicFooter />
    </main>
  );
}
