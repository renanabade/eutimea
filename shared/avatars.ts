// shared/avatars.ts — catálogo fechado de avatares predefinidos (sem upload de mídia).
// Ícones limpos de 24x24 com pares de cor minerais/tinta para claro e escuro, alinhados ao Caminho 1.

export const AVATAR_IDS = [
  "sun",
  "leaf",
  "wave",
  "mountain",
  "moon",
  "compass",
  "book",
  "flame",
  "coffee",
  "star",
  "feather",
] as const;

export type AvatarId = (typeof AVATAR_IDS)[number];

export interface AvatarPreset {
  id: AvatarId;
  bgLight: string;
  fgLight: string;
  bgDark: string;
  fgDark: string;
  paths: readonly string[];
}

export const AVATARS: readonly AvatarPreset[] = [
  {
    id: "sun",
    bgLight: "#F5ECD8",
    fgLight: "#8A5410",
    bgDark: "#2E2517",
    fgDark: "#F0B965",
    paths: [
      "M12 8.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6Z",
      "M12 3v2M12 19v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M3 12h2M19 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
    ],
  },
  {
    id: "leaf",
    bgLight: "#E4EFE6",
    fgLight: "#285E3A",
    bgDark: "#1B2A20",
    fgDark: "#7BC594",
    paths: [
      "M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z",
      "M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12",
    ],
  },
  {
    id: "wave",
    bgLight: "#E2ECF2",
    fgLight: "#1F5673",
    bgDark: "#1A2730",
    fgDark: "#76B7DC",
    paths: [
      "M2 7c2 0 2-2 4-2s2 2 4 2 2-2 4-2 2 2 4 2 2-2 4-2",
      "M2 12c2 0 2-2 4-2s2 2 4 2 2-2 4-2 2 2 4 2 2-2 4-2",
      "M2 17c2 0 2-2 4-2s2 2 4 2 2-2 4-2 2 2 4 2 2-2 4-2",
    ],
  },
  {
    id: "mountain",
    bgLight: "#E7EAEF",
    fgLight: "#334155",
    bgDark: "#22272F",
    fgDark: "#A7B6CB",
    paths: ["m3 18 6-10 4 6 3-4 5 8H3Z", "m8.2 12.2 1.8 1.3 2.1-1.3"],
  },
  {
    id: "moon",
    bgLight: "#EAE8F4",
    fgLight: "#43387A",
    bgDark: "#242234",
    fgDark: "#ACA2EB",
    paths: ["M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5Z"],
  },
  {
    id: "compass",
    bgLight: "#E3EFEF",
    fgLight: "#195D5B",
    bgDark: "#1A2B2B",
    fgDark: "#6FC7C3",
    paths: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z", "m15.2 8.8-2.1 5.1-5.1 2.1 2.1-5.1 5.1-2.1Z"],
  },
  {
    id: "book",
    bgLight: "#EFECE6",
    fgLight: "#5B4A36",
    bgDark: "#2B2621",
    fgDark: "#D5BFA6",
    paths: ["M4 19.5v-13A2.5 2.5 0 0 1 6.5 4H19v16H6.5a2.5 2.5 0 0 0-2.5 2.5Z", "M8 8h7M8 12h5"],
  },
  {
    id: "flame",
    bgLight: "#F6E8E2",
    fgLight: "#9F3913",
    bgDark: "#322019",
    fgDark: "#F29463",
    paths: [
      "M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5Z",
    ],
  },
  {
    id: "coffee",
    bgLight: "#F0E9E4",
    fgLight: "#6F3F28",
    bgDark: "#2D231E",
    fgDark: "#DCA388",
    paths: ["M5 9h10v6a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4V9Z", "M15 10h2a2 2 0 0 1 0 4h-2", "M8 4.5v2M12 4.5v2"],
  },
  {
    id: "star",
    bgLight: "#F3EDF2",
    fgLight: "#763B6B",
    bgDark: "#2E212B",
    fgDark: "#DAA0CE",
    paths: ["m12 3.5 2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 15.8l-4.8 2.6.9-5.4-3.9-3.8 5.4-.8L12 3.5Z"],
  },
  {
    id: "feather",
    bgLight: "#E7EDEB",
    fgLight: "#33544B",
    bgDark: "#1E2926",
    fgDark: "#8EC3B5",
    paths: ["M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z", "M16 8 3 21M17.5 15H9"],
  },
];

const BY_ID = new Map<string, AvatarPreset>(AVATARS.map((preset) => [preset.id, preset]));

export function isAvatarId(value: unknown): value is AvatarId {
  return typeof value === "string" && BY_ID.has(value);
}

export function getAvatar(id: string | null | undefined): AvatarPreset | null {
  if (!id) return null;
  return BY_ID.get(id) ?? null;
}
