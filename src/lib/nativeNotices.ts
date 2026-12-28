// src/lib/nativeNotices.ts: dated notices computed by the tools themselves (bills due, exams and assignments). The
// text already comes translated; the device only schedules and fires (Notifier.kt, NoticePlan.swift). Each tool
// publishes its list; the widget snapshot joins them all.
import { useSyncExternalStore } from "react";

export type NoticeKind = "bills" | "study";
export type DeviceNotice = {
  /** Unique and stable while the notice is valid (changes if the date changes). */
  key: string;
  /** Device-local "YYYY-MM-DD" and "HH:MM". */
  date: string;
  at: string;
  title: string;
  body: string;
  /** Screen the tap opens: "finance" or "source/<id>" (widgetDestination). */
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

/** This account's notices that the preferences let through. */
export function noticesFor(all: typeof lists, account: string, allow: Record<NoticeKind, boolean>): DeviceNotice[] {
  return (Object.keys(all) as NoticeKind[])
    .filter((kind) => allow[kind] && all[kind]?.account === account)
    .flatMap((kind) => all[kind]!.notices);
}
