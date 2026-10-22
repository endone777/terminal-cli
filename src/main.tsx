// Must stay first: fixes navigator.language before other modules read it.
import "./lib/locale-fix";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import "./styles.css";
import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "./lib/ipc";

if (inTauri && import.meta.env.DEV) {
  const send = (level: string, message: string) =>
    void invoke("frontend_log", { level, message }).catch(() => {});
  window.addEventListener("error", (e) =>
    send("error", `${e.message} @ ${e.filename}:${e.lineno}`),
  );
  window.addEventListener("unhandledrejection", (e) => send("rejection", String(e.reason)));
  for (const level of ["error", "warn", "log"] as const) {
    const orig = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      orig(...args);
      send(
        level,
        args.map((a) => (a instanceof Error ? (a.stack ?? a.message) : String(a))).join(" "),
      );
    };
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
