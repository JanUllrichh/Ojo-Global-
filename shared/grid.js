/** Square bins and surveillance bands. Cell size is in degrees. */

export function cellForZoom(zoom) {
  if (zoom >= 15) return 0.008;
  if (zoom >= 13) return 0.012;
  if (zoom >= 12) return 0.02;
  return 0.035;
}

export function bandLimits(cell) {
  const factor = (cell / 0.01) ** 2;
  const baja = Math.max(2, Math.round(2 * factor));
  const media = Math.max(baja + 1, Math.round(6 * factor));
  return { baja, media };
}

export function bandFor(count, cell) {
  const { baja, media } = bandLimits(cell);
  if (count <= baja) return "baja";
  if (count <= media) return "media";
  return "alta";
}

export function binGrid(points, cell) {
  const bins = new Map();
  for (const point of points) {
    const gx = Math.floor(point.lon / cell);
    const gy = Math.floor(point.lat / cell);
    const key = `${gx}:${gy}`;
    let bin = bins.get(key);
    if (!bin) {
      bin = {
        key,
        s: gy * cell,
        w: gx * cell,
        n: (gy + 1) * cell,
        e: (gx + 1) * cell,
        count: 0,
      };
      bins.set(key, bin);
    }
    bin.count += 1;
  }
  return [...bins.values()];
}
