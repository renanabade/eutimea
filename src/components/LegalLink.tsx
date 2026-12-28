// src/components/LegalLink.tsx: link to /terms or /privacy. On the web it is a normal link; in the app it opens the
// system's in-app tab (openLegalPage), the accepted exception for site pages inside the app.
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
