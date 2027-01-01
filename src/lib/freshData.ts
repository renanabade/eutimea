// src/lib/freshData.ts: keeps what is on screen equal to what other tabs and devices saved.
//
// Two gaps this closes (QA of 2.1.1):
//  - Between tabs of the same browser, each replica already announces its own items. A source's title, existence and
//    config (a subject in Studies lives in the config), the Areas and the Notebook tree did not travel: the other tab
//    kept the old server answer until a reload.
//  - Between devices, only some replicas pulled when the person came back to the app.

/** What this module needs from a replica runtime; every `features/<tool>/local/runtime.ts` already has this shape. */
export interface FreshReplica {
  snapshot: () => { ready: boolean; pending: number };
  subscribe: (listener: () => void) => () => void;
  synchronize: () => Promise<unknown>;
  /** An open editor still shows the old text: pulling now would let it overwrite the other device without a conflict. */
  editing?: () => boolean;
}

/** Same window as the source list's staleTime: coming back twice in a row does not ask the server twice. */
export const WAKE_COOLDOWN_MS = 10_000;
const ANNOUNCE_DELAY_MS = 150;

let dirtyEditors = 0;
/** A note or Notebook page with typed text. Returns the release, to call when the editor closes. */
export function holdNotePull(): () => void {
  dirtyEditors++;
  let held = true;
  return () => {
    if (held) dirtyEditors--;
    held = false;
  };
}
export const isNotePullHeld = () => dirtyEditors > 0;

export function connectFreshData({
  channelName,
  replicas,
  onConfirmedWrite,
  onOtherTab,
}: {
  channelName: string;
  replicas: FreshReplica[];
  /** Subscribes to writes that the server confirmed without going through a replica. */
  onConfirmedWrite: (announce: () => void) => () => void;
  /** Another tab saved something: reread what does not have a channel of its own. */
  onOtherTab: () => void;
}): () => void {
  const channel = typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel(channelName);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastWake = 0;
  let missed = false;
  const visible = () => document.visibilityState !== "hidden";

  const announce = () => {
    clearTimeout(timer);
    timer = setTimeout(() => channel?.postMessage("saved"), ANNOUNCE_DELAY_MS);
  };
  // A local write is only in the server's answer after its queue drains, so that is the moment to tell the others.
  const stops = replicas.map((replica) => {
    let pending = replica.snapshot().pending;
    return replica.subscribe(() => {
      const next = replica.snapshot().pending;
      if (pending > 0 && next === 0) announce();
      pending = next;
    });
  });
  stops.push(onConfirmedWrite(announce));

  // A tab in the background rereads once, when it is seen again.
  if (channel)
    channel.onmessage = () => {
      if (visible()) onOtherTab();
      else missed = true;
    };
  const wake = () => {
    if (!visible()) return;
    if (missed) {
      missed = false;
      onOtherTab();
    }
    if (!navigator.onLine || Date.now() - lastWake < WAKE_COOLDOWN_MS) return;
    lastWake = Date.now();
    for (const replica of replicas)
      if (replica.snapshot().ready && !replica.editing?.()) void replica.synchronize().catch(() => {});
  };
  window.addEventListener("focus", wake);
  document.addEventListener("visibilitychange", wake);
  return () => {
    clearTimeout(timer);
    for (const stop of stops) stop();
    channel?.close();
    window.removeEventListener("focus", wake);
    document.removeEventListener("visibilitychange", wake);
  };
}
