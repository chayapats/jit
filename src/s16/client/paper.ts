/** Shared presentation values for the installed shell, entry pages and native client. */
export const paper = {
  light: {
    bg: "#fcfbf8", s1: "#ffffff", s2: "#f2efe9", s3: "#ece8e1", fg: "#282420", fg2: "#57514c", fg3: "#736b64",
    rail: "#f6f4ef", line: "#e5e0d8", "line-strong": "#d6cfc6", hover: "#ede9e2",
    bloom: "#ff8653", ember: "#a93b17", tint: "#ffeadb", brand: "#5945dc", "brand-deep": "#4330b9",
    "on-fg": "#ffffff", ok: "#137550", warn: "#8a5008", danger: "#b91c38",
  },
  dark: {
    bg: "#191816", s1: "#23221f", s2: "#2c2a27", s3: "#393530", fg: "#f7f4ef", fg2: "#ccc5bd", fg3: "#aba39b",
    rail: "#141311", line: "#373430", "line-strong": "#49443f", hover: "#312e29",
    bloom: "#ff9669", ember: "#ffab84", tint: "#492e23", brand: "#6956ea", "brand-deep": "#4832bd",
    "on-fg": "#15141e", ok: "#86efac", warn: "#fde047", danger: "#fca5a5",
  },
} as const;

/** Serialize only authored colors into the immutable same-origin stylesheet. */
export function paperStyles(selector = ":root") {
  const variables = (mode: keyof typeof paper) =>
    Object.entries(paper[mode]).map(([key, color]) => `--${key}:${color};`).join("");
  return `${selector}{--bloom-ink:#452315;${variables("light")}}@media(prefers-color-scheme:dark){${selector}{${variables("dark")}}}`;
}
