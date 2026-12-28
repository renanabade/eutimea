import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  assistantCanSend,
  useAssistantOnboarding,
  useAssistantStatus,
  useAssistantVerifyRequest,
  useCheckout,
  type BillingCycle,
} from "@/lib/assistant";
import { ASSISTANT_MESSAGE_MAX_LENGTH } from "@shared/schemas";
import { renderMarkdownLite } from "@/features/writing/markdown";
import { useUIStore } from "@/lib/store";
import { useAuth } from "@/lib/auth";
import { priceForCountry, formatPrice } from "@/lib/pricing";
import offerStyles from "./premiumOffer.module.css";
import "./assistant.css";
import { useAssistantRuntime } from "./assistantRuntime";
import { DurableAssistantPanel } from "./DurableAssistantPanel";
import { isNativeApp } from "@/lib/native";
import { NativePremiumCheckout } from "@/features/onboarding/NativePremiumCheckout";
import { BrandMark } from "@/components/BrandMark";
export { createAssistantRuntime } from "./assistantRuntime";

type Turn = { role: "user" | "assistant"; content: string; signature?: string };
const starters = [
  "assistant.suggestion.today",
  "assistant.suggestion.week",
  "assistant.suggestion.space",
  "assistant.suggestion.create",
];

// Espera pela confirmação do pagamento na volta do Checkout. O webhook assinado é quem libera o
// plano e ele chega DEPOIS do redirecionamento. Vinte segundos cobrem o caso comum; passando
// disso a tela diz o que está acontecendo em
// vez de mostrar de novo o botão de pagar para quem acabou de pagar.
const CHECKOUT_POLL_INTERVAL_MS = 2_000;
const CHECKOUT_POLL_ATTEMPTS = 10;
// O contador só aparece perto do fim. Um número correndo a cada tecla numa frase curta é ruído; o
// que a pessoa precisa saber é que existe um teto — e isso só importa quando ele está perto.
const COMPOSE_COUNTER_FROM = ASSISTANT_MESSAGE_MAX_LENGTH - 500;

/** Só respostas autenticadas pelo Worker podem voltar como fala do Assistente no próximo turno. */
export function assistantHistoryForRequest(turns: Turn[]): Turn[] {
  return turns.filter((turn) => turn.role === "user" || !!turn.signature).slice(-8);
}

export function AssistantMessage({ content }: { content: string }) {
  return <div className="assistant-message">{renderMarkdownLite(content)}</div>;
}

/** Contador de segundos decorrido — componente isolado para o tick de 1s não re-renderizar o
 * painel inteiro. Zera e recomeça a cada envio (key por `startedAt`); nunca deixa timer órfão. */
function ElapsedSeconds({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [startedAt]);
  return (
    <span className="ast-elapsed" aria-hidden="true">
      {Math.max(0, Math.floor((now - startedAt) / 1000))}s
    </span>
  );
}

/** Símbolo da marca enquanto o Assistente trabalha. A indicação acessível vem do texto;
 * o movimento respeita prefers-reduced-motion. */
function BreathingMark() {
  return <BrandMark className="ast-brand-mark ast-breath" />;
}

const SendGlyph = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 18 18"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M9 14.5V4M9 4l-4 4M9 4l4 4" />
  </svg>
);
const StopGlyph = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <rect x="4" y="4" width="8" height="8" rx="1.4" fill="currentColor" />
  </svg>
);

/** A superfície do Assistente — mesma conversa no popup do desktop e na tela cheia do mobile.
 * A moldura (cabeçalho, fechar, tamanho) é de quem monta: AssistantOverlay. */
