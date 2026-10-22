// Terminal bell: a short flash of the pane and/or a soft beep.
import { terminals } from "@/lib/terminals";

let audio: AudioContext | null = null;
let lastBeep = 0;

function beep() {
  // Programs sometimes ring in bursts; one beep per 150 ms is enough.
  const now = performance.now();
  if (now - lastBeep < 150) return;
  lastBeep = now;
  try {
    audio ??= new AudioContext();
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.06, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.12);
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + 0.13);
  } catch {
    // No audio output available.
  }
}

export function ring(paneId: string, mode: "off" | "visual" | "sound" | "both") {
  if (mode === "off") return;
  if (mode === "sound" || mode === "both") beep();
  if (mode === "visual" || mode === "both") {
    const el = terminals.get(paneId)?.el.parentElement;
    if (!el) return;
    el.classList.remove("bell-flash");
    void el.offsetWidth; // restart the animation
    el.classList.add("bell-flash");
  }
}
