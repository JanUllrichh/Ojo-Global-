import { containsPoint, haversineKm, centerOf, totalArea } from "../../shared/bbox.js";
import { createCache, fetchJson, safeLog, singleFlight, UA } from "./util.js";

const ENDPOINTS = [
  "https://overpass.openstreetmap.fr/api/interpreter",
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];

const GATES = {
  surveillance: { minZoom: 11, maxArea: 1.6 },
  alpr: { minZoom: 11, maxArea: 2 },
  speed: { minZoom: 10, maxArea: 4 },
  signals: { minZoom: 15, maxArea: 0.15 },
  stops: { minZoom: 15, maxArea: 0.15 },
  signs: { minZoom: 16, maxArea: 0.05 },
};

const cache = createCache();
const once = singleFlight();

function pointOf(element) {
  if (element.type === "node") return { lat: element.lat, lon: element.lon };
  if (element.center) return { lat: element.center.lat, lon: element.center.lon };
  return null;
}

async function overpass(query) {
  let freshest = null;
  let lastError = null;
  for (const endpoint of ENDPOINTS) {
    try {
      const response = await fetchJson(endpoint, {
        timeout: 22_000,
        method: "POST",
        body: query,
        headers: { "Content-Type": "text/plain", "User-Agent": UA, Accept: "application/json" },
      });
      if (!response.ok || !response.data || !Array.isArray(response.data.elements)) {
        lastError = new Error(`Overpass ${response.status}`);
        continue;
      }
      const stamp = Date.parse(response.data.osm3s?.timestamp_osm_base || "");
      const ageDays = Number.isFinite(stamp) ? (Date.now() - stamp) / 86_400_000 : 0;
      if (ageDays <= 21) return response.data;
      if (!freshest || ageDays < freshest.ageDays) freshest = { data: response.data, ageDays };
    } catch (error) {
      lastError = error;
      safeLog("overpass", error);
    }
  }
  if (freshest) return freshest.data;
  throw lastError || new Error("Overpass no respondió");
}

