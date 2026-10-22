import { create } from "zustand";

import { inTauri, ipc, type MetricsSource, type Snapshot } from "@/lib/ipc";
import { useSettings } from "@/stores/settings";

/** ~7.5 minutes at the default 1.5 s interval. */
const HISTORY = 300;
export const INTERVAL_MS = 1500;

export interface History {
  t: number[];
  cpu: number[];
  mem: number[];
  rx: number[];
  tx: number[];
}

const emptyHistory = (): History => ({ t: [], cpu: [], mem: [], rx: [], tx: [] });

interface MetricsState {
  /** Key of the source being watched: "local" or "ssh:<sessionId>". */
  key: string | null;
  snapshot: Snapshot | null;
  history: History;
  unsupported: string | null;
  panelOpen: boolean;
  togglePanel: (open?: boolean) => void;
}

export const useMetrics = create<MetricsState>((set) => ({
  key: null,
  snapshot: null,
  history: emptyHistory(),
  unsupported: null,
  panelOpen: false,
  togglePanel: (open) => set((s) => ({ panelOpen: open ?? !s.panelOpen })),
}));

export const sourceKey = (s: MetricsSource) =>
  s.type === "local" ? "local" : `ssh:${s.sessionId}`;

let subId: string | null = null;
let current = "";
/** Histories survive switching between tabs (a few sources at most). */
const histories = new Map<string, History>();

function push(h: History, s: Snapshot): History {
  const next: History = {
    t: [...h.t, Date.now() / 1000],
    cpu: [...h.cpu, s.cpu],
    mem: [...h.mem, s.memTotal ? (s.memUsed / s.memTotal) * 100 : 0],
    rx: [...h.rx, s.rxRate],
    tx: [...h.tx, s.txRate],
  };
  if (next.t.length > HISTORY) {
    for (const k of Object.keys(next) as (keyof History)[]) next[k] = next[k].slice(-HISTORY);
  }
  return next;
}

/**
 * Watches one source at a time (the active pane's). Process lists are only
 * collected while the panel is open, since they cost bandwidth on SSH.
 */
export async function watch(source: MetricsSource | null, procs: boolean) {
  const interval = useSettings.getState().config.monitor.intervalMs || INTERVAL_MS;
  const key = source ? `${sourceKey(source)}|${procs}|${interval}` : "";
  if (key === current || !inTauri) return;
  current = key;
  if (subId) {
    const old = subId;
    subId = null;
    void ipc.metricsUnsubscribe(old);
  }
  if (!source) {
    useMetrics.setState({ key: null, snapshot: null, unsupported: null });
    return;
  }
  const sk = sourceKey(source);
  useMetrics.setState({
    key: sk,
    history: histories.get(sk) ?? emptyHistory(),
    unsupported: null,
    snapshot: useMetrics.getState().key === sk ? useMetrics.getState().snapshot : null,
  });
  const id = await ipc
    .metricsSubscribe(source, interval, procs, (e) => {
      if (current !== key) return;
      if (e.type === "unsupported") {
        useMetrics.setState({ unsupported: e.reason, snapshot: null });
        return;
      }
      const h = push(histories.get(sk) ?? emptyHistory(), e.snapshot);
      histories.set(sk, h);
      useMetrics.setState({ snapshot: e.snapshot, history: h });
    })
    .catch(() => null);
  // A newer watch() may have started while this one was subscribing.
  if (current !== key) {
    if (id) void ipc.metricsUnsubscribe(id);
  } else {
    subId = id;
  }
}

/** Drops the history of a closed SSH session. */
export function forgetSource(sessionId: string) {
  histories.delete(`ssh:${sessionId}`);
}
