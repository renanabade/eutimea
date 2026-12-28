// src/features/landing/landingMotion.ts: landing motion: sections enter gently when they appear on screen.
// Scrolling is always the browser's: nothing intercepts the mouse wheel (the #126 version smoothed the wheel with
// inertia, and the page responded with delay). With "reduce motion", nothing moves and everything appears in place.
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

    // Only what is still below the fold waits to enter; what is already in view appears directly.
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
