import { useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth";
import { useBillingStatus } from "@/lib/assistant";
import {
  STORE_STEP_TIMEOUT_MS,
  expireNativePurchasePending,
  hasPendingNativePurchase,
  loadNativeOffers,
  nativePurchaseCanceled,
  nativePurchaseFailure,
  purchaseNativeOffer,
  restoreNativePurchases,
  syncNativePurchase,
  type NativeOffers,
  type NativePurchaseFailure,
} from "@/lib/nativePurchases";
import { billingFlowText } from "@/i18n/billingFlow";
import { usePaywallView } from "@/lib/productMetrics";
import { recordOnboardingJourney } from "./journeyMetrics";
import styles from "./native-premium-checkout.module.css";
import { LegalLink } from "@/components/LegalLink";

type Cycle = "monthly" | "annual";
type Action = "purchase" | "restore" | "check";
type Message = NativePurchaseFailure | "restore_empty" | "pendingExpired" | "storeError";

const offline = () => typeof navigator !== "undefined" && navigator.onLine === false;

/**
 * Oferta nativa mostra somente preços confirmados pela loja; direito vem sempre do Worker.
 * "Assinar" e "Restaurar" nunca somem: pendência, loja fora ou rede fora viram aviso e "Tentar novamente".
 */
export function NativePremiumCheckout({ onSuccess }: { onSuccess: () => void }) {
  const { i18n } = useTranslation();
  const t = billingFlowText(i18n.language);
  const user = useAuth().data;
  const billing = useBillingStatus();
  const queryClient = useQueryClient();
  usePaywallView();
  const [offers, setOffers] = useState<NativeOffers | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  // O anual vem marcado: é o pacote mais vantajoso da oferta da loja.
  const [selected, setSelected] = useState<Cycle>("annual");
  const [message, setMessage] = useState<Message | null>(null);
  const [lastAction, setLastAction] = useState<Action | null>(null);
  // O status do plano também tem prazo: sem resposta em 10 s, a tela segue para a loja.
  const [billingSlow, setBillingSlow] = useState(false);
  useEffect(() => {
    if (!billing.isLoading) return;
    const timer = setTimeout(() => setBillingSlow(true), STORE_STEP_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [billing.isLoading]);

  useEffect(() => {
    let active = true;
    if (!user?.id) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadFailed(false);
    void loadNativeOffers(user.id)
      .then((next) => {
        if (active) {
          setOffers(next.offers);
          setLoadFailed(!!next.failed);
        }
      })
      .catch(() => {
        if (active) {
          setOffers(null);
          setLoadFailed(true);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user?.id, loadAttempt]);

  // Com a rede de volta, a loja é consultada de novo sem exigir toque.
  useEffect(() => {
    if (offers || typeof window === "undefined") return;
    const reload = () => setLoadAttempt((value) => value + 1);
    window.addEventListener("online", reload);
    return () => window.removeEventListener("online", reload);
  }, [offers]);

  useEffect(() => {
    if (!user?.id) return;
    if (expireNativePurchasePending(user.id)) {
      setPending(false);
      setMessage("pendingExpired");
      return;
    }
    const isPending = hasPendingNativePurchase(user.id);
    setPending(isPending);
    if (!isPending) return;
    let active = true;
    // Reabrir reconcilia com a loja: sem compra ativa no RevenueCat, a pendência cai.
    void syncNativePurchase(user.id, true)
      .then(async (result) => {
        if (!active) return;
        await queryClient.invalidateQueries({ queryKey: ["billing-status"] });
        const stillPending = hasPendingNativePurchase(user.id);
        setPending(stillPending);
        if (result.active) onSuccess();
        else if (stillPending) setMessage("pending");
      })
      .catch(() => {
        if (active) {
          setPending(hasPendingNativePurchase(user.id));
          setMessage("pending");
        }
      });
    return () => {
      active = false;
    };
    // The account-scoped marker is checked once on mount/account switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const finish = async (result: { active: boolean }, restored: boolean) => {
    await queryClient.invalidateQueries({ queryKey: ["billing-status"] });
    const stillPending = hasPendingNativePurchase(user!.id);
    setPending(stillPending);
    if (result.active) onSuccess();
    else setMessage(stillPending ? "pending" : restored ? "restore_empty" : null);
  };
  const run = async (action: Action) => {
    if (!user?.id || busy) return;
    if (action === "purchase" && !offers) return;
    setBusy(true);
    setMessage(null);
    setLastAction(action);
    if (action === "purchase") void recordOnboardingJourney(user, { event: "checkout_started" });
    try {
      const result =
        action === "purchase"
          ? await purchaseNativeOffer(user.id, offers![selected])
          : action === "restore"
            ? await restoreNativePurchases(user.id)
            : await syncNativePurchase(user.id, true);
      await finish(result, action === "restore");
    } catch (error) {
      setPending(hasPendingNativePurchase(user.id));
      if (!nativePurchaseCanceled(error)) setMessage(nativePurchaseFailure(user.id, error));
    } finally {
      setBusy(false);
    }
  };
  const retry = () => {
    if (!offers || !lastAction) {
      setMessage(null);
      setLoadAttempt((value) => value + 1);
      return;
    }
    void run(lastAction);
  };

  const legal = (
    <p className={styles.legal}>
      <LegalLink page="terms">{t.terms}</LegalLink>
      <LegalLink page="privacy">{t.privacy}</LegalLink>
    </p>
  );
  const canRetry = message === "offline" || message === "error" || (!offers && loadFailed);
  const notice = message ?? (pending ? "pending" : null);

  const renewalNote = (
    <p className={styles.note}>
      {Capacitor.getPlatform() === "ios"
        ? t.renewalIos
        : Capacitor.getPlatform() === "android"
          ? t.renewalAndroid
          : t.renewal}
    </p>
  );
  // Sem os preços da loja a tela NUNCA fica vazia (#144, rejeição 2.1 no iPad): os dois planos, a
  // regra de renovação, Termos, Privacidade, "Tentar novamente" e "Restaurar" aparecem sempre. O
  // preço só vem da loja; enquanto ela não responde, a linha do plano diz isso.
  const shell = (status: string, waiting: boolean) => (
    <section className={styles.panel} aria-label={t.title}>
      <h3>{t.title}</h3>
      <ul className={styles.plans} aria-label={t.choose}>
        {(["annual", "monthly"] as const).map((cycle) => (
          <li key={cycle}>
            {t[cycle]} · {waiting ? t.loading : t.priceUnknown}
          </li>
        ))}
      </ul>
      {renewalNote}
      <p className={styles.message} role="status" aria-live="polite">
        {status}
      </p>
      <div className={styles.actions}>
        {!waiting && (
          <button className="eut-btn-solid" type="button" disabled={busy} onClick={retry}>
            {t.retry}
          </button>
        )}
        {pending && !waiting && (
          <button className="eut-btn-outline" type="button" disabled={busy} onClick={() => void run("check")}>
            {t.checkPurchase}
          </button>
        )}
        <button
          className="eut-btn-outline"
          type="button"
          disabled={busy || !user?.id}
          onClick={() => void run("restore")}
        >
          {t.restore}
        </button>
      </div>
      {!waiting && notice && t[notice] !== status && (
        <p className={styles.message} role="status">
          {t[notice]}
        </p>
      )}
      {legal}
    </section>
  );
  // Consultando a loja. O prazo de cada etapa (STORE_STEP_TIMEOUT_MS) garante que isto termina.
  if ((billing.isLoading && !billingSlow) || loading) return shell(t.loading, true);
  if (billing.data?.entitlement) return <p>{t.alreadyActive}</p>;
  if (!offers) return shell(t[loadFailed ? (offline() ? "offline" : "storeError") : "unavailable"], false);
  return (
    <section className={styles.panel} aria-label={t.title}>
      <h3>{t.title}</h3>
      <fieldset className={styles.options} disabled={busy}>
        <legend>{t.choose}</legend>
        {(["annual", "monthly"] as const).map((cycle) => (
          <label key={cycle} className={styles.option}>
            <input
              type="radio"
              name="native-premium-cycle"
              checked={selected === cycle}
              onChange={() => setSelected(cycle)}
            />
            {t[cycle]} · {offers[cycle].price} {t[`${cycle}Period`]} ({offers[cycle].currency})
          </label>
        ))}
      </fieldset>
      {renewalNote}
      <div className={styles.actions}>
        <button className="eut-btn-solid" type="button" disabled={busy} onClick={() => void run("purchase")}>
          {busy ? t.loading : t.subscribe}
        </button>
        <button className="eut-btn-outline" type="button" disabled={busy} onClick={() => void run("restore")}>
          {t.restore}
        </button>
        {pending && (
          <button className="eut-btn-outline" type="button" disabled={busy} onClick={() => void run("check")}>
            {t.checkPurchase}
          </button>
        )}
        {canRetry && (
          <button className="eut-btn-outline" type="button" disabled={busy} onClick={retry}>
            {t.retry}
          </button>
        )}
      </div>
      {notice && (
        <p className={styles.message} role="status">
          {t[notice]}
        </p>
      )}
      {legal}
    </section>
  );
}
