// Frames from the VNC backend (see vnc/session.rs `encode_rects`): rectangles
// of RGBA pixels, copies inside the screen, and size changes.

export type VncOp =
  | {
      kind: "pixels";
      x: number;
      y: number;
      w: number;
      h: number;
      rgba: Uint8ClampedArray<ArrayBuffer>;
    }
  | { kind: "copy"; x: number; y: number; w: number; h: number; srcX: number; srcY: number }
  | { kind: "resize"; w: number; h: number };

export function parseFrame(buf: ArrayBuffer): VncOp[] {
  const view = new DataView(buf);
  const ops: VncOp[] = [];
  let at = 0;
  while (at + 9 <= buf.byteLength) {
    const kind = view.getUint8(at);
    const x = view.getUint16(at + 1, true);
    const y = view.getUint16(at + 3, true);
    const w = view.getUint16(at + 5, true);
    const h = view.getUint16(at + 7, true);
    at += 9;
    if (kind === 0) {
      const n = w * h * 4;
      if (at + n > buf.byteLength) break;
      ops.push({ kind: "pixels", x, y, w, h, rgba: new Uint8ClampedArray(buf, at, n) });
      at += n;
    } else if (kind === 1) {
      if (at + 4 > buf.byteLength) break;
      ops.push({
        kind: "copy",
        x,
        y,
        w,
        h,
        srcX: view.getUint16(at, true),
        srcY: view.getUint16(at + 2, true),
      });
      at += 4;
    } else if (kind === 2) {
      ops.push({ kind: "resize", w, h });
    } else {
      break;
    }
  }
  return ops;
}
