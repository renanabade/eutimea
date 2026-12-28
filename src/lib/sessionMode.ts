import { useSyncExternalStore } from "react";

const EVENT = "eut:session-mode";
let local = false;
export const isLocalSession = () => local;
export function setLocalSession(value: boolean) {
  if (local === value) return;
  local = value;
  window.dispatchEvent(new Event(EVENT));
}
const subscribe = (listener: () => void) => {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
};
export const useLocalSession = () => useSyncExternalStore(subscribe, isLocalSession, () => false);
