// Tiny i18n: typed dictionaries, `{param}` placeholders and plural forms.
import { create } from "zustand";

import { macShortcuts } from "@/lib/keymap";

import en from "./en";
import ru from "./ru";

export type Locale = "en" | "ru";
export type Key = keyof typeof en;
export type Entry = string | Partial<Record<Intl.LDMLPluralRule, string>>;
export type Dict = Record<Key, Entry>;

const dicts: Record<Locale, Dict> = { en, ru };

export const LOCALES: { id: Locale; name: string }[] = [
  { id: "en", name: "English" },
  { id: "ru", name: "Русский" },
];

/** "auto" follows the system language. */
export function resolveLocale(setting: string | undefined): Locale {
  if (setting === "en" || setting === "ru") return setting;
  const sys = typeof navigator !== "undefined" ? navigator.language.toLowerCase() : "en";
  return sys.startsWith("ru") ? "ru" : "en";
}

const useLocaleStore = create<{ locale: Locale }>(() => ({ locale: resolveLocale("auto") }));

export function setLocale(locale: Locale) {
  useLocaleStore.setState({ locale });
  if (typeof document !== "undefined") document.documentElement.lang = locale;
}

export const currentLocale = () => useLocaleStore.getState().locale;

export function t(key: Key, params?: Record<string, string | number>): string {
  const locale = currentLocale();
  let entry: Entry = dicts[locale][key] ?? dicts.en[key] ?? key;
  if (typeof entry !== "string") {
    const rule = new Intl.PluralRules(locale).select(Number(params?.n ?? 0));
    entry = entry[rule] ?? entry.other ?? Object.values(entry)[0] ?? key;
  }
  return macShortcuts(entry).replace(/\{(\w+)\}/g, (m, k: string) =>
    params && k in params ? String(params[k]) : m,
  );
}

export const hasKey = (key: string): key is Key => key in dicts.en;

/** Re-renders the component when the language changes. */
export function useT() {
  useLocaleStore((s) => s.locale);
  return t;
}

export const useLocale = () => useLocaleStore((s) => s.locale);

/** Turns a backend error (`{ code, arg, message }`) or anything else into display text. */
export function formatError(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) {
    const e = err as { code?: string | null; arg?: string | null; message: string };
    const key = `err.${e.code}`;
    if (e.code && hasKey(key)) return t(key, { arg: e.arg ?? "" });
    return e.message;
  }
  return String(err);
}
