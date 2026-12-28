// src/components/Sheet.tsx: dedicated surface for STRUCTURED creation (one field is written in place; three or more
// get a surface). On touch it comes from the BOTTOM edge (where the thumb is, above the keyboard); on desktop it
// anchors to the right edge as a panel. Light scrim: the reference list stays visible behind.

import { useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useModalA11y } from "@/lib/useModalA11y";
import "./sheet.css";

/**
 * `className` exists for those who scope their styles with CSS Modules: the sheet is tied to a root, and Sheet goes
 * to `document.body`, outside it. Without forwarding the module class here, the sheet content opens unstyled,
 * silently. Optional on purpose: those who do not scope need not know.
 */
export function Sheet({
  label,
  onClose,
  children,
  className,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  const ref = useModalA11y<HTMLDivElement>(onClose);
  // The handle closes: tapping it or pulling it down, as in system sheets.
  const drag = useRef<number | null>(null);
  const move = (dy: number) => {
    if (ref.current) ref.current.style.transform = dy > 0 ? `translateY(${dy}px)` : "";
  };
  // portal: ancestors with transform/animation would create a stacking context and trap the backdrop behind the
  // navigation; in body, z-index actually works
  return createPortal(
    <div className="eut-sheet-backdrop" onClick={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={className ? `${className} eut-sheet` : "eut-sheet"}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="eut-sheet-grip"
          aria-hidden="true"
          onPointerDown={(e) => {
            drag.current = e.clientY;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (drag.current !== null) move(e.clientY - drag.current);
          }}
          onPointerUp={(e) => {
            const dy = drag.current === null ? 0 : e.clientY - drag.current;
            drag.current = null;
            move(0);
            if (dy > 60 || Math.abs(dy) < 8) onClose();
          }}
          onPointerCancel={() => {
            drag.current = null;
            move(0);
          }}
        />
        {children}
      </div>
    </div>,
    document.body,
  );
}
