// src/components/LegalLink.tsx — link para /terms ou /privacy. Na web é um link comum; no app abre
// a aba interna do sistema (openLegalPage), a exceção aceita para páginas do site dentro do app.
import type { ReactNode } from "react";
import { isNativeApp, openLegalPage } from "@/lib/native";

export function LegalLink({
  page,
  className,
  children,
}: {
  page: "terms" | "privacy";
  className?: string;
  children: ReactNode;
}) {
  return (
    <a
      className={className}
      href={`/${page}`}
      onClick={(event) => {
        if (!isNativeApp()) return;
        event.preventDefault();
        void openLegalPage(page).catch(() => window.location.assign(`/${page}`));
      }}
    >
      {children}
    </a>
  );
}
