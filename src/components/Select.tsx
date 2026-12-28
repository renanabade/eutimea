// src/components/Select.tsx: the site's OWN dropdown (replaces the native <select>, which on mobile pulls up the
// iOS/Android wheel/list, outside the house aesthetic). Accessible listbox pattern: button (aria-haspopup) +
// popover (role=listbox) with keyboard (arrows/Enter/Esc/Home/End), managed focus, click outside closes. Only
// tokens from tokens.css. Date/time stay native (decision 2026-07-19c).

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import "./select.css";

export interface SelectOption {
  value: string;
  label: string;
}

export function Select({
  value,
  options,
  onChange,
  ariaLabel,
  className,
  leadingIcon,
  disabled,
  placeholder,
}: {
  value: string;
  options: SelectOption[];
  onChange: (v: string) => void;
  ariaLabel: string;
  className?: string;
  leadingIcon?: ReactNode;
  disabled?: boolean;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [drop, setDrop] = useState<"down" | "up">("down");
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();

  const selectedIdx = options.findIndex((o) => o.value === value);
  const current = selectedIdx >= 0 ? options[selectedIdx] : undefined;

  // click outside closes
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDoc);
    return () => document.removeEventListener("pointerdown", onDoc);
  }, [open]);

  // on open: makes the selected item active, focuses the list, decides whether to open up or down
  useLayoutEffect(() => {
    if (!open) return;
    setActive(selectedIdx >= 0 ? selectedIdx : 0);
    const r = btnRef.current?.getBoundingClientRect();
    if (r) setDrop(window.innerHeight - r.bottom < 260 && r.top > 260 ? "up" : "down");
    requestAnimationFrame(() => listRef.current?.focus());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const choose = (v: string) => {
    onChange(v);
    setOpen(false);
    btnRef.current?.focus();
  };

  const onListKey = (e: React.KeyboardEvent) => {
    switch (e.key) {
      case "Escape":
        e.preventDefault();
        setOpen(false);
        btnRef.current?.focus();
        break;
      case "ArrowDown":
        e.preventDefault();
        setActive((a) => Math.min(options.length - 1, a + 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        setActive((a) => Math.max(0, a - 1));
        break;
      case "Home":
        e.preventDefault();
        setActive(0);
        break;
      case "End":
        e.preventDefault();
        setActive(options.length - 1);
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        if (options[active]) choose(options[active].value);
        break;
      case "Tab":
        setOpen(false);
        break;
    }
  };

  const onBtnKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setOpen(true);
    }
  };

  return (
    <div className={`eut-dropdown${className ? ` ${className}` : ""}`} ref={wrapRef} data-open={open ? "1" : "0"}>
      <button
        ref={btnRef}
        type="button"
        className="eut-dropdown-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={onBtnKey}
      >
        {leadingIcon ? (
          <span className="eut-dropdown-icon" aria-hidden="true">
            {leadingIcon}
          </span>
        ) : null}
        <span className="eut-dropdown-label">{current?.label ?? placeholder ?? ""}</span>
        <span className="eut-dropdown-caret" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </span>
      </button>

      {open ? (
        <ul
          ref={listRef}
          className="eut-dropdown-list"
          data-drop={drop}
          role="listbox"
          tabIndex={-1}
          aria-label={ariaLabel}
          aria-activedescendant={options[active] ? `${listId}-${active}` : undefined}
          onKeyDown={onListKey}
        >
          {options.map((o, i) => (
            <li
              key={o.value}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={o.value === value}
              className={`eut-dropdown-opt${i === active ? " is-active" : ""}${o.value === value ? " is-selected" : ""}`}
              onPointerEnter={() => setActive(i)}
              onClick={() => choose(o.value)}
            >
              <span className="eut-dropdown-check" aria-hidden="true">
                {o.value === value ? "✓" : ""}
              </span>
              <span>{o.label}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
