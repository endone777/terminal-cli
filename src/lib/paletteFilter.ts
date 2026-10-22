import { defaultFilter } from "cmdk";

/**
 * Whole words first: "theme" should find "Change theme…" before items that
 * merely contain t, h, e, m, e somewhere (cmdk's fuzzy score alone does that).
 */
export function paletteFilter(value: string, search: string, keywords?: string[]): number {
  const v = value.toLowerCase();
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  if (words.every((w) => v.includes(w))) {
    const starts = words.filter((w) => new RegExp(`(^|[\\s.(/-])${escapeRe(w)}`).test(v)).length;
    return 0.6 + 0.4 * (starts / words.length);
  }
  return defaultFilter(value, search, keywords) * 0.5;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
