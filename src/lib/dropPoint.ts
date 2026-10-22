// Where a file dragged in from the system is, in page (CSS) pixels. Tauri
// labels the position physical, but only Windows sends screen pixels; the
// Linux (GTK) and macOS webviews already send page coordinates. Dividing those
// by the scale put the point elsewhere: drops landed on part of a panel only.
export function dropPoint(
  pos: { x: number; y: number },
  windows: boolean,
  /** Screen pixels per page pixel (Windows only). */
  ratio: number,
): { x: number; y: number } {
  if (!windows || !(ratio > 0)) return { x: pos.x, y: pos.y };
  return { x: pos.x / ratio, y: pos.y / ratio };
}
