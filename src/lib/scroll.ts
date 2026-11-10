// Scrolls only `container` so that `el` is visible. Element.scrollIntoView also
// scrolls every ancestor, including overflow-hidden ones like the app root,
// which pushed the whole window (and the terminals) out of view.
export function keepVisible(container: HTMLElement | null, el: Element | null | undefined) {
  if (!container || !el) return;
  const c = container.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  // Rects are in screen px, scrollTop in the container's px (the UI scale zooms panels).
  const scale = container.clientHeight ? c.height / container.offsetHeight || 1 : 1;
  if (r.top < c.top) container.scrollTop -= (c.top - r.top) / scale;
  else if (r.bottom > c.bottom) container.scrollTop += (r.bottom - c.bottom) / scale;
}
