import { currentLocale } from "@/i18n";

const UNITS = {
  en: ["B", "KB", "MB", "GB", "TB"],
  ru: ["Б", "КБ", "МБ", "ГБ", "ТБ"],
};

/** Binary sizes with locale-appropriate unit names: 1.5 GB / 1,5 ГБ. */
export function formatBytes(n: number, digits = 1): string {
  const units = UNITS[currentLocale()];
  let i = 0;
  let v = Math.max(0, n);
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const d = i === 0 || v >= 100 ? 0 : digits;
  return `${v.toLocaleString(currentLocale(), { maximumFractionDigits: d, minimumFractionDigits: d })} ${units[i]}`;
}

export function formatRate(bytesPerSec: number): string {
  return `${formatBytes(bytesPerSec)}/${currentLocale() === "ru" ? "с" : "s"}`;
}

export function formatPercent(p: number): string {
  return `${Math.round(p)}%`;
}

export function formatUptime(secs: number): string {
  const ru = currentLocale() === "ru";
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const [dl, hl, ml] = ru ? ["д", "ч", "м"] : ["d", "h", "m"];
  if (d > 0) return `${d}${dl} ${h}${hl}`;
  if (h > 0) return `${h}${hl} ${m}${ml}`;
  return `${m}${ml}`;
}

let warnAt = 60;
let critAt = 85;

/** Thresholds from the settings (monitor.warnAt / critAt). */
export function setLevels(warn: number, crit: number) {
  warnAt = warn;
  critAt = Math.max(crit, warn);
}

/** Threshold class for utilization: calm below warnAt, warning to critAt, critical above. */
export function levelClass(p: number): "text-ok" | "text-warn" | "text-bad" {
  return p < warnAt ? "text-ok" : p < critAt ? "text-warn" : "text-bad";
}

export const pct = (used: number, total: number) => (total > 0 ? (used / total) * 100 : 0);