export function AssistantPanel() {
  const { t, i18n } = useTranslation();
  const { data: user } = useAuth();
  const price = priceForCountry(user?.price_country);
  const prices = {
    monthly: t("assistant.plan.monthly.price", { price: formatPrice(price.monthly, price.currency, i18n.language) }),
    annual: t("assistant.plan.annual.price", { price: formatPrice(price.annual, price.currency, i18n.language) }),
  };
  const status = useAssistantStatus();
  const onboarding = useAssistantOnboarding();
  const checkout = useCheckout();
  const verify = useAssistantVerifyRequest();
  const { runtime, state } = useAssistantRuntime();
  const text = state.drafts[state.activeId ?? "new"] ?? "";
  const setText = runtime.setDraft;
  const turns = (state.messages[state.activeId ?? ""] ?? []).filter(
    (turn) => turn.role === "user" || turn.state !== "pending",
  );
  const pending = state.pending?.conversationId === state.activeId ? state.pending : null;
  const remotePending = (state.messages[state.activeId ?? ""] ?? []).some(
    (turn) => turn.role === "assistant" && turn.state === "pending",
  );
  const phase = pending?.phase ?? (remotePending ? "thinking" : null);
  const streamingText = pending?.text ?? "";
  const startedAt = pending?.startedAt ?? null;
  const [cycle, setCycle] = useState<BillingCycle>("monthly");
  const [onboardingFinished, setOnboardingFinished] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const composeRef = useRef<HTMLTextAreaElement | null>(null);
  const assistantCheckoutOpen = useUIStore((s) => s.assistantCheckoutOpen);
  const assistantCheckoutReturn = useUIStore((s) => s.assistantCheckoutReturn);
  const clearCheckoutReturn = useUIStore((s) => s.clearAssistantCheckoutReturn);
  const closeAssistant = useUIStore((s) => s.closeAssistant);
  const assistant = status.data;
  const onboardingComplete = assistant?.onboarding_complete || onboardingFinished;
  const isResponding = phase !== null;
  const [checkoutPollRound, setCheckoutPollRound] = useState(0);
  const [checkoutWaitEnded, setCheckoutWaitEnded] = useState(false);
  const refetchStatus = status.refetch;
  const canSend = assistantCanSend(assistant, state.activeId);
  // Free sem cota no mês: o limite aparece só agora, com a data em que as conversas voltam.
  const quota = assistant?.quota;
  const quotaReached =
    !!quota && quota.limit > 0 && quota.remaining === 0
      ? t("assistant.quota.reached", {
          limit: quota.limit,
          date: new Date(quota.reset_at).toLocaleDateString(i18n.language, {
            day: "numeric",
            month: "long",
            timeZone: "UTC",
          }),
        })
      : null;

  // Volta do Checkout: o plano é liberado pelo webhook assinado, que chega depois do
  // redirecionamento. Insistimos na consulta enquanto ele não chega — mostrar o paywall agora
  // seria dizer "você não pagou" para quem acabou de pagar.
  useEffect(() => {
    if (!assistantCheckoutReturn) return;
    if (assistant?.entitlement) {
      clearCheckoutReturn();
      return;
    }
    let attempts = 0;
    const id = window.setInterval(() => {
      attempts += 1;
      void refetchStatus();
      if (attempts >= CHECKOUT_POLL_ATTEMPTS) {
        window.clearInterval(id);
        setCheckoutWaitEnded(true);
      }
    }, CHECKOUT_POLL_INTERVAL_MS);
    return () => window.clearInterval(id);
    // `checkoutPollRound` não é lido aqui de propósito: mudar de valor é o que RECOMEÇA a espera
    // quando a pessoa pede "conferir de novo" depois do fim da primeira janela.
  }, [assistantCheckoutReturn, assistant?.entitlement, clearCheckoutReturn, refetchStatus, checkoutPollRound]);

  // rola a conversa pro fim quando entra turno novo ou chega texto em streaming
  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [turns.length, streamingText, isResponding, state.error]);

  const send = async (message = text.trim()) => {
    if (!message || state.pending || isResponding || !canSend || !assistant?.email_verified) return;
    if (composeRef.current) composeRef.current.style.height = "auto";
    await runtime.send(i18n.language, message);
    await status.refetch();
  };
  const stop = () => {
    void runtime.stop();
  };
  const start = async () => {
    await onboarding.mutateAsync();
    setOnboardingFinished(true);
    await status.refetch();
  };
  const [checkoutError, setCheckoutError] = useState(false);
  const checkoutLabel = t("assistant.checkout.card", { price: prices[cycle] });
  const redirect = async () => {
    setCheckoutError(false);
    try {
      const result = await checkout.mutateAsync({ cycle });
      window.location.assign(result.url);
    } catch {
      setCheckoutError(true);
    }
  };

  if (status.isLoading) return <p className="assistant-state">{t("common.loading")}</p>;

  // O gate mora no servidor (worker/middleware/requireVerifiedEmail.ts). Esta tela não é a
  // tranca — é o caminho de saída no lugar onde a parede aparece, para a pessoa não escrever a
  // mensagem inteira (nem escolher o plano) só para bater num 403 depois.
  if (assistant && !assistant.email_verified && !turns.length)
    return (
      <section className="assistant-verify" aria-labelledby="assistant-verify-title">
        <h2 id="assistant-verify-title">{t("assistant.verify.title")}</h2>
        <p>{t("assistant.verify.body")}</p>
        <button
          className="eut-btn-solid"
          type="button"
          onClick={() => verify.mutate()}
          disabled={verify.isPending || verify.isSuccess}
        >
          {verify.isPending ? t("common.loading") : t("assistant.verify.send")}
        </button>
        {verify.isSuccess ? (
          <p className="assistant-verify-note" role="status">
            {t("assistant.verify.sent")}
          </p>
        ) : null}
        {verify.isError ? (
          <p className="assistant-checkout-error" role="alert">
            {t("assistant.verify.error")}
          </p>
        ) : null}
      </section>
    );

  // Esperar a confirmação só substitui a tela quando o paywall apareceria: quem ainda tem usos
  // gratuitos entra no chat normalmente e a consulta continua rodando por baixo.
  if (assistantCheckoutReturn && !assistant?.entitlement && !assistant?.access)
    return (
      <section className="assistant-checkout-wait" aria-live="polite">
        {checkoutWaitEnded ? (
          <>
            <h2>{t("assistant.checkout.pending")}</h2>
            <p>{t("assistant.checkout.pendingHint")}</p>
            <button
              className="eut-btn-outline"
              type="button"
              onClick={() => {
                setCheckoutWaitEnded(false);
                setCheckoutPollRound((round) => round + 1);
                void refetchStatus();
              }}
            >
              {t("assistant.checkout.recheck")}
            </button>
          </>
        ) : (
          <>
            <p className="ast-activity">
              <BreathingMark />
            </p>
            <h2>{t("assistant.checkout.confirming")}</h2>
            <p>{t("assistant.checkout.confirmingHint")}</p>
          </>
        )}
      </section>
    );

  if (canSend && !onboardingComplete && !turns.length)
    return (
      <section className="assistant-onboarding" aria-labelledby="assistant-onboarding-title">
        <p className="assistant-count">{t("assistant.beta.label")}</p>
        <h2 id="assistant-onboarding-title">{t("assistant.onboarding.title")}</h2>
        <div className="assistant-explainer">
          <p>
            <strong>{t("assistant.onboarding.read.title")}</strong>
            {t("assistant.onboarding.read.body")}
          </p>
          <p>
            <strong>{t("assistant.onboarding.control.title")}</strong>
            {t("assistant.onboarding.control.body")}
          </p>
          <p>
            <strong>{t("assistant.onboarding.privacy.title")}</strong>
            {t("assistant.onboarding.privacy.body")} {t("settings.assistantResearchHint")}
          </p>
        </div>
        <p className="assistant-onboarding-price">
          {t(assistant?.entitlement ? "assistant.onboarding.price" : "assistant.beta.bodyFree")}
        </p>
        <button className="eut-btn-solid" type="button" onClick={() => void start()} disabled={onboarding.isPending}>
          {onboarding.isPending ? t("common.loading") : t("assistant.onboarding.start")}
        </button>
      </section>
    );

  if (assistantCheckoutOpen || (!canSend && !turns.length))
    return (
      <section className={`assistant-upgrade ${offerStyles.offer}`}>
        <p className="assistant-count">{t("settings.plan.paidName")}</p>
        <h2>{t("assistant.free.title")}</h2>
        {quotaReached ? <p>{quotaReached}</p> : null}
        <ul className="assistant-upgrade-benefits">
          <li>{t("settings.plan.benefit.assistant")}</li>
          <li>{t("settings.plan.benefit.finance")}</li>
          <li>{t("settings.plan.benefit.statistics")}</li>
          <li>{t("settings.plan.benefit.themes")}</li>
        </ul>
        <p className={offerStyles.beta}>{t("premium.beta")}</p>
        {isNativeApp() ? (
          <NativePremiumCheckout
            onSuccess={() => {
              void status.refetch();
              closeAssistant();
            }}
          />
        ) : (
          <>
            <fieldset className="assistant-plans">
              <legend>{t("assistant.plan.legend")}</legend>
              {(["monthly", "annual"] as const).map((value) => (
                <label className="assistant-plan" key={value}>
                  <input
                    type="radio"
                    name="assistant-billing-cycle"
                    value={value}
                    checked={cycle === value}
                    onChange={() => setCycle(value)}
                  />
                  <span>{t(`assistant.plan.${value}`)}</span>
                  <strong>{prices[value]}</strong>
                </label>
              ))}
            </fieldset>
            <p className={offerStyles.renewal}>{t(`premium.renewal.${cycle}`)}</p>
          </>
        )}
        <div className={offerStyles.actions}>
          {!isNativeApp() && (
            <button
              className="eut-btn-solid"
              type="button"
              onClick={() => void redirect()}
              disabled={checkout.isPending}
            >
              {checkout.isPending ? t("common.loading") : checkoutLabel}
            </button>
          )}
          {!assistant?.entitlement && (
            <button
              className="eut-btn-outline"
              type="button"
              onClick={() => {
                closeAssistant();
                if (window.location.pathname === "/assistant") window.location.assign("/");
              }}
            >
              {t("premium.continueFree")}
            </button>
          )}
        </div>
        <p>{t("first.free")}</p>
        {!isNativeApp() && <p className="assistant-payment-note">{t("assistant.checkout.secure")}</p>}
        {checkoutError ? (
          <p className="assistant-checkout-error" role="alert">
            {t("assistant.checkout.error")}
          </p>
        ) : null}
      </section>
    );

  if (assistant?.durable) return <DurableAssistantPanel intro={t("assistant.beta.body")} />;
  return (
    <>
      <div className="assistant-chat" ref={scrollRef}>
        <p className="assistant-payment-note">
          {t(assistant?.entitlement ? "assistant.beta.body" : "assistant.beta.bodyFree")}
        </p>
        {turns.length === 0 && !isResponding ? (
          <div className="assistant-welcome">
            <p className="assistant-welcome-lede">{t("assistant.welcome")}</p>
            <span className="assistant-starters-label">{t("assistant.startersLabel")}</span>
            <div className="assistant-starters">
              {starters.map((key) => (
                <button key={key} type="button" disabled={isResponding} onClick={() => void send(t(key))}>
                  <span>{t(key)}</span>
                  <span className="assistant-starter-go" aria-hidden="true">
                    →
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="assistant-thread">
            {state.activeId && state.older[state.activeId] ? (
              <button type="button" onClick={() => void runtime.load(state.activeId!, true)}>
                {t("assistant.conversations.older")}
              </button>
            ) : null}
            <div aria-live="polite">
              {turns.map((turn, i) => (
                <article className={`assistant-turn assistant-turn--${turn.role}`} key={`${turn.role}-${i}`}>
                  <span>{turn.role === "user" ? t("assistant.you") : t("assistant.name")}</span>
                  {turn.role === "assistant" ? <AssistantMessage content={turn.content} /> : <p>{turn.content}</p>}
                  {turn.state === "interrupted" || turn.state === "failed" ? (
                    <p className={turn.state === "interrupted" ? "assistant-cancelled" : undefined} role="status">
                      {t(`assistant.conversations.${turn.state}`)}
                    </p>
                  ) : null}
                  {(turn.result?.receipt?.succeeded ?? 0) > 0 ? (
                    <p className="assistant-receipt">
                      {t("assistant.conversations.receipt", { count: turn.result!.receipt!.succeeded })}
                    </p>
                  ) : null}
                </article>
              ))}
            </div>
            {isResponding && (
              <article className="assistant-turn assistant-turn--assistant assistant-turn--pending">
                <span>{t("assistant.name")}</span>
                {/* o texto parcial em streaming é decorativo pro leitor de tela — a resposta final
                    entra na região aria-live acima uma única vez, sem tagarelar token a token. */}
                {streamingText ? (
                  <div aria-hidden="true">
                    <AssistantMessage content={streamingText} />
                  </div>
                ) : (
                  <p className="ast-activity">
                    <BreathingMark />
                    <span aria-hidden="true">{t("assistant.working")}</span>
                    {startedAt !== null && <ElapsedSeconds startedAt={startedAt} />}
                  </p>
                )}
              </article>
            )}
          </div>
        )}
        <p className="eut-sr-only" role="status">
          {isResponding ? t("assistant.working") : ""}
        </p>
        {state.error ? (
          <p className="assistant-state" role="alert">
            {t("assistant.error")}{" "}
            {state.retry ? (
              <button type="button" onClick={() => void runtime.retry()}>
                {t("assistant.conversations.retry")}
              </button>
            ) : null}
          </p>
        ) : null}
        {!canSend && quotaReached ? (
          <p className="assistant-state">
            {quotaReached}{" "}
            <button type="button" onClick={() => useUIStore.setState({ assistantCheckoutOpen: true })}>
              {t("assistant.quota.upgrade")}
            </button>
          </p>
        ) : !canSend || !assistant?.email_verified ? (
          <p className="assistant-state">{t("assistant.conversations.readOnly")}</p>
        ) : null}
      </div>
      <form
        className="assistant-compose"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <textarea
          ref={composeRef}
          disabled={!canSend || !assistant?.email_verified}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onInput={(e) => {
            const el = e.currentTarget;
            el.style.height = "auto";
            el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          maxLength={ASSISTANT_MESSAGE_MAX_LENGTH}
          rows={1}
          placeholder={t("assistant.placeholder")}
          aria-label={t("assistant.placeholder")}
        />
        {/* Colar uma lista longa esbarrava no teto e o navegador descartava o excedente EM
            SILÊNCIO — a pessoa via metade dos livros chegarem sem nenhuma explicação. Visual:
            `aria-hidden` porque um número que muda a cada tecla vira tagarelice no leitor de tela;
            para quem lê por áudio o próprio `maxlength` do campo já é anunciado. */}
        {text.length >= COMPOSE_COUNTER_FROM ? (
          <span className="assistant-compose-count" aria-hidden="true">
            {t("assistant.compose.remaining", { count: ASSISTANT_MESSAGE_MAX_LENGTH - text.length })}
          </span>
        ) : null}
        {isResponding ? (
          <button
            type="button"
            className="ast-control ast-control--stop"
            onClick={stop}
            aria-label={t("assistant.stopA11y")}
          >
            <StopGlyph />
          </button>
        ) : (
          <button
            type="submit"
            className="ast-control ast-control--send"
            disabled={!text.trim() || !canSend || !assistant?.email_verified || !!state.pending}
            aria-label={t("assistant.send")}
          >
            <SendGlyph />
          </button>
        )}
      </form>
    </>
  );
}
