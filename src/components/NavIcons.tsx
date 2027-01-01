import type { SVGProps } from "react";

type NavIconProps = SVGProps<SVGSVGElement> & { size?: number };

function iconProps(size: number, props: NavIconProps): SVGProps<SVGSVGElement> {
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.65,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    ...props,
  };
}

export function TodayNavIcon({ size = 23, ...props }: NavIconProps) {
  return (
    <svg {...iconProps(size, props)}>
      <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" />
      <path d="M3 10a2 2 0 0 1 .71-1.53l7-6a2 2 0 0 1 2.58 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

export function RhythmNavIcon({ size = 23, ...props }: NavIconProps) {
  return (
    <svg {...iconProps(size, props)}>
      <path d="M3 13c1.7 0 1.7-4 3.4-4s1.7 4 3.4 4 1.7-4 3.4-4 1.7 4 3.4 4" />
      <path d="M4 19h16" />
    </svg>
  );
}

export function CalendarNavIcon({ size = 23, ...props }: NavIconProps) {
  return (
    <svg {...iconProps(size, props)}>
      <rect x="3.5" y="5.5" width="17" height="15" rx="2.5" />
      <path d="M7.5 3.5v4M16.5 3.5v4M3.5 10h17" />
    </svg>
  );
}

export function TasksNavIcon({ size = 23, ...props }: NavIconProps) {
  return (
    <svg {...iconProps(size, props)}>
      <path d="m3.5 6.5 1.7 1.7 3-3" />
      <path d="m3.5 12 1.7 1.7 3-3" />
      <path d="m3.5 17.5 1.7 1.7 3-3" />
      <path d="M11 7h9M11 12.5h9M11 18h9" />
    </svg>
  );
}

export function NotebookNavIcon({ size = 23, ...props }: NavIconProps) {
  return (
    <svg {...iconProps(size, props)}>
      <path d="M6.5 3.5h11a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2Z" />
      <path d="M8 3.5v17M2.5 7h4M2.5 12h4M2.5 17h4" />
      <path d="m12 15.5.55-2.6 3.9-3.9a1.35 1.35 0 0 1 1.9 1.9l-3.9 3.9z" />
    </svg>
  );
}

export function ProgressNavIcon({ size = 23, ...props }: NavIconProps) {
  return (
    <svg {...iconProps(size, props)}>
      <path d="M5 19V12M12 19V5M19 19V9" />
    </svg>
  );
}

export function AreasNavIcon({ size = 23, ...props }: NavIconProps) {
  return (
    <svg {...iconProps(size, props)}>
      <path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
    </svg>
  );
}

export function AssistantNavIcon({ size = 22, ...props }: NavIconProps) {
  return (
    <svg {...iconProps(size, props)}>
      <path d="M5 5.5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-4.5 3v-3H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z" />
      <circle cx="8.25" cy="10.25" r=".85" fill="currentColor" stroke="none" />
      <path d="M11.25 10.25h4.5M8.25 14h7.5" />
    </svg>
  );
}

export function SettingsNavIcon({ size = 21, ...props }: NavIconProps) {
  return (
    <svg {...iconProps(size, props)}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.86 2.86-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21H9.5v-.1a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.88.34l-.06.06-2.86-2.86.06-.06A1.7 1.7 0 0 0 4 14.95a1.7 1.7 0 0 0-1.55-1.05H2.4V10h.05A1.7 1.7 0 0 0 4 8.95a1.7 1.7 0 0 0-.34-1.88L3.6 7l2.86-2.86.06.06A1.7 1.7 0 0 0 8.4 4a1.7 1.7 0 0 0 1.1-1.55V2.4h4.1v.05A1.7 1.7 0 0 0 14.65 4a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.86 2.86-.06.06A1.7 1.7 0 0 0 19.05 8.4a1.7 1.7 0 0 0 1.55 1.1h.05v4.1h-.05A1.7 1.7 0 0 0 19.4 15Z" />
    </svg>
  );
}

export function SidebarNavIcon({ size = 20, ...props }: NavIconProps) {
  return (
    <svg {...iconProps(size, props)}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M9.5 4.5v15" />
    </svg>
  );
}

export function FriendsNavIcon({ size = 20, ...props }: NavIconProps) {
  return (
    <svg {...iconProps(size, props)}>
      <path d="M16 19.5v-1.2a3.3 3.3 0 0 0-3.3-3.3H7.3A3.3 3.3 0 0 0 4 18.3v1.2" />
      <circle cx="10" cy="8.5" r="3.2" />
      <path d="M20 19.5v-1.1a3 3 0 0 0-2.2-2.9M15.6 5.5a3.1 3.1 0 0 1 0 6" />
    </svg>
  );
}

export function PremiumNavIcon({ size = 23, ...props }: NavIconProps) {
  return (
    <svg {...iconProps(size, props)}>
      <path d="M6 4h12l3.5 5L12 20.5 2.5 9z" />
      <path d="M2.5 9h19M9 9l3 11.5L15 9l-3-5z" />
    </svg>
  );
}
