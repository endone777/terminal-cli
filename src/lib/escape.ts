// Escape closes the topmost dialog only. Each dialog used to listen on the
// window itself, so Escape on a confirmation also closed the settings window
// or the host editor underneath it.
import { useEffect, useRef } from "react";

type Handler = { current: () => void };

const stack: Handler[] = [];

function onKey(e: KeyboardEvent) {
  // Something inside the dialog (an open list, a key recorder) took it first.
  if (e.key !== "Escape" || e.defaultPrevented || !stack.length) return;
  e.preventDefault();
  stack[stack.length - 1].current();
}

/** Calls `onEscape` when Escape is pressed and this is the newest open dialog. */
export function useEscape(onEscape: () => void, active = true) {
  const ref = useRef(onEscape);
  ref.current = onEscape;
  useEffect(() => {
    if (!active) return;
    if (!stack.length) window.addEventListener("keydown", onKey);
    stack.push(ref);
    return () => {
      stack.splice(stack.indexOf(ref), 1);
      if (!stack.length) window.removeEventListener("keydown", onKey);
    };
  }, [active]);
}
