// Mobile navigation: five destinations with icon and name (2026-11 redesign; before it was just the icon, and
// newcomers did not know what each one opened). Progress is in the bar because that is where the streak leads;
// Notebook, Areas, Search and Settings are in the top row (TopNav).
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { CalendarNavIcon, ProgressNavIcon, RhythmNavIcon, TasksNavIcon, TodayNavIcon } from "./NavIcons";
import { useRhythmNavActive } from "./useRhythmNavActive";
import "./nav.css";

/** Fields that open the on-screen keyboard. */
const TYPING =
  'input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="submit"], [type="color"], [type="file"]), textarea, [contenteditable="true"]';
/** How long the bar waits before returning after the field loses focus. */
const RETURN_DELAY_MS = 350;

/**
 * Is the person typing? Goes back to false only a little after focus leaves: tapping "Create" removes focus from
 * the field before the click, and a bar that reappeared immediately ended up under the finger and received the
 * click instead of the button.
 */
function useTyping(): boolean {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    let timer: number | undefined;
    const editing = () => document.activeElement instanceof Element && document.activeElement.matches(TYPING);
    const onIn = () => {
      window.clearTimeout(timer);
      if (editing()) setTyping(true);
    };
    const onOut = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setTyping(editing()), RETURN_DELAY_MS);
    };
    document.addEventListener("focusin", onIn);
    document.addEventListener("focusout", onOut);
    onIn();
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("focusin", onIn);
      document.removeEventListener("focusout", onOut);
    };
  }, []);
  return typing;
}

export function BottomNav() {
  const { t } = useTranslation();
  const rhythmActive = useRhythmNavActive();
  const typing = useTyping();
  return (
    <nav className="eut-bottomnav" data-typing={typing ? "1" : undefined}>
      <Link to="/" className="eut-tab" activeOptions={{ exact: true }} activeProps={{ className: "active" }}>
        <TodayNavIcon size={22} />
        <span className="eut-tab-label">{t("nav.today")}</span>
      </Link>
      <Link
        to="/rhythm"
        className={`eut-tab${rhythmActive ? " active" : ""}`}
        aria-current={rhythmActive ? "page" : undefined}
      >
        <RhythmNavIcon size={22} />
        <span className="eut-tab-label">{t("nav.rhythmShort")}</span>
      </Link>
      <Link to="/tasks" className="eut-tab" activeProps={{ className: "active" }}>
        <TasksNavIcon size={22} />
        <span className="eut-tab-label">{t("nav.tasks")}</span>
      </Link>
      <Link to="/calendar" className="eut-tab" activeProps={{ className: "active" }}>
        <CalendarNavIcon size={22} />
        <span className="eut-tab-label">{t("nav.calendar")}</span>
      </Link>
      <Link to="/statistics" className="eut-tab" activeProps={{ className: "active" }}>
        <ProgressNavIcon size={22} />
        <span className="eut-tab-label">{t("progress.title")}</span>
      </Link>
    </nav>
  );
}
