// Context chips at the right of the prompt line: git branch, Python env,
// Kubernetes context, AWS profile — as the shell hooks report them.
import { Box, Cloud, GitBranch, Ship, type LucideIcon } from "lucide-react";
import { useEffect, useReducer, useRef } from "react";

import { terminals } from "@/lib/terminals";
import { useSettings } from "@/stores/settings";

const CHIPS: { key: string; icon: LucideIcon; title: string }[] = [
  { key: "git", icon: GitBranch, title: "git" },
  { key: "venv", icon: Box, title: "virtualenv" },
  { key: "conda", icon: Box, title: "conda" },
  { key: "kube", icon: Ship, title: "kubectl context" },
  { key: "aws", icon: Cloud, title: "AWS_PROFILE" },
];

export function PromptChips({ paneId }: { paneId: string }) {
  const enabled = useSettings((s) => s.config.terminal.promptChips);
  const pane = terminals.get(paneId);
  const ref = useRef<HTMLDivElement>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (!pane || !enabled) return;
    let frame = 0;
    const tick = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          redraw();
        });
    };
    const subs = [pane.term.onRender(tick), pane.term.onScroll(tick), pane.term.onResize(tick)];
    const off = pane.suggest.tracker.onContext(tick);
    return () => {
      cancelAnimationFrame(frame);
      subs.forEach((d) => d.dispose());
      off();
    };
  }, [pane, enabled]);

  if (!pane || !enabled) return null;
  const { term } = pane;
  const tracker = pane.suggest.tracker;
  const chips = CHIPS.filter((c) => tracker.context[c.key]);
  const buf = term.buffer.active;
  const input = tracker.input();
  // Only on a live prompt that is in view, and not over what is being typed.
  if (!chips.length || !input || buf.viewportY !== buf.baseY) return null;
  const screen = pane.el.querySelector(".xterm-screen")?.getBoundingClientRect();
  const host = ref.current?.parentElement?.getBoundingClientRect();
  const line = buf.getLine(buf.baseY + buf.cursorY)?.translateToString(true) ?? "";
  const width = chips.reduce((n, c) => n + tracker.context[c.key].length + 3, 0);
  const free = term.cols - line.length;
  if (!screen || !host || free < width + 4) return <div ref={ref} className="hidden" />;
  const cell = screen.height / term.rows;

  return (
    <div
      ref={ref}
      className="pointer-events-none absolute z-10 flex items-center gap-1"
      style={{
        top: screen.top - host.top + buf.cursorY * cell,
        right: host.right - screen.right + 4,
        height: cell,
      }}
    >
      {chips.map(({ key, icon: Icon, title }) => (
        <span
          key={key}
          title={title}
          className="flex items-center gap-1 rounded bg-surface-2/80 px-1.5 text-[10.5px] leading-none text-muted"
          style={{ height: Math.max(14, cell - 4) }}
        >
          <Icon size={10} />
          {tracker.context[key]}
        </span>
      ))}
    </div>
  );
}
