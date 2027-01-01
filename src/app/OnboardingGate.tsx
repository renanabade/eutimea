import { useEffect, useState } from "react";
import { RouterProvider } from "@tanstack/react-router";
import type { User } from "@shared/types";
import { useLocalSession } from "@/lib/sessionMode";
import { ProductMetricsBridge } from "@/lib/productMetrics";
import { saveJourney } from "@/features/onboarding/journey";
import { recordOnboardingJourney } from "@/features/onboarding/journeyMetrics";
import { isOnboarded, markOnboarded } from "./onboarding-flag";
import { router } from "./router";
import { FreshDataBridge } from "./FreshDataBridge";
import { BootMark } from "@/components/BootMark";

/** Mounts the app. The introduction never blocks: a new account (users.onboarded_at is the
 *  account's answer, never a guess from content) is marked on its first entry and opens on Today. */
export function OnboardingGate({ user }: { user: User }) {
  const localSession = useLocalSession();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!localSession && user.onboarded_at == null) {
      // The journey events keep measuring arrival and the first action, now taken from Today.
      if (!isOnboarded(user)) {
        saveJourney(user.id, { state: "active" });
        void recordOnboardingJourney(user, { event: "journey_started" }).then(() =>
          recordOnboardingJourney(user, { event: "journey_finished" }),
        );
      }
      markOnboarded(user.id);
    }
    // Payments and Google Calendar started in the old introduction return to "/?onboarding=resume&…":
    // the plan result belongs to Settings and the calendar result to the Calendar.
    const params = new URLSearchParams(window.location.search);
    if (params.get("onboarding") === "resume") {
      const checkout = params.get("checkout"),
        google = params.get("google");
      const href = checkout
        ? `/settings?checkout=${encodeURIComponent(checkout)}#settings-plan`
        : google
          ? `/calendar?google=${encodeURIComponent(google)}`
          : "/";
      void router.navigate({ href, replace: true }).finally(() => setReady(true));
      return;
    }
    setReady(true);
    // The gate is keyed by account in AuthGate; this runs once per signed-in account.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The same loading mark as AuthGate: after the code, never an empty screen.
  if (!ready) return <BootMark />;
  return (
    <>
      <ProductMetricsBridge enabled={!localSession && user.product_metrics_enabled} />
      <FreshDataBridge user={user} />
      <RouterProvider router={router} />
    </>
  );
}
