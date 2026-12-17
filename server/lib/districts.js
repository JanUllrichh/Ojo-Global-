import { readFileSync } from "node:fs";
import { intersects, totalArea } from "../../shared/bbox.js";
import { pointInRing } from "../../shared/geo.js";
import { createCache, fetchJson, safeLog, singleFlight, UA } from "./util.js";

const NYC_FIPS = new Set(["36061", "36005", "36047", "36081", "36085"]);
const NYC_BOX = { s: 40.49, w: -74.26, n: 40.92, e: -73.7 };
const ENDPOINTS = [
  "https://overpass.openstreetmap.fr/api/interpreter",
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];

const cache = createCache(80);
const once = singleFlight();
let nyc;
let counties;

function load(name) {
  const url = new URL(`../../shared/districts/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")).features;
}

function nycFeatures() {
  if (!nyc) nyc = load("nyc");
  return nyc;
}

function countyFeatures() {
  if (!counties) counties = load("counties");
  return counties;
}

function asBox(bbox) {
  return { s: bbox[0], w: bbox[1], n: bbox[2], e: bbox[3] };
}

function hits(feature, parts) {
  const box = asBox(feature.bbox);
  return parts.some((part) => intersects(part, box));
}

function near(a, b) {
  return Math.abs(a[0] - b[0]) < 0.0004 && Math.abs(a[1] - b[1]) < 0.0004;
}

function chain(ways) {
  const pool = ways.filter((way) => way.length >= 2).map((way) => way.slice());
  const rings = [];
  while (pool.length) {
    const ring = pool.pop();
    let progressed = true;
    while (progressed && !near(ring[0], ring[ring.length - 1])) {
      progressed = false;
      const end = ring[ring.length - 1];
      for (let i = 0; i < pool.length; i++) {
        const way = pool[i];
        if (near(way[0], end)) {
          ring.push(...way.slice(1));
          pool.splice(i, 1);
          progressed = true;
          break;
        }
        if (near(way[way.length - 1], end)) {
          ring.push(...way.slice(0, -1).reverse());
          pool.splice(i, 1);
          progressed = true;
          break;
        }
      }
    }
    if (ring.length >= 4) {
      if (!near(ring[0], ring[ring.length - 1])) ring.push(ring[0].slice());
      rings.push(ring);
    }
  }
  return rings;
}

function geometryFromRings(rings) {
  const usable = rings.filter((ring) => ring.length >= 4);
  if (!usable.length) return null;
  const outers = [];
  const ordered = usable.slice().sort((a, b) => ringSpan(b) - ringSpan(a));
  for (const ring of ordered) {
    const probe = ring[Math.floor(ring.length / 3)];
    const parent = outers.find((outer) => pointInRing(probe[0], probe[1], outer[0]));
    if (!parent) outers.push([ring, []]);
    else parent[1].push(ring);
  }
  const polys = outers.map(([outer, holes]) => [outer, ...holes]);
  if (!polys.length) return null;
  if (polys.length === 1) return { type: "Polygon", coordinates: polys[0] };
  return { type: "MultiPolygon", coordinates: polys };
}

function ringSpan(ring) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return (maxX - minX) * (maxY - minY);
}

export function geometryFromMembers(members) {
  const outers = [];
  const inners = [];
  for (const member of members || []) {
    const line = (member.geometry || [])
      .map((point) => [Number(point.lon), Number(point.lat)])
      .filter((point) => Number.isFinite(point[0]) && Number.isFinite(point[1]));
    if (line.length < 2) continue;
    if (member.role === "inner") inners.push(line);
    else outers.push(line);
  }
  const rings = [...chain(outers), ...chain(inners)];
  return geometryFromRings(rings);
}

function featureBBox(geometry) {
  let s = Infinity;
  let w = Infinity;
  let n = -Infinity;
  let e = -Infinity;
  const polys = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  for (const poly of polys) {
    for (const ring of poly) {
      for (const [lon, lat] of ring) {
        if (lat < s) s = lat;
        if (lon < w) w = lon;
        if (lat > n) n = lat;
        if (lon > e) e = lon;
      }
    }
  }
  return [s, w, n, e];
}

async function overpass(query) {
  let lastError = null;
  for (const endpoint of ENDPOINTS) {
    try {
      const response = await fetchJson(endpoint, {
        timeout: 22_000,
        method: "POST",
        body: query,
        headers: { "Content-Type": "text/plain", "User-Agent": UA, Accept: "application/json" },
      });
      if (response.ok && Array.isArray(response.data?.elements)) return response.data.elements;
      lastError = new Error(`Overpass ${response.status}`);
    } catch (error) {
      lastError = error;
      safeLog("districts", error);
    }
  }
  throw lastError || new Error("Overpass no respondió");
}

async function osmDistricts(box, zoom) {
  const level = zoom >= 12 ? "8|9|10" : zoom >= 10 ? "7|8" : "6|7|8";
  const query = `[out:json][timeout:22];rel["boundary"="administrative"]["admin_level"~"^(${level})$"](${box.s},${box.w},${box.n},${box.e});out geom;`;
  const key = `${level}:${box.s.toFixed(2)}:${box.w.toFixed(2)}:${box.n.toFixed(2)}:${box.e.toFixed(2)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const features = await once(key, async () => {
    const elements = await overpass(query);
    const built = [];
    for (const element of elements) {
      if (element.type !== "relation") continue;
      const geometry = geometryFromMembers(element.members);
      if (!geometry) continue;
      const name = element.tags?.name || element.tags?.["name:en"] || "Distrito";
      built.push({
        id: `osm-${element.id}`,
        name,
        kind: "distrito",
        bbox: featureBBox(geometry),
        geometry,
      });
      if (built.length >= 80) break;
    }
    cache.set(key, built, 6 * 60 * 60 * 1000);
    return built;
  });
  return features;
}

export async function getDistricts(parts, zoom) {
  const area = totalArea(parts);
  if (!parts.length || area > 220 || zoom < 5) {
    return { features: [], message: "Acerca el mapa para ver distritos y condados." };
  }
  const showNyc = zoom >= 10 && parts.some((part) => intersects(part, NYC_BOX));
  const features = [];
  if (showNyc) {
    for (const feature of nycFeatures()) {
      if (hits(feature, parts)) features.push(feature);
    }
  }
  if (zoom >= 6) {
    for (const feature of countyFeatures()) {
      if (showNyc && NYC_FIPS.has(feature.id)) continue;
      if (hits(feature, parts)) features.push(feature);
    }
  }
  if (!features.length && zoom >= 8 && area < 18) {
    try {
      const box = parts[0];
      const admin = await osmDistricts(box, zoom);
      for (const feature of admin) {
        if (hits(feature, parts)) features.push(feature);
      }
    } catch (error) {
      safeLog("districts", error);
      return { features: [], message: "No se pudieron cargar los distritos de esta zona." };
    }
  }
  if (features.length > 400) {
    return { features: [], message: "Acerca el mapa para ver distritos y condados." };
  }
  if (!features.length) {
    return { features: [], message: "No hay distritos en esta vista." };
  }
  return { features, message: "" };
}
