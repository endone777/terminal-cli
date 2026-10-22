import { useEffect, useRef, useState } from "react";

import { useT } from "@/i18n";

/**
 * In focus mode a bar (title or status) is hidden and slides in when the
 * pointer touches its screen edge.
 */
export function EdgeReveal({
  edge,
  children,
}: {
  edge: "top" | "bottom";
  children: React.ReactNode;
}) {
  const [shown, setShown] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const show = () => {
    clearTimeout(timer.current);
    setShown(true);
  };
  const hide = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setShown(false), 350);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  const top = edge === "top";
  return (
    <>
      <div
        className={`fixed inset-x-0 z-30 h-1.5 ${top ? "top-0" : "bottom-0"}`}
        onMouseEnter={show}
      />
      <div
        onMouseEnter={show}
        onMouseLeave={hide}
        className={`fixed inset-x-0 z-30 shadow-2xl transition-transform duration-200 ease-out ${top ? "top-0" : "bottom-0"}`}
        style={{ transform: shown ? "none" : `translateY(${top ? "-100%" : "100%"})` }}
      >
        {children}
      </div>
    </>
  );
}

/** Short hint shown when entering focus mode. */
export function FocusHint() {
  const t = useT();
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const id = setTimeout(() => setVisible(false), 2200);
    return () => clearTimeout(id);
  }, []);
  return (
    <div
      className={`pointer-events-none fixed top-4 left-1/2 z-40 -translate-x-1/2 rounded-full border border-line bg-surface/95 px-4 py-1.5 text-xs text-fg shadow-xl backdrop-blur transition-opacity duration-500 ${visible ? "opacity-100" : "opacity-0"}`}
    >
      {t("focus.hint")}
    </div>
  );
}
