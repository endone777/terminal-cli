// A sudo password prompt in an SSH tab whose host has a saved password: Orbit
// offers to type it (Tab or a click). The password goes from the vault to the
// server in the backend and never reaches the page.
import { create } from "zustand";

import { formatError } from "@/i18n";
import { ipc } from "@/lib/ipc";
import { useVault } from "@/stores/vault";

export interface PasswordOffer {
  hostId: string;
  sessionId: string;
  /** Cursor cell in the viewport, to place the hint. */
  row: number;
  col: number;
  error?: string;
}

export const usePasswordOffers = create<{ offers: Record<string, PasswordOffer> }>(() => ({
  offers: {},
}));

export function setOffer(paneId: string, offer: PasswordOffer | null) {
  const cur = usePasswordOffers.getState().offers[paneId];
  if (!offer && !cur) return;
  if (offer && cur && cur.row === offer.row && cur.col === offer.col && !cur.error) return;
  usePasswordOffers.setState((s) => {
    const offers = { ...s.offers };
    if (offer) offers[paneId] = offer;
    else delete offers[paneId];
    return { offers };
  });
}

/**
 * The user a password prompt asks for ("" when it does not say), or null when
 * the line is no sudo / doas password prompt.
 */
export function promptUser(line: string): string | null {
  const s = line.trimEnd();
  const m =
    /\[sudo\] (?:password for|пароль для) ([^\s:]+):$/i.exec(s) ??
    /^doas \(([^@\s)]+)@[^)]*\) password:$/i.exec(s) ??
    /^(?:sudo: )?(?:password|пароль)(?: for ([^\s:]+))?:$/i.exec(s);
  return m ? (m[1] ?? "") : null;
}

export async function typeSavedPassword(paneId: string) {
  const offer = usePasswordOffers.getState().offers[paneId];
  if (!offer) return;
  if (!(await useVault.getState().ensureUnlocked())) return;
  try {
    await ipc.sessionTypePassword(offer.sessionId, offer.hostId);
    setOffer(paneId, null);
  } catch (e) {
    usePasswordOffers.setState((s) => ({
      offers: { ...s.offers, [paneId]: { ...offer, error: formatError(e) } },
    }));
  }
}
