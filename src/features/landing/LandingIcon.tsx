type IconName = "arrow" | "check" | "close" | "menu" | "sun" | "moon";

export function LandingIcon({ name }: { name: IconName }) {
  return (
    <svg
      className="ld-icon"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {name === "arrow" && <path d="M4 12h15m-6-6 6 6-6 6" />}
      {name === "check" && <path d="m5 12 4 4L19 6" />}
      {name === "close" && <path d="m6 6 12 12M6 18 18 6" />}
      {name === "menu" && <path d="M4 6h16M4 12h16M4 18h16" />}
      {name === "sun" && (
        <>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
        </>
      )}
      {name === "moon" && <path d="M20 14a8 8 0 0 1-10-10 8 8 0 1 0 10 10Z" />}
    </svg>
  );
}
