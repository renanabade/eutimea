// src/features/legal/SupportPage.tsx — /support, pública, sem sessão.
// URL de suporte da App Store: tem que abrir deslogado. Mesma moldura de /privacy e /terms.
// Inclui abertura pública de chamado estruturado + atalho para quem já está logado.

import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { SUPPORT_CATEGORIES, type SupportCategory } from "@shared/support";
import { SUPPORT_MESSAGE_MAX, SUPPORT_MESSAGE_MIN, SUPPORT_SUBJECT_MAX, SUPPORT_SUBJECT_MIN } from "@shared/limits";
import { SUPPORT_EMAIL } from "@/components/PublicFooter";
import { Turnstile } from "@/features/auth/Turnstile";
import { ApiError } from "@/lib/api";
import { useCreatePublicSupportTicket } from "@/lib/support";
import { LegalShell } from "./LegalPage";

const TURNSTILE_TEST_KEY = "1x00000000000000000000AA";
const IS_LOCALHOST =
  typeof window !== "undefined" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
const TURNSTILE_SITE_KEY = IS_LOCALHOST ? TURNSTILE_TEST_KEY : import.meta.env.VITE_TURNSTILE_SITE_KEY;

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="lg-sec">
      <h2 className="lg-sec-title">{title}</h2>
      {children}
    </section>
  );
}

function hasSavedSession(): boolean {
  try {
    return typeof window !== "undefined" && localStorage.getItem("eut:session") === "1";
  } catch {
    return false;
  }
}

