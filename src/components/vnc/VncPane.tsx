// A VNC pane: the remote desktop canvas with a small toolbar and connection states.
import {
  Clipboard,
  Eye,
  EyeOff,
  Keyboard,
  KeyRound,
  LoaderCircle,
  Maximize,
  MonitorX,
  RefreshCw,
  RotateCw,
  Scaling,
  ShieldAlert,
} from "lucide-react";
import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from "react";

import { useT } from "@/i18n";
import { vncViews, type VncView } from "@/lib/vnc";
import { useSettings } from "@/stores/settings";
import { useTabs } from "@/stores/tabs";

export function VncPane({ paneId, tabId }: { paneId: string; tabId: string }) {
  const view = vncViews.get(paneId);
  const host = useRef<HTMLDivElement>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const active = useTabs((s) => s.tabs.find((t) => t.id === tabId)?.activePane === paneId);

  useLayoutEffect(() => {
    if (!view || !host.current) return;
    host.current.appendChild(view.canvas);
    const unsub = view.subscribe(redraw);
    return () => {
      unsub();
    };
  }, [view]);

  useLayoutEffect(() => {
    if (active && view?.connected) view.focus();
  }, [active, view, view?.state]);

  if (!view) return null;
  const fit = view.scale === "fit";
  return (
    <div
      className="group relative h-full w-full bg-black"
      onMouseDown={() => useTabs.getState().focusPane(paneId)}
    >
      <div
        ref={host}
        className={`vnc-host h-full w-full ${fit ? "vnc-fit" : "vnc-real overflow-auto"} ${view.viewOnly ? "vnc-view-only" : ""}`}
      />
      {view.connected && <Toolbar view={view} />}
      {view.connected && !view.encrypted && <Unencrypted />}
      {view.state.kind !== "connected" && <Status view={view} />}
    </div>
  );
}

function Toolbar({ view }: { view: VncView }) {
  const t = useT();
  const linux = useSettings((s) => s.platform?.os === "linux");
  const grab = useSettings((s) => s.config.vnc.grabKeyboard);
  return (
    <div className="absolute top-2 right-3 z-10 flex items-center rounded-md border border-line bg-surface/90 p-0.5 opacity-0 shadow-lg backdrop-blur transition group-hover:opacity-100">
      <Btn
        title={t(view.scale === "fit" ? "vnc.realSize" : "vnc.fit")}
        onClick={() => view.setScale(view.scale === "fit" ? "real" : "fit")}
      >
        {view.scale === "fit" ? <Maximize size={14} /> : <Scaling size={14} />}
      </Btn>
      <Btn
        title={t(view.viewOnly ? "vnc.control" : "vnc.viewOnly")}
        onClick={() => view.setViewOnly(!view.viewOnly)}
        on={view.viewOnly}
      >
        {view.viewOnly ? <EyeOff size={14} /> : <Eye size={14} />}
      </Btn>
      {linux && !view.viewOnly && (
        <Btn
          title={t(grab ? "vnc.grabOn" : "vnc.grabOff")}
          onClick={() => useSettings.getState().set("vnc.grabKeyboard", !grab)}
          on={grab}
        >
          <Keyboard size={14} />
        </Btn>
      )}
      <Btn title={t("vnc.sendClipboard")} onClick={() => void view.sendClipboard()}>
        <Clipboard size={14} />
      </Btn>
      <Btn title="Ctrl+Alt+Del" onClick={() => view.sendCtrlAltDel()}>
        <span className="px-0.5 text-[10px] font-semibold">CAD</span>
      </Btn>
      <Btn title={t("vnc.refresh")} onClick={() => view.refresh()}>
        <RefreshCw size={14} />
      </Btn>
    </div>
  );
}

/** Direct VNC is sent in the clear: say so while it is on screen. */
function Unencrypted() {
  const t = useT();
  return (
    <div
      className="absolute top-2 left-3 z-10 flex items-center gap-1 rounded-md bg-warn/20 px-1.5 py-0.5 text-[10.5px] font-medium text-warn shadow"
      title={t("vnc.unencryptedHint")}
    >
      <ShieldAlert size={12} />
      {t("vnc.unencrypted")}
    </div>
  );
}

function Btn({
  title,
  onClick,
  on,
  children,
}: {
  title: string;
  onClick: () => void;
  on?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      title={title}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={onClick}
      className={`rounded p-1.5 transition ${on ? "bg-accent/25 text-accent" : "text-muted hover:bg-surface-2 hover:text-fg"}`}
    >
      {children}
    </button>
  );
}

function Status({ view }: { view: VncView }) {
  const t = useT();
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const savedHost = view.opts.target.type === "host";
  const input = useRef<HTMLInputElement>(null);
  const s = view.state;
  useEffect(() => input.current?.focus(), [s.kind]);
  return (
    <div className="absolute inset-0 flex items-center justify-center bg-bg/85">
      <div className="w-[min(360px,90%)] dialog-card bg-surface p-5 text-center">
        <div className="mb-2 text-sm font-semibold text-fg">{view.opts.label}</div>
        {s.kind === "connecting" && (
          <div className="flex items-center justify-center gap-2 text-xs text-muted">
            <LoaderCircle size={14} className="animate-spin" />
            {s.retry ? t("vnc.restoring", { n: s.retry }) : t("vnc.connecting")}
          </div>
        )}
        {s.kind === "connecting" && s.retry && (
          <button
            onClick={() => view.stopRetrying()}
            className="mt-3 rounded-lg px-3 py-1.5 text-xs text-muted hover:bg-surface-2 hover:text-fg"
          >
            {t("common.cancel")}
          </button>
        )}
        {s.kind === "password" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void view.connect(password, savedHost && remember);
              setPassword("");
            }}
          >
            <div className="mb-2 flex items-center justify-center gap-1.5 text-xs text-muted">
              <KeyRound size={13} />
              {t(s.wrong ? "vnc.wrongPassword" : "vnc.passwordNeeded")}
            </div>
            <input
              ref={input}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-fg outline-none transition focus:border-accent focus:ring-3 focus:ring-accent/20"
            />
            {savedHost && (
              <label className="mt-2 flex items-center justify-center gap-1.5 text-[11px] text-muted">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                />
                {t("vnc.remember")}
              </label>
            )}
            <button
              type="submit"
              className="mt-3 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-bg hover:opacity-90"
            >
              {t("common.connect")}
            </button>
          </form>
        )}
        {s.kind === "closed" && (
          <>
            <div className="mb-3 flex items-center justify-center gap-1.5 text-xs text-muted">
              <MonitorX size={14} />
              {s.reason ?? t("vnc.closed")}
            </div>
            <button
              onClick={() => void view.connect()}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-bg hover:opacity-90"
            >
              <RotateCw size={13} />
              {t("vnc.reconnect")}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
