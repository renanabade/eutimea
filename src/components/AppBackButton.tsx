import { useEffect, type ReactNode } from "react";
import { useCanGoBack, useLocation, useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth";
import { rememberNavigationScope, shouldUseAppHistory } from "@/lib/navigationBack";
import { useOnboardingAction } from "@/features/onboarding/actionContext";

export function NavigationHistoryScope({ ownerId }: { ownerId: string }) {
  const index = useLocation({ select: (location) => location.state.__TSR_index });
  useEffect(() => {
    rememberNavigationScope(ownerId, index);
  }, [ownerId, index]);
  return null;
}

export function AppBackButton({
  fallbackTo,
  className,
  children,
  onBeforeBack,
}: {
  fallbackTo: string;
  className?: string;
  children?: ReactNode;
  onBeforeBack?: () => void;
}) {
  const { t } = useTranslation();
  const { data: me } = useAuth();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const index = useLocation({ select: (location) => location.state.__TSR_index });
  const ownerId = me?.id ?? "";
  const onboardingAction = useOnboardingAction();

  const goBack = () => {
    onBeforeBack?.();
    if (canGoBack && shouldUseAppHistory(ownerId, index)) {
      router.history.back();
      return;
    }
    void router.navigate({ to: fallbackTo as "/", replace: true });
  };

  if (onboardingAction) return null;
  return (
    <button type="button" className={["eut-app-back", className].filter(Boolean).join(" ")} onClick={goBack}>
      {children ?? (
        <>
          <span aria-hidden="true">←</span> {t("common.back")}
        </>
      )}
    </button>
  );
}
