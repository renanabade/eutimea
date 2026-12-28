// src/lib/nativeNotices.ts — avisos datados que as próprias ferramentas calculam (contas a vencer,
// provas e entregas). O texto já vem traduzido; o aparelho só agenda e dispara (Notifier.kt,
// NoticePlan.swift). Cada ferramenta publica a sua lista; o retrato dos widgets junta todas.
import { useSyncExternalStore } from "react";

export type NoticeKind = "bills" | "study";
export type DeviceNotice = {
  /** Único e estável enquanto o aviso valer (muda se a data mudar). */
  key: string;
  /** "YYYY-MM-DD" e "HH:MM" locais do aparelho. */
  date: string;
  at: string;
  title: string;
  body: string;
  /** Tela que o toque abre: "finance" ou "source/<id>" (widgetDestination). */
  path: string;
};

let lists: Partial<Record<NoticeKind, { account: string; notices: DeviceNotice[] }>> = {};
const observers = new Set<() => void>();

export function publishNotices(kind: NoticeKind, account: string, notices: DeviceNotice[]) {
  const current = lists[kind];
  if (current && current.account === account && JSON.stringify(current.notices) === JSON.stringify(notices)) return;
  lists = { ...lists, [kind]: { account, notices } };
  for (const observer of observers) observer();
}

const subscribe = (observer: () => void) => {
  observers.add(observer);
  return () => {
    observers.delete(observer);
  };
};
export function useNotices() {
  return useSyncExternalStore(
    subscribe,
    () => lists,
    () => lists,
  );
}

/** Os avisos desta conta que as preferências deixam passar. */
export function noticesFor(all: typeof lists, account: string, allow: Record<NoticeKind, boolean>): DeviceNotice[] {
  return (Object.keys(all) as NoticeKind[])
    .filter((kind) => allow[kind] && all[kind]?.account === account)
    .flatMap((kind) => all[kind]!.notices);
}
