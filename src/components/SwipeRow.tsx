// src/components/SwipeRow.tsx: touch gestures on a row: swiping right or left fires an action; holding the finger
// opens another (usually edit). Touch only: with mouse and keyboard the row behaves the same, and every action here
// has an equivalent visible button on the screen itself (CONTRIBUTING.md rule: the main action does not depend on a
// hidden gesture).
//
// Vertical scrolling stays native (touch-action: pan-y). The drag only starts when the finger moves more sideways
// than down; any movement cancels the long press.

import { useRef, useState, type ReactNode } from "react";
import "./SwipeRow.css";

export type SwipeAction = { label: string; onTrigger: () => void; tone?: "done" | "later" | "trash" };

const TRIGGER = 80;
const MAX = 120;
const HOLD_MS = 500;

export function SwipeRow({
  right,
  left,
  onLongPress,
  children,
  className,
}: {
  /** swipe right (reveals on the left) */
  right?: SwipeAction;
  /** swipe left (reveals on the right) */
  left?: SwipeAction;
  onLongPress?: () => void;
  children: ReactNode;
  className?: string;
}) {
  const [dx, setDx] = useState(0);
  const [settling, setSettling] = useState(false);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const mode = useRef<"idle" | "swipe" | "scroll">("idle");
  const hold = useRef<number | null>(null);
  const swallowClick = useRef(false);

  const clearHold = () => {
    if (hold.current !== null) {
      window.clearTimeout(hold.current);
      hold.current = null;
    }
  };
  const reset = () => {
    clearHold();
    start.current = null;
    mode.current = "idle";
    setSettling(true);
    setDx(0);
  };

  return (
    <div
      className={`eut-swipe${className ? ` ${className}` : ""}`}
      data-dir={dx > 0 ? "right" : dx < 0 ? "left" : undefined}
      data-armed={Math.abs(dx) >= TRIGGER ? "1" : undefined}
      onPointerDown={(e) => {
        if (e.pointerType !== "touch") return;
        start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
        mode.current = "idle";
        setSettling(false);
        if (onLongPress)
          hold.current = window.setTimeout(() => {
            hold.current = null;
            swallowClick.current = true;
            navigator.vibrate?.(10);
            onLongPress();
            reset();
          }, HOLD_MS);
      }}
      onPointerMove={(e) => {
        const from = start.current;
        if (!from || from.id !== e.pointerId) return;
        const moveX = e.clientX - from.x,
          moveY = e.clientY - from.y;
        if (mode.current === "idle") {
          if (Math.abs(moveX) < 10 && Math.abs(moveY) < 10) return;
          clearHold();
          const sideways = Math.abs(moveX) > Math.abs(moveY) && ((moveX > 0 && right) || (moveX < 0 && left));
          mode.current = sideways ? "swipe" : "scroll";
          if (sideways) (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        }
        if (mode.current === "swipe") {
          const allowed = moveX > 0 ? (right ? moveX : 0) : left ? moveX : 0;
          setDx(Math.max(-MAX, Math.min(MAX, allowed)));
        }
      }}
      onPointerUp={() => {
        if (mode.current === "swipe") {
          swallowClick.current = true;
          if (dx >= TRIGGER) right?.onTrigger();
          else if (dx <= -TRIGGER) left?.onTrigger();
        }
        reset();
      }}
      onPointerCancel={reset}
      // After a drag or a long press, the click the browser still sends does not count.
      onClickCapture={(e) => {
        if (swallowClick.current) {
          swallowClick.current = false;
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onContextMenu={(e) => {
        if (onLongPress && start.current) e.preventDefault();
      }}
    >
      {/* The background covers only the strip exposed by the drag: the row may sit on any surface. */}
      {right && dx > 0 && (
        <span
          className="eut-swipe-reveal eut-swipe-reveal--right"
          data-tone={right.tone ?? "done"}
          style={{ width: dx }}
          aria-hidden="true"
        >
          {right.label}
        </span>
      )}
      {left && dx < 0 && (
        <span
          className="eut-swipe-reveal eut-swipe-reveal--left"
          data-tone={left.tone ?? "later"}
          style={{ width: -dx }}
          aria-hidden="true"
        >
          {left.label}
        </span>
      )}
      <div
        className="eut-swipe-content"
        data-settling={settling ? "1" : undefined}
        style={dx ? { transform: `translateX(${dx}px)` } : undefined}
        onTransitionEnd={() => setSettling(false)}
      >
        {children}
      </div>
    </div>
  );
}
