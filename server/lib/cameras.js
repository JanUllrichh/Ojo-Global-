import { intersectsAny, containsPoint } from "../../shared/bbox.js";
import { createCache, fetchJson, safeLog } from "./util.js";

const cache = createCache();

const NYC = { s: 40.49, w: -74.27, n: 40.92, e: -73.7 };
const TFL = { s: 51.25, w: -0.55, n: 51.72, e: 0.35 };
const CALIFORNIA = { s: 32.4, w: -124.6, n: 42.05, e: -114.0 };

export const CALTRANS_DISTRICTS = [
  { id: "01", bounds: { s: 38.4, w: -124.5, n: 42.05, e: -122.0 } },
  { id: "02", bounds: { s: 39.3, w: -123.2, n: 42.05, e: -119.9 } },
  { id: "03", bounds: { s: 38.0, w: -122.5, n: 40.6, e: -120.0 } },
  { id: "04", bounds: { s: 36.85, w: -123.1, n: 38.85, e: -121.2 } },
  { id: "05", bounds: { s: 34.85, w: -122.2, n: 37.25, e: -119.4 } },
  { id: "06", bounds: { s: 35.0, w: -121.3, n: 37.7, e: -118.0 } },
  { id: "07", bounds: { s: 33.45, w: -119.1, n: 35.0, e: -117.6 } },
  { id: "08", bounds: { s: 33.3, w: -117.7, n: 35.8, e: -114.1 } },
  { id: "09", bounds: { s: 35.7, w: -119.6, n: 38.4, e: -117.2 } },
  { id: "10", bounds: { s: 37.1, w: -121.6, n: 38.7, e: -119.7 } },
  { id: "11", bounds: { s: 32.5, w: -117.7, n: 33.55, e: -115.8 } },
  { id: "12", bounds: { s: 33.4, w: -118.15, n: 33.95, e: -117.4 } },
];

function finite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

async function loadNyc() {
  const hit = cache.get("cams-nyc");
  if (hit) return hit;
  const response = await fetchJson("https://webcams.nyctmc.org/api/cameras", { timeout: 20000 });
  if (!response.ok || !Array.isArray(response.data)) throw new Error(`NYC DOT ${response.status}`);
  const cameras = [];
  for (const cam of response.data) {
    const lat = finite(cam.latitude);
    const lon = finite(cam.longitude);
    if (lat == null || lon == null || !cam.imageUrl) continue;
    cameras.push({
      id: `nyc:${cam.id}`,
      provider: "nyc-dot",
      providerName: "NYC DOT",
      name: cam.name || "Cámara",
      area: cam.area || "Nueva York",
      lat,
      lon,
      imageUrl: cam.imageUrl,
      online: String(cam.isOnline).toLowerCase() === "true",
    });
  }
  cache.set("cams-nyc", cameras, 5 * 60 * 1000);
  return cameras;
}

function tflProp(item, key) {
  const found = (item.additionalProperties || []).find((prop) => prop.key === key);
  return found?.value || "";
}

async function loadTfl() {
  const hit = cache.get("cams-tfl");
  if (hit) return hit;
  const response = await fetchJson("https://api.tfl.gov.uk/Place/Type/JamCam", { timeout: 20000 });
  if (!response.ok || !Array.isArray(response.data)) throw new Error(`TfL ${response.status}`);
  const cameras = [];
  for (const item of response.data) {
    const lat = finite(item.lat);
    const lon = finite(item.lon);
    const imageUrl = tflProp(item, "imageUrl");
    if (lat == null || lon == null || !imageUrl) continue;
    cameras.push({
      id: `tfl:${item.id}`,
      provider: "tfl",
      providerName: "TfL Londres",
      name: item.commonName || "JamCam",
      area: tflProp(item, "view") || "Londres",
      lat,
      lon,
      imageUrl,
      online: tflProp(item, "available") !== "false",
    });
  }
  cache.set("cams-tfl", cameras, 5 * 60 * 1000);
  return cameras;
}

async function loadDistrict(id) {
  const key = `cams-ct-${id}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const url = `https://cwwp2.dot.ca.gov/data/d${Number(id)}/cctv/cctvStatusD${id}.json`;
  const response = await fetchJson(url, { timeout: 25000 });
  if (!response.ok || !response.data) throw new Error(`Caltrans D${id} ${response.status}`);
  const cameras = [];
  for (const item of response.data.data || []) {
    const cam = item.cctv;
    if (!cam?.location) continue;
    const lat = finite(cam.location.latitude);
    const lon = finite(cam.location.longitude);
    const imageUrl = cam.imageData?.static?.currentImageURL || "";
    if (lat == null || lon == null || !imageUrl) continue;
    cameras.push({
      id: `caltrans:${id}:${cam.index || cam.location.locationName}`,
      provider: "caltrans",
      providerName: `Caltrans D${id}`,
      name: cam.location.locationName || "Cámara",
      area: [cam.location.nearbyPlace, cam.location.county].filter(Boolean).join(", "),
      lat,
      lon,
      imageUrl,
      online: String(cam.inService).toLowerCase() !== "false",
    });
  }
  cache.set(key, cameras, 5 * 60 * 1000);
  return cameras;
}

function districtsFor(parts) {
  const centerLat = parts.reduce((sum, box) => sum + (box.s + box.n) / 2, 0) / parts.length;
  const centerLon = parts.reduce((sum, box) => sum + (box.w + box.e) / 2, 0) / parts.length;
  return CALTRANS_DISTRICTS.filter((district) => intersectsAny(parts, district.bounds))
    .map((district) => {
      const lat = (district.bounds.s + district.bounds.n) / 2;
      const lon = (district.bounds.w + district.bounds.e) / 2;
      return { ...district, distance: (lat - centerLat) ** 2 + (lon - centerLon) ** 2 };
    })
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 3);
}

export async function getCameras(parts, zoom) {
  if (zoom < 10) {
    return {
      ok: true,
      cameras: [],
      warnings: [],
      message: "Acerca el mapa (zoom 10+) para ver cámaras de tráfico.",
    };
  }
  const cameras = [];
  const warnings = [];
  const jobs = [];

  if (intersectsAny(parts, NYC)) {
    jobs.push(
      loadNyc().catch((error) => {
        safeLog("cameras-nyc", error);
        warnings.push("NYC DOT no respondió.");
        return [];
      }),
    );
  }
  if (intersectsAny(parts, TFL)) {
    jobs.push(
      loadTfl().catch((error) => {
        safeLog("cameras-tfl", error);
        warnings.push("TfL Londres no respondió.");
        return [];
      }),
    );
  }
  if (intersectsAny(parts, CALIFORNIA)) {
    for (const district of districtsFor(parts)) {
      jobs.push(
        loadDistrict(district.id).catch((error) => {
          safeLog("cameras-caltrans", error);
          warnings.push(`Caltrans distrito ${district.id} no respondió.`);
          return [];
        }),
      );
    }
  }

  if (!jobs.length) {
    return {
      ok: true,
      cameras: [],
      warnings: [],
      message: "No hay un proveedor de cámaras públicas para esta zona. Cubiertos: Nueva York, Londres y California.",
    };
  }

  const lists = await Promise.all(jobs);
  for (const list of lists) {
    for (const camera of list) {
      if (containsPoint(parts, camera.lat, camera.lon)) cameras.push(camera);
    }
  }
  const truncated = cameras.length > 1500;
  return {
    ok: true,
    cameras: truncated ? cameras.slice(0, 1500) : cameras,
    warnings,
    truncated,
    message: truncated ? "Hay más cámaras de las que caben en pantalla. Acerca el mapa." : "",
  };
}
