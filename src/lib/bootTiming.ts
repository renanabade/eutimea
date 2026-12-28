// Tempos de abertura do app (#47): `boot` (até o primeiro render do React), `dexie-hydrate` (cache
// cifrado local repondo as consultas) e `first-paint-hoje` (o Hoje pintado com conteúdo, quando é a
// primeira tela). Ficam no painel Performance do navegador como `performance.measure`; uma fração
// das aberturas manda só as durações ao servidor, se a pessoa não desligou as métricas.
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
    /* navegador sem User Timing L3 */
  }
}

function duration(name: string): number | null {
  const entry = performance.getEntriesByName(name, "measure").at(-1);
  return entry ? Math.min(120_000, Math.round(entry.duration)) : null;
}

/** Mede a reposição do cache local sem mudar o que ela devolve. */
export function measureHydrate<T>(work: Promise<T>): Promise<T> {
  const start = performance.now();
  return work.finally(() => measure("dexie-hydrate", start));
}

/** Chamado logo antes do primeiro render: do início da navegação até aqui. */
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

/** O Hoje chama quando tem conteúdo para mostrar; mede e reporta uma vez por abertura. */
export function useTodayPaintTiming(ready: boolean) {
  const { data: user } = useAuth();
  const local = useLocalSession();
  const allowed = !!user?.product_metrics_enabled && !local;
  useEffect(() => {
    if (!ready || reported) return;
    reported = true;
    // Aba aberta em segundo plano não pinta: sem quadro em 1 s, o Hoje fica sem medida em vez de
    // mandar um tempo que é da espera, não do app.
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
