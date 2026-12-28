import "./DoneItem.css";
// src/components/DoneItem.tsx: one crossable row (.eut-item pattern). It does NOT keep its own "done": it receives
// the state as a prop (derived from the server keys) and delegates the toggle (CONTRACTS §1). Visual: circular
// check in the source/category color; crossed out via the data-done attribute (DoneItem.css). Accessible: hidden
// native checkbox (focus/keyboard) + drawn visual.

interface DoneItemProps {
  title: string; // user data: rendered verbatim, never via t() (CONTRACTS §8)
  done: boolean;
  onToggle: () => void;
  color?: string; // source/category color (--cat-color); default = text color
}

export function DoneItem({ title, done, onToggle, color }: DoneItemProps) {
  return (
    <label className="eut-source-item eut-item" data-done={done ? "1" : "0"}>
      <input type="checkbox" className="eut-check-input" checked={done} onChange={onToggle} />
      <span className="eut-check" aria-hidden="true" style={color ? { color } : undefined}>
        <span className="eut-mark">✓</span>
      </span>
      <span className="eut-label">{title}</span>
    </label>
  );
}
