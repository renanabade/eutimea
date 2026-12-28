// src/components/UserAvatar.tsx: the account's circular avatar: predefined icon or the name's initial.
import type { CSSProperties } from "react";
import { getAvatar } from "@shared/avatars";
import styles from "./userAvatar.module.css";

export type AvatarSize = "xs" | "sm" | "md" | "lg";

export function UserAvatar({
  avatar,
  name,
  size = "sm",
  ring = false,
  className,
}: {
  avatar?: string | null;
  name?: string | null;
  size?: AvatarSize;
  ring?: boolean;
  className?: string;
}) {
  const preset = getAvatar(avatar);
  const initial = name?.trim().charAt(0).toLocaleUpperCase() || "·";
  const style = preset
    ? ({
        "--av-bg-light": preset.bgLight,
        "--av-fg-light": preset.fgLight,
        "--av-bg-dark": preset.bgDark,
        "--av-fg-dark": preset.fgDark,
      } as CSSProperties)
    : undefined;

  return (
    <span
      className={`${styles.avatar}${className ? ` ${className}` : ""}`}
      data-size={size}
      data-preset={preset ? "1" : undefined}
      data-ring={ring ? "1" : undefined}
      style={style}
      aria-hidden="true"
    >
      {preset ? (
        <svg viewBox="0 0 24 24" className={styles.icon}>
          {preset.paths.map((d, i) => (
            <path key={i} d={d} />
          ))}
        </svg>
      ) : (
        <span className={styles.initial}>{initial}</span>
      )}
    </span>
  );
}
