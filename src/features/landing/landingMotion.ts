// src/features/landing/landingMotion.ts — movimento da landing: as seções entram de leve quando
// aparecem na tela. A rolagem é sempre a do navegador: nada intercepta a roda do mouse (a versão de #126
// suavizava a roda com inércia, e a página respondia com atraso). Com "reduzir movimento", nada
// se mexe e tudo já aparece no lugar.
import { useEffect, type RefObject } from "react";

export function useLandingMotion(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const host = root.current;
    if (!host || typeof window === "undefined" || !window.matchMedia) return;
    const reveals = Array.from(host.querySelectorAll<HTMLElement>("[data-reveal]"));
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) {
      for (const el of reveals) el.dataset.reveal = "in";
      return;
    }

    // Só o que ainda está abaixo da dobra espera para entrar; o que já está à vista aparece direto.
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          (entry.target as HTMLElement).dataset.reveal = "in";
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.08 },
    );
    for (const el of reveals) {
      if (el.getBoundingClientRect().top < window.innerHeight) el.dataset.reveal = "in";
      else {
        el.dataset.reveal = "wait";
        observer.observe(el);
      }
    }

    return () => observer.disconnect();
  }, [root]);
}
