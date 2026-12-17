/** Geographic helpers shared by the server and the map client. */

export function wrapLon(lon) {
  const x = ((lon + 180) % 360 + 360) % 360 - 180;
  return Object.is(x, -0) ? 0 : x;
}

/**
 * Split a Leaflet view (west may be < -180 and east > 180) into
 * one or more boxes inside [-180, 180].
 * @returns {{s:number,w:number,n:number,e:number}[]}
 */
export function splitBounds(south, west, north, east) {
  if (![south, west, north, east].every(Number.isFinite)) {
    throw new Error("bbox inválido");
  }
  if (south < -90 || north > 90 || south > north) {
    throw new Error("latitud inválida");
  }
  const width = east - west;
  if (width <= 0) throw new Error("bbox vacío");
  if (width >= 359.9) return [{ s: south, w: -180, n: north, e: 180 }];

  const parts = [];
  let cursor = west;
  for (let guard = 0; cursor < east - 1e-8 && guard < 6; guard++) {
    const cursorNorm = wrapLon(cursor);
    let distTo180 = 180 - cursorNorm;
    if (distTo180 <= 1e-8) distTo180 = 360;
    const next = Math.min(east, cursor + distTo180);
    const endIsCut = Math.abs(next - (cursor + distTo180)) < 1e-6;
    const endNorm = endIsCut ? 180 : wrapLon(next);
    const startNorm = Math.abs(cursorNorm - 180) < 1e-8 ? -180 : cursorNorm;
    if (endNorm > startNorm) {
      parts.push({ s: south, w: startNorm, n: north, e: endNorm });
    }
    if (next <= cursor) break;
    cursor = next;
  }
  if (!parts.length) throw new Error("bbox inválido");
  return parts;
}

export function bboxArea(box) {
  return Math.max(0, box.n - box.s) * Math.max(0, box.e - box.w);
}

export function totalArea(parts) {
  return parts.reduce((sum, box) => sum + bboxArea(box), 0);
}

export function centerOf(parts) {
  let s = Infinity;
  let w = Infinity;
  let n = -Infinity;
  let e = -Infinity;
  for (const p of parts) {
    s = Math.min(s, p.s);
    w = Math.min(w, p.w);
    n = Math.max(n, p.n);
    e = Math.max(e, p.e);
  }
  return { lat: (s + n) / 2, lon: (w + e) / 2 };
}

/** Shrink a box around its center until its area is at most maxArea (deg²). */
export function clipArea(box, maxArea) {
  const area = bboxArea(box);
  if (area <= maxArea || area <= 0) return { box, clipped: false };
  const latSpan = box.n - box.s;
  const lonSpan = box.e - box.w;
  const scale = Math.sqrt(maxArea / area);
  const lat = (box.s + box.n) / 2;
  const lon = (box.w + box.e) / 2;
  const halfLat = Math.min(89, (latSpan * scale) / 2);
  const halfLon = (lonSpan * scale) / 2;
  return {
    clipped: true,
    box: {
      s: Math.max(-90, lat - halfLat),
      n: Math.min(90, lat + halfLat),
      w: lon - halfLon,
      e: lon + halfLon,
    },
  };
}

export function intersects(a, b) {
  return a.s <= b.n && a.n >= b.s && a.w <= b.e && a.e >= b.w;
}

export function intersectsAny(parts, box) {
  return parts.some((part) => intersects(part, box));
}

export function containsPoint(parts, lat, lon) {
  return parts.some((p) => lat >= p.s && lat <= p.n && lon >= p.w && lon <= p.e);
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const r = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Nautical-mile radius that covers the box, capped by the caller. */
export function coveringRadiusNm(box) {
  const lat = (box.s + box.n) / 2;
  const lon = (box.w + box.e) / 2;
  const halfLatKm = ((box.n - box.s) / 2) * 110.574;
  const halfLonKm = ((box.e - box.w) / 2) * 111.32 * Math.cos((lat * Math.PI) / 180);
  return { lat, lon, nm: Math.hypot(halfLatKm, halfLonKm) / 1.852 };
}

export function parseBBoxParam(raw) {
  const parts = String(raw ?? "").split(",").map(Number);
  if (parts.length !== 4) throw Object.assign(new Error("El área del mapa no es válida."), { status: 400 });
  try {
    return splitBounds(parts[0], parts[1], parts[2], parts[3]);
  } catch (error) {
    throw Object.assign(new Error(error.message || "El área del mapa no es válida."), { status: 400 });
  }
}
