import { useEffect, useState } from "react";
import { accountDateEntry, accountUses24Hour, type TemporalPreferences } from "@/lib/temporal";
import { useAccountTemporal } from "@/lib/useTemporal";

function isoToDisplay(iso: string, order: "DMY" | "MDY"): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return "";
  return order === "MDY" ? `${match[2]}/${match[3]}/${match[1]}` : `${match[3]}/${match[2]}/${match[1]}`;
}

function displayToIso(text: string, order: "DMY" | "MDY"): string | null {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
  if (!match) return null;
  const first = Number(match[1]);
  const second = Number(match[2]);
  const year = Number(match[3]);
  const day = order === "MDY" ? second : first;
  const month = order === "MDY" ? first : second;
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1) return null;
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

type DateProps = {
  value: string;
  onChange: (iso: string) => void;
  className?: string;
  disabled?: boolean;
  id?: string;
  required?: boolean;
  min?: string;
  preferences?: TemporalPreferences;
  ariaLabel?: string;
};

/** Account date. In Brazil the field is dd/mm/yyyy, even when the browser is in another language. */
export function LocalDateInput({
  value,
  onChange,
  className,
  disabled,
  id,
  required,
  min,
  preferences,
  ariaLabel,
}: DateProps) {
  const account = useAccountTemporal();
  const prefs = preferences ?? account;
  const entry = accountDateEntry(prefs);
  const [text, setText] = useState(() => (entry === "native" ? value : isoToDisplay(value, entry)));
  useEffect(() => {
    if (entry !== "native") setText(isoToDisplay(value, entry));
  }, [value, entry]);
  if (entry === "native") {
    return (
      <input
        type="date"
        id={id}
        className={className}
        value={value}
        min={min}
        required={required}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      id={id}
      className={className}
      placeholder={entry === "MDY" ? "mm/dd/yyyy" : "dd/mm/aaaa"}
      aria-label={ariaLabel ?? (entry === "MDY" ? "mm/dd/yyyy" : "dd/mm/aaaa")}
      value={text}
      required={required}
      disabled={disabled}
      onChange={(e) => {
        const next = e.target.value;
        setText(next);
        const iso = displayToIso(next, entry);
        if (iso !== null && (!min || !iso || iso >= min)) onChange(iso);
      }}
    />
  );
}

type TimeProps = {
  value: string;
  onChange: (value: string) => void;
  className?: string;
  disabled?: boolean;
};

/** Account time. In Brazil the field is 24h, without the browser's AM/PM selector. */
export function LocalTimeInput({ value, onChange, className, disabled }: TimeProps) {
  const prefs = useAccountTemporal();
  const [text, setText] = useState(value);
  useEffect(() => {
    setText(value);
  }, [value]);
  if (!accountUses24Hour(prefs)) {
    return (
      <input
        type="time"
        className={className}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  const commit = (raw: string) => {
    if (!raw) {
      onChange("");
      return;
    }
    const match = /^(\d{1,2}):(\d{2})$/.exec(raw);
    if (!match) return;
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour > 23 || minute > 59) return;
    const next = `${String(hour).padStart(2, "0")}:${match[2]}`;
    setText(next);
    onChange(next);
  };
  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      className={className}
      placeholder="hh:mm"
      aria-label="hh:mm"
      value={text}
      disabled={disabled}
      onChange={(e) => {
        const next = e.target.value;
        if (next !== "" && !/^\d{0,2}:?\d{0,2}$/.test(next)) return;
        const withColon = next.length === 2 && !next.includes(":") ? `${next}:` : next;
        setText(withColon);
        commit(withColon);
      }}
      onBlur={() => commit(text)}
    />
  );
}
