const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
export const isMac = /Mac|iPhone|iPad/.test(ua);
export const isWindows = /Windows/.test(ua);
export const isLinux = /Linux/.test(ua) && !/Android/.test(ua);
