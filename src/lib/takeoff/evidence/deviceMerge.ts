/**
 * Tile-overlap reconciliation for graphic device observations: a symbol
 * reported twice (seen on two overlapping tiles) with mutually-containing
 * boxes of the same symbol/type/action is one device. Neighbouring real
 * devices (centres not inside each other's box) stay separate. Out-of-page
 * boxes are rejected as invalid evidence.
 */
import type { DeviceObservation } from "../lighting/types";

type Box = { x: number; y: number; w: number; h: number };

const inside = (b: Box, x: number, y: number) =>
  x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;

const onPage = (b: Box) =>
  b.x >= 0 &&
  b.y >= 0 &&
  b.w > 0 &&
  b.h > 0 &&
  b.x + b.w <= 1.0001 &&
  b.y + b.h <= 1.0001;

export function mergeDeviceDuplicates(
  list: DeviceObservation[],
): DeviceObservation[] {
  const out: DeviceObservation[] = [];
  for (const d of list) {
    if (d.box && !onPage(d.box)) {
      out.push({
        ...d,
        box: null,
        qty: null,
        ambiguous: true,
        note: [d.note, "position outside the page — not counted"]
          .filter(Boolean)
          .join(" · "),
      });
      continue;
    }
    if (d.box && d.qty === 1) {
      const b = d.box;
      const dup = out.find(
        (k) =>
          k.box &&
          k.qty === 1 &&
          k.symbol === d.symbol &&
          (k.itemType ?? null) === (d.itemType ?? null) &&
          k.action === d.action &&
          k.viewScope === d.viewScope &&
          inside(k.box, b.x + b.w / 2, b.y + b.h / 2) &&
          inside(b, k.box.x + k.box.w / 2, k.box.y + k.box.h / 2),
      );
      if (dup) continue;
    }
    out.push({ ...d });
  }
  return out;
}
