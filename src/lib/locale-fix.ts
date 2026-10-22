// Some environments (e.g. WSL with LANG=C) report navigator.language as "C",
// which Intl rejects; libraries such as uPlot then crash at import time.
// This module must be imported before anything else.
function isValidTag(tag: string | undefined): boolean {
  if (!tag) return false;
  try {
    new Intl.NumberFormat(tag);
    return true;
  } catch {
    return false;
  }
}

if (typeof navigator !== "undefined" && !isValidTag(navigator.language)) {
  const valid = (navigator.languages ?? []).filter(isValidTag);
  const fallback = valid[0] ?? "en-US";
  Object.defineProperty(navigator, "language", { get: () => fallback, configurable: true });
  Object.defineProperty(navigator, "languages", { get: () => [fallback], configurable: true });
}

export {};