function elementsToPoints(data, mapFn) {
  const points = [];
  const seen = new Set();
  for (const element of data.elements || []) {
    const pos = pointOf(element);
    if (!pos || !Number.isFinite(pos.lat) || !Number.isFinite(pos.lon)) continue;
    const id = `${element.type}/${element.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const point = mapFn(element, pos, id);
    if (point) points.push(point);
  }
  return points;
}

const QUERIES = {
  surveillance: (bbox) => `[out:json][timeout:25];(node["man_made"="surveillance"](${bbox});way["man_made"="surveillance"](${bbox}););out center tags;`,
  alpr: (bbox) =>
    `[out:json][timeout:25];(node["surveillance:type"~"ALPR|ANPR",i](${bbox});way["surveillance:type"~"ALPR|ANPR",i](${bbox});node["camera:type"~"^ALPR$",i](${bbox}););out center tags;`,
  speed: (bbox) =>
    `[out:json][timeout:25];(node["highway"="speed_camera"](${bbox});node["enforcement"~"maxspeed|traffic_signals|red_?light",i](${bbox}););out center tags;`,
  signals: (bbox) => `[out:json][timeout:20];node["highway"="traffic_signals"](${bbox});out;`,
  stops: (bbox) => `[out:json][timeout:20];node["highway"="stop"](${bbox});out;`,
  signs: (bbox) => `[out:json][timeout:20];node["traffic_sign"](${bbox});out center tags;`,
};

function bboxClause(box) {
  return `${box.s},${box.w},${box.n},${box.e}`;
}

function quantizeBox(box) {
  const step = 0.02;
  const next = {
    s: Math.max(-90, Math.floor(box.s / step) * step),
    w: Math.max(-180, Math.floor(box.w / step) * step),
    n: Math.min(90, Math.ceil(box.n / step) * step),
    e: Math.min(180, Math.ceil(box.e / step) * step),
  };
  if (next.n <= next.s) next.n = Math.min(90, next.s + step);
  if (next.e <= next.w) next.e = Math.min(180, next.w + step);
  return next;
}

function mapSurveillance(element, pos, id) {
  return {
    id,
    lat: pos.lat,
    lon: pos.lon,
    type: element.tags?.["surveillance:type"] || "camera",
  };
}

function mapAlpr(element, pos, id) {
  return {
    id,
    lat: pos.lat,
    lon: pos.lon,
    name: element.tags?.name || "",
    type: element.tags?.["surveillance:type"] || element.tags?.["camera:type"] || "ALPR",
  };
}

function mapSpeed(element, pos, id) {
  const enforcement = String(element.tags?.enforcement || "").toLowerCase();
  const kind = enforcement.includes("traffic") || enforcement.includes("red") ? "red" : "speed";
  return {
    id,
    lat: pos.lat,
    lon: pos.lon,
    kind,
    name: element.tags?.name || "",
  };
}

function mapSign(element, pos, id) {
  return {
    id,
    lat: pos.lat,
    lon: pos.lon,
    sign: element.tags?.traffic_sign || "",
  };
}

function mapPlain(element, pos, id) {
  return { id, lat: pos.lat, lon: pos.lon };
}

const MAPPERS = {
  surveillance: mapSurveillance,
  alpr: mapAlpr,
  speed: mapSpeed,
  signals: mapPlain,
  stops: mapPlain,
  signs: mapSign,
};

async function facePoints() {
  const hit = cache.get("face-global");
  if (hit) return hit;
  return once("face-global", async () => {
    const data = await overpass(`[out:json][timeout:40];(
      node["surveillance:type"="AFR"];
      node["surveillance:facial_recognition"];
    );out center tags;`);
    const points = elementsToPoints(data, (element, pos, id) => ({
      id,
      lat: pos.lat,
      lon: pos.lon,
      name: element.tags?.name || "",
      tag: element.tags?.["surveillance:type"] === "AFR" ? "surveillance:type=AFR" : "surveillance:facial_recognition",
    }));
    cache.set("face-global", points, 6 * 60 * 60 * 1000);
    return points;
  });
}

function gateMessage(kind) {
  const gate = GATES[kind];
  if (!gate) return "Acerca el mapa para cargar esta capa.";
  if (kind === "signals" || kind === "stops" || kind === "signs") {
    return `Acerca el mapa (zoom ${gate.minZoom}+) para no saturar OpenStreetMap.`;
  }
  return `Acerca un poco el mapa para cargar esta capa (zoom ${gate.minZoom}+).`;
}

export async function getOsm(kind, parts, zoom) {
  if (kind === "face") {
    const all = await facePoints();
    const points = all.filter((point) => containsPoint(parts, point.lat, point.lon)).slice(0, 500);
    let nearest = null;
    if (!points.length && all.length) {
      const center = centerOf(parts);
      nearest = all.reduce((best, point) => {
        const km = haversineKm(center.lat, center.lon, point.lat, point.lon);
        if (!best || km < best.km) return { ...point, km: Math.round(km) };
        return best;
      }, null);
    }
    return {
      ok: true,
      kind,
      points,
      nearest,
      message: points.length
        ? "Solo ubicaciones etiquetadas en OSM. No se identifica a ninguna persona."
        : "No hay puntos con surveillance:type=AFR ni surveillance:facial_recognition en esta vista.",
    };
  }

  const gate = GATES[kind];
  if (!gate || !QUERIES[kind]) {
    return { ok: false, message: "Capa OSM desconocida." };
  }
  const area = totalArea(parts);
  if (zoom < gate.minZoom || area > gate.maxArea) {
    return { ok: true, kind, points: [], message: gateMessage(kind) };
  }

  const box = quantizeBox(parts[0]);
  const key = `${kind}:${bboxClause(box)}`;
  let stored = cache.get(key);
  if (!stored) {
    stored = await once(key, async () => {
      try {
        const data = await overpass(QUERIES[kind](bboxClause(box)));
        let points = elementsToPoints(data, MAPPERS[kind]);
        const truncated = points.length > 5000;
        if (truncated) points = points.slice(0, 5000);
        const result = {
          ok: true,
          kind,
          points,
          truncated,
          message: truncated ? "Hay demasiados puntos; se muestran 5000. Acerca el mapa." : "",
        };
        cache.set(key, result, 20 * 60 * 1000);
        return result;
      } catch (error) {
        safeLog("osm", error);
        return {
          ok: true,
          kind,
          points: [],
          message: "OpenStreetMap (Overpass) no respondió o está saturado. Espera un minuto y vuelve a intentarlo.",
        };
      }
    });
  }
  const points = (stored.points || []).filter((point) => containsPoint(parts, point.lat, point.lon));
  return { ...stored, points };
}
