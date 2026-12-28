// App opening times (#47): `boot` (until React's first render), `dexie-hydrate` (local encrypted cache restoring
// the queries) and `first-paint-hoje` (Today painted with content, when it is the first screen). They stay in the
// browser's Performance panel as `performance.measure`; a fraction of openings sends only the durations to the
// server, if the person has not turned metrics off.
import { useEffect } from "react";
import { Capacitor } from "@capacitor/core";
import { BOOT_TIMING_SAMPLE_RATE, type BootTiming } from "@shared/performanceMetrics";
import { api } from "./api";
import { useAuth } from "./auth";
import { useLocalSession } from "./sessionMode";

let bootPath: string | null = null;
let remembered = false;
let reported = false;

function measure(name: string, start: number) {
  try {
    performance.measure(name, { start, end: performance.now() });
  } catch {
    /* browser without User Timing L3 */
  }
}

function duration(name: string): number | null {
  const entry = performance.getEntriesByName(name, "measure").at(-1);
  return entry ? Math.min(120_000, Math.round(entry.duration)) : null;
}

/** Measures the local cache restoration without changing what it returns. */
export function measureHydrate<T>(work: Promise<T>): Promise<T> {
  const start = performance.now();
  return work.finally(() => measure("dexie-hydrate", start));
}

/** Called right before the first render: from the start of navigation until here. */
export function measureBoot(hadSession: boolean) {
  bootPath = location.pathname;
  remembered = hadSession;
  measure("boot", 0);
}

function report(allowed: boolean) {
  const boot = duration("boot");
  if (!allowed || boot === null || !navigator.onLine || Math.random() >= BOOT_TIMING_SAMPLE_RATE) return;
  const platform = Capacitor.getPlatform();
  const sample: BootTiming = {
    platform: platform === "ios" || platform === "android" ? platform : "web",
    remembered,
    boot,
    dexie_hydrate: duration("dexie-hydrate"),
    first_paint_today: duration("first-paint-hoje"),
  };
  void api.post("/metrics/boot-timing", sample).catch(() => {});
}

/** Today calls it when it has content to show; measures and reports once per opening. */
export function useTodayPaintTiming(ready: boolean) {
  const { data: user } = useAuth();
  const local = useLocalSession();
  const allowed = !!user?.product_metrics_enabled && !local;
  useEffect(() => {
    if (!ready || reported) return;
    reported = true;
    // A tab opened in the background does not paint: without a frame within 1 s, Today goes unmeasured instead of
    // sending a time that belongs to the waiting, not the app.
    let painted = false;
    const fallback = window.setTimeout(() => {
      if (!painted) report(allowed);
    }, 1000);
    requestAnimationFrame(() => {
      painted = true;
      window.clearTimeout(fallback);
      if (bootPath === "/") measure("first-paint-hoje", 0);
      report(allowed);
    });
  }, [ready, allowed]);
}
