/** Point-in-polygon and surveillance density for district outlines. */

export const DENSITY_PER_KM = { baja: 4, media: 12 };

export function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const crosses = (yi > lat) !== (yj > lat);
    if (crosses && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function polygonsOf(geometry) {
  if (!geometry) return [];
  if (geometry.type === "Polygon") return [geometry.coordinates];
  if (geometry.type === "MultiPolygon") return geometry.coordinates;
  return [];
}

export function pointInGeometry(lon, lat, geometry) {
  for (const poly of polygonsOf(geometry)) {
    if (!poly?.length || !pointInRing(lon, lat, poly[0])) continue;
    let hole = false;
    for (let i = 1; i < poly.length; i++) {
      if (pointInRing(lon, lat, poly[i])) {
        hole = true;
        break;
      }
    }
    if (!hole) return true;
  }
  return false;
}

function ringAreaKm2(ring) {
  if (!ring || ring.length < 4) return 0;
  const mid = ring[0][1] * Math.PI / 180;
  const kx = 111.32 * Math.cos(mid);
  const ky = 110.574;
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const x1 = ring[i][0] * kx;
    const y1 = ring[i][1] * ky;
    const x2 = ring[i + 1][0] * kx;
    const y2 = ring[i + 1][1] * ky;
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

export function geometryAreaKm2(geometry) {
  let area = 0;
  for (const poly of polygonsOf(geometry)) {
    if (!poly?.length) continue;
    area += ringAreaKm2(poly[0]);
    for (let i = 1; i < poly.length; i++) area -= ringAreaKm2(poly[i]);
  }
  return Math.max(0, area);
}

export function countPoints(points, geometry, bbox) {
  const [s, w, n, e] = bbox;
  let count = 0;
  for (const point of points) {
    if (point.lat < s || point.lat > n || point.lon < w || point.lon > e) continue;
    if (pointInGeometry(point.lon, point.lat, geometry)) count += 1;
  }
  return count;
}

export function densityBand(count, areaKm2) {
  const per = count / Math.max(areaKm2, 0.2);
  if (per <= DENSITY_PER_KM.baja) return "baja";
  if (per <= DENSITY_PER_KM.media) return "media";
  return "alta";
}
