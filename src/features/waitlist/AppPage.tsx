// src/features/waitlist/AppPage.tsx — página pública /app.
//
// A pergunta que ela responde é simples: "cadê o app pra Android e iPhone?". Os apps nativos
// estão em desenvolvimento; o produto que existe hoje é a versão web, que funciona no navegador
// do celular. A página mostra isso sem vender PWA como substituto do app nativo e mantém a lista
// de espera como caminho secundário para quem quer ser avisado quando as lojas chegarem.
//
// Sem contador de inscritos, fila, contagem regressiva ou urgência artificial. Fora do router
// (o router só monta logado — CONTRACTS §11): navegação por <a href>.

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

// Mesmo regime do cadastro (src/features/auth/LoginPage.tsx): a chave real trava no domínio, então
// localhost usa a chave de TESTE pública da Cloudflare pro widget funcionar no dev.
const TURNSTILE_TEST_KEY = "1x00000000000000000000AA";
const IS_LOCALHOST =
  typeof window !== "undefined" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
const TURNSTILE_SITE_KEY = IS_LOCALHOST ? TURNSTILE_TEST_KEY : import.meta.env.VITE_TURNSTILE_SITE_KEY;

// POR ONDE falar com a pessoa. Existe porque e-mail sozinho é canal fraco: cai no spam, fica sem
// resposta, e um aviso de lançamento que ninguém abre não avisou ninguém. Em vez de um campo livre
// "Instagram ou WhatsApp", a pessoa escolhe o canal e o campo que aparece é só aquele.
const CHANNELS = ["whatsapp", "instagram", "telegram", "email"] as const;
type Channel = (typeof CHANNELS)[number];

/** Teclado por canal. `email` não tem campo — o e-mail já foi pedido acima. */
const CHANNEL_INPUT: Record<Exclude<Channel, "email">, { type: string; inputMode: "tel" | "text" }> = {
  whatsapp: { type: "tel", inputMode: "tel" },
  instagram: { type: "text", inputMode: "text" },
  telegram: { type: "text", inputMode: "text" },
};

// Lista de espera do iPhone desligada na reforma: /app mostra só Android e web, sem "em breve".
// Quando o selo da App Store entrar (launchFlags), a lista perde o sentido; religue só se for preciso.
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
        // O app Android já está no Google Play: a lista é só de quem espera o iPhone.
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

      {/* PRIMEIRA TELA — mostra o produto que existe hoje e deixa claro que as lojas vêm depois. */}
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

      {/* Caminho secundário: quem chegou aqui quer ser avisado quando os apps nativos saírem. */}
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