export function SupportPage() {
  const { t, i18n } = useTranslation();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [category, setCategory] = useState<SupportCategory>("account");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaBlocked, setCaptchaBlocked] = useState(false);
  const [protocol, setProtocol] = useState<string | null>(null);

  const create = useCreatePublicSupportTicket();
  const loggedInHint = hasSavedSession();

  const canSend =
    email.trim().includes("@") &&
    subject.trim().length >= SUPPORT_SUBJECT_MIN &&
    message.trim().length >= SUPPORT_MESSAGE_MIN &&
    !create.isPending;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSend) return;
    create.mutate(
      {
        email: email.trim(),
        name: name.trim() || undefined,
        category,
        subject: subject.trim(),
        message: message.trim(),
        locale: i18n.language.slice(0, 2),
        turnstile_token: captchaToken ?? undefined,
      },
      {
        onSuccess: (res) => {
          setProtocol(res.protocol);
          setSubject("");
          setMessage("");
        },
      },
    );
  };

  const errorMessage =
    create.error instanceof ApiError && create.error.message === "captcha_failed"
      ? t("supportCenter.public.captchaError")
      : create.error instanceof ApiError && create.error.status === 429
        ? t("supportCenter.errorLimit")
        : t("supportCenter.errorGeneric");

  return (
    <LegalShell title={t("support.title")} lede={t("support.lede")}>
      <Section title={t("supportCenter.public.title")}>
        <p className="lg-p">{t("supportCenter.public.lead")}</p>
        {loggedInHint && (
          <div className="lg-callout">
            <p className="lg-p">{t("supportCenter.public.loggedInTip")}</p>
            <a className="eut-btn-outline lg-callout-btn" href="/settings#settings-help">
              {t("supportCenter.public.loggedInAction")}
            </a>
          </div>
        )}
        {protocol ? (
          <div className="lg-ticket-done" role="status">
            <p className="lg-ticket-done-title">{t("supportCenter.createdTitle", { protocol })}</p>
            <p className="lg-p">{t("supportCenter.public.sentBody", { email })}</p>
            <button
              type="button"
              className="eut-btn-outline lg-callout-btn"
              onClick={() => {
                setProtocol(null);
                create.reset();
              }}
            >
              {t("supportCenter.public.sendAnother")}
            </button>
          </div>
        ) : (
          <form className="lg-ticket-form" onSubmit={handleSubmit}>
            <div className="lg-ticket-grid">
              <label className="lg-field">
                <span className="lg-label">{t("supportCenter.public.emailLabel")}</span>
                <input
                  className="lg-input"
                  type="email"
                  autoComplete="email"
                  required
                  maxLength={254}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t("supportCenter.public.emailPlaceholder")}
                />
              </label>
              <label className="lg-field">
                <span className="lg-label">{t("supportCenter.public.nameLabel")}</span>
                <input
                  className="lg-input"
                  type="text"
                  autoComplete="name"
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t("supportCenter.public.namePlaceholder")}
                />
              </label>
            </div>
            <div className="lg-field">
              <span className="lg-label">{t("supportCenter.categoryLabel")}</span>
              <div className="lg-cats" role="group" aria-label={t("supportCenter.categoryLabel")}>
                {SUPPORT_CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className="lg-cat-btn"
                    aria-pressed={category === cat}
                    onClick={() => setCategory(cat)}
                  >
                    {t(`supportCenter.cat.${cat}`)}
                  </button>
                ))}
              </div>
            </div>
            <label className="lg-field">
              <span className="lg-label">{t("supportCenter.subjectLabel")}</span>
              <input
                className="lg-input"
                type="text"
                required
                maxLength={SUPPORT_SUBJECT_MAX}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder={t("supportCenter.subjectPlaceholder")}
              />
            </label>
            <label className="lg-field">
              <span className="lg-label">{t("supportCenter.messageLabel")}</span>
              <textarea
                className="lg-textarea"
                required
                rows={4}
                maxLength={SUPPORT_MESSAGE_MAX}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder={t("supportCenter.messagePlaceholder")}
              />
            </label>
            {TURNSTILE_SITE_KEY ? (
              <Turnstile
                siteKey={TURNSTILE_SITE_KEY}
                action="support"
                onToken={setCaptchaToken}
                onLoadError={() => setCaptchaBlocked(true)}
              />
            ) : null}
            {captchaBlocked ? <p className="lg-hint">{t("auth.captchaBlocked")}</p> : null}
            {create.isError ? (
              <p className="lg-error" role="alert">
                {errorMessage}
              </p>
            ) : null}
            <div className="lg-ticket-foot">
              <p className="lg-hint">
                {t("supportCenter.minHint", {
                  subjectMin: SUPPORT_SUBJECT_MIN,
                  messageMin: SUPPORT_MESSAGE_MIN,
                })}
              </p>
              <button type="submit" className="eut-btn-solid" disabled={!canSend}>
                {create.isPending ? t("supportCenter.sending") : t("supportCenter.send")}
              </button>
            </div>
          </form>
        )}
      </Section>

      <Section title={t("support.contact.title")}>
        <p className="lg-p">
          {t("support.contact.text")}{" "}
          <a className="lg-link" href={`mailto:${SUPPORT_EMAIL}`}>
            {SUPPORT_EMAIL}
          </a>
        </p>
        <p className="lg-p">{t("support.contact.note")}</p>
      </Section>
      <Section title={t("support.account.title")}>
        <p className="lg-p">{t("support.account.text")}</p>
      </Section>
      <Section title={t("support.billing.title")}>
        <p className="lg-p">{t("support.billing.text")}</p>
      </Section>
      <Section title={t("support.deletion.title")}>
        <p className="lg-p">{t("support.deletion.text")}</p>
        <p className="lg-p">
          <a className="lg-link" href="/delete-account">
            {t("support.deletion.link")}
          </a>
        </p>
      </Section>
      <Section title={t("support.removed.title")}>
        <p className="lg-p">{t("support.removed.text")}</p>
        <p className="lg-p">
          <a className="lg-link" href="/settings#settings-data">
            {t("support.removed.link")}
          </a>
        </p>
      </Section>
      <Section title={t("support.platforms.title")}>
        <p className="lg-p">{t("support.platforms.text")}</p>
      </Section>
      <Section title={t("support.legal.title")}>
        <p className="lg-p">{t("support.legal.text")}</p>
        <p className="lg-p">
          <a className="lg-link" href="/privacy">
            {t("support.legal.privacy")}
          </a>
          {" · "}
          <a className="lg-link" href="/terms">
            {t("support.legal.terms")}
          </a>
        </p>
      </Section>
    </LegalShell>
  );
}
