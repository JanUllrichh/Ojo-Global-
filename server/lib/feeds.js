import { containsPoint, haversineKm, totalArea } from "../../shared/bbox.js";
import { createCache, fetchJson, fetchPublicJson, safeLog, UA } from "./util.js";

const cache = createCache();
let geoChain = Promise.resolve();

const STATES = [
  [1, "Alabama", 32.78, -86.83],
  [2, "Alaska", 64.2, -152.49],
  [4, "Arizona", 34.27, -111.66],
  [5, "Arkansas", 34.89, -92.44],
  [6, "California", 37.18, -119.47],
  [8, "Colorado", 39.0, -105.55],
  [9, "Connecticut", 41.6, -72.7],
  [10, "Delaware", 38.99, -75.51],
  [11, "Distrito de Columbia", 38.91, -77.01],
  [12, "Florida", 28.63, -82.45],
  [13, "Georgia", 32.64, -83.44],
  [15, "Hawái", 20.29, -156.37],
  [16, "Idaho", 44.35, -114.61],
  [17, "Illinois", 40.04, -89.2],
  [18, "Indiana", 39.89, -86.28],
  [19, "Iowa", 42.07, -93.5],
  [20, "Kansas", 38.49, -98.38],
  [21, "Kentucky", 37.53, -85.3],
  [22, "Luisiana", 31.07, -92.0],
  [23, "Maine", 45.37, -69.24],
  [24, "Maryland", 39.06, -76.8],
  [25, "Massachusetts", 42.26, -71.81],
  [26, "Michigan", 44.35, -85.41],
  [27, "Minnesota", 46.28, -94.31],
  [28, "Misisipi", 32.74, -89.67],
  [29, "Misuri", 38.36, -92.46],
  [30, "Montana", 47.05, -109.63],
  [31, "Nebraska", 41.54, -99.8],
  [32, "Nevada", 39.33, -116.63],
  [33, "Nuevo Hampshire", 43.68, -71.58],
  [34, "Nueva Jersey", 40.19, -74.67],
  [35, "Nuevo México", 34.41, -106.11],
  [36, "Nueva York", 42.95, -75.53],
  [37, "Carolina del Norte", 35.56, -79.39],
  [38, "Dakota del Norte", 47.45, -100.47],
  [39, "Ohio", 40.29, -82.79],
  [40, "Oklahoma", 35.59, -97.49],
  [41, "Oregón", 43.93, -120.56],
  [42, "Pensilvania", 40.88, -77.8],
  [44, "Rhode Island", 41.68, -71.56],
  [45, "Carolina del Sur", 33.92, -80.9],
  [46, "Dakota del Sur", 44.44, -100.23],
  [47, "Tennessee", 35.86, -86.35],
  [48, "Texas", 31.48, -99.33],
  [49, "Utah", 39.32, -111.09],
  [50, "Vermont", 44.07, -72.67],
  [51, "Virginia", 37.52, -78.85],
  [53, "Washington", 47.38, -120.45],
  [54, "Virginia Occidental", 38.64, -80.62],
  [55, "Wisconsin", 44.62, -89.99],
  [56, "Wyoming", 42.99, -107.55],
];

async function tileOk(url) {
  try {
    const response = await fetch(url, { method: "GET", signal: AbortSignal.timeout(8000), headers: { "User-Agent": UA } });
    return response.ok && (response.headers.get("content-type") || "").includes("image");
  } catch {
    return false;
  }
}

async function newestDaily(layer, matrix, ext) {
  const dates = [];
  for (let age = 1; age <= 6; age++) dates.push(new Date(Date.now() - age * 86_400_000).toISOString().slice(0, 10));
  const checks = await Promise.all(
    dates.map(async (date) => ({
      date,
      ok: await tileOk(`https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${layer}/default/${date}/${matrix}/2/1/1.${ext}`),
    })),
  );
  return checks.find((item) => item.ok)?.date || "";
}

async function newestGoes() {
  const now = new Date();
  now.setUTCMinutes(Math.floor(now.getUTCMinutes() / 10) * 10, 0, 0);
  const slots = [];
  for (let i = 0; i < 8; i++) slots.push(new Date(now.getTime() - i * 10 * 60 * 1000).toISOString().replace(".000Z", "Z"));
  const checks = await Promise.all(
    slots.map(async (when) => ({
      when,
      ok: await tileOk(
        `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/GOES-East_ABI_GeoColor/default/${when}/GoogleMapsCompatible_Level7/3/2/2.jpg`,
      ),
    })),
  );
  return checks.find((item) => item.ok)?.when || "";
}

export async function getGibs() {
  const hit = cache.get("gibs");
  if (hit) return hit;
  const daily = [
    ["viirs", "VIIRS color real", "VIIRS_NOAA20_CorrectedReflectance_TrueColor", "GoogleMapsCompatible_Level9", "jpg", 9],
    ["ir", "MODIS infrarrojo (banda 31)", "MODIS_Aqua_Brightness_Temp_Band31_Day", "GoogleMapsCompatible_Level7", "png", 7],
  ];
  const [foundDaily, goesWhen] = await Promise.all([
    Promise.all(daily.map((row) => newestDaily(row[2], row[3], row[4]))),
    newestGoes(),
  ]);
  const layers = [];
  daily.forEach((row, index) => {
    const found = foundDaily[index];
    if (!found) return;
    const [id, title, layer, matrix, ext, maxZoom] = row;
    layers.push({
      id,
      title,
      template: `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${layer}/default/${found}/${matrix}/{z}/{y}/{x}.${ext}`,
      maxZoom,
      when: found,
      attribution: "NASA GIBS",
    });
  });
  if (goesWhen) {
    layers.push({
      id: "goes",
      title: "GOES-East GeoColor",
      template: `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/GOES-East_ABI_GeoColor/default/${goesWhen}/GoogleMapsCompatible_Level7/{z}/{y}/{x}.jpg`,
      maxZoom: 7,
      when: goesWhen,
      attribution: "NASA GIBS / NOAA GOES-East",
    });
  }
  const payload = {
    ok: true,
    layers,
    message: layers.length
      ? "VIIRS y MODIS son compuestos diarios, no una foto en vivo. GOES-East se acerca más al tiempo real en América."
      : "NASA GIBS no tiene una imagen reciente disponible.",
  };
  cache.set("gibs", payload, 10 * 60 * 1000);
  return payload;
}

export async function getRadar() {
  const hit = cache.get("radar");
  if (hit) return hit;
  const response = await fetchJson("https://api.rainviewer.com/public/weather-maps.json", { timeout: 12000 });
  if (!response.ok) throw new Error(`RainViewer ${response.status}`);
  const past = response.data?.radar?.past || [];
  const payload = {
    ok: true,
    host: response.data?.host || "https://tilecache.rainviewer.com",
    frames: past.slice(-8).map((frame) => ({ time: frame.time, path: frame.path })),
  };
  cache.set("radar", payload, 60_000);
  return payload;
}

export async function getQuakes() {
  const hit = cache.get("quakes");
  if (hit) return hit;
  const urls = [
    "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson",
    "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson",
  ];
  const quakes = new Map();
  for (const url of urls) {
    const response = await fetchJson(url, { timeout: 15000 });
    if (!response.ok) continue;
    for (const feature of response.data?.features || []) {
      const [lon, lat, depth] = feature.geometry?.coordinates || [];
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      quakes.set(feature.id, {
        id: feature.id,
        mag: feature.properties?.mag ?? null,
        place: feature.properties?.place || "",
        time: feature.properties?.time || null,
        url: feature.properties?.url || "",
        tsunami: Boolean(feature.properties?.tsunami),
        lat,
        lon,
        depthKm: Number.isFinite(depth) ? depth : null,
      });
    }
  }
  const payload = { ok: true, quakes: [...quakes.values()], updated: Date.now() };
  cache.set("quakes", payload, 60_000);
  return payload;
}

function airSamples(parts) {
  const box = parts[0];
  const area = totalArea(parts);
  const lat = (box.s + box.n) / 2;
  const lon = (box.w + box.e) / 2;
  if (area > 40) return [{ lat, lon }];
  const n = area > 8 ? 2 : 3;
  const points = [];
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      points.push({
        lat: box.s + ((row + 0.5) / n) * (box.n - box.s),
        lon: box.w + ((col + 0.5) / n) * (box.e - box.w),
      });
    }
  }
  return points;
}

async function meteoPoint(lat, lon) {
  const key = `air:${lat.toFixed(1)}:${lon.toFixed(1)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&current=us_aqi,pm2_5,pm10,nitrogen_dioxide,ozone`;
  const response = await fetchJson(url, { timeout: 12000 });
  if (!response.ok) throw new Error(`Open-Meteo ${response.status}`);
  const current = response.data?.current || {};
  const point = {
    id: key,
    lat: response.data?.latitude ?? lat,
    lon: response.data?.longitude ?? lon,
    name: "Open-Meteo",
    aqi: current.us_aqi ?? null,
    pm25: current.pm2_5 ?? null,
    pm10: current.pm10 ?? null,
    no2: current.nitrogen_dioxide ?? null,
    o3: current.ozone ?? null,
    time: current.time || "",
    source: "Open-Meteo",
  };
  cache.set(key, point, 20 * 60 * 1000);
  return point;
}

function openaqPoints(data) {
  const points = [];
  for (const place of data?.results || []) {
    const lat = place.coordinates?.latitude;
    const lon = place.coordinates?.longitude;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    let aqi = null;
    let pm25 = null;
    let time = place.datetimeLast?.utc || "";
    for (const sensor of place.sensors || []) {
      const name = sensor.parameter?.name || sensor.parameter || "";
      const value = sensor.latest?.value;
      if (name === "pm25" && value != null) pm25 = value;
      if (sensor.latest?.datetime?.utc) time = sensor.latest.datetime.utc;
    }
    points.push({
      id: `openaq:${place.id}`,
      lat,
      lon,
      name: place.name || "Estación OpenAQ",
      aqi,
      pm25,
      pm10: null,
      no2: null,
      o3: null,
      time,
      source: "OpenAQ",
    });
  }
  return points;
}

export async function getAir(parts, openaqKey) {
  const warnings = [];
  if (openaqKey) {
    try {
      const box = parts[0];
      const url = `https://api.openaq.org/v3/locations?bbox=${box.w},${box.s},${box.e},${box.n}&limit=80`;
      const response = await fetchJson(url, { timeout: 15000, headers: { "X-API-Key": openaqKey } });
      if (!response.ok) throw new Error(`OpenAQ ${response.status}`);
      const points = openaqPoints(response.data);
      if (points.length) return { ok: true, source: "openaq", points, message: "" };
      warnings.push("OpenAQ no tiene estaciones en esta vista.");
    } catch (error) {
      safeLog("openaq", error);
      warnings.push("OpenAQ no respondió; se usa Open-Meteo.");
    }
  }
  const samples = airSamples(parts);
  const points = [];
  for (const sample of samples) {
    try {
      points.push(await meteoPoint(sample.lat, sample.lon));
    } catch (error) {
      safeLog("air", error);
    }
  }
  return {
    ok: true,
    source: "open-meteo",
    points,
    message: warnings.join(" ") || (openaqKey ? "" : "Lecturas de Open-Meteo en la vista. Con una clave OpenAQ se muestran estaciones."),
  };
}

export function parseFirms(csv) {
  const lines = String(csv || "").trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const header = lines[0].split(",").map((item) => item.trim());
  const at = (name) => header.indexOf(name);
  const points = [];
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const cols = line.split(",");
    const lat = Number(cols[at("latitude")]);
    const lon = Number(cols[at("longitude")]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    points.push({
      lat,
      lon,
      date: cols[at("acq_date")] || "",
      time: cols[at("acq_time")] || "",
      satellite: cols[at("satellite")] || "",
      confidence: cols[at("confidence")] || "",
      frp: cols[at("frp")] || "",
      daynight: cols[at("daynight")] || "",
    });
  }
  return points;
}

export async function getFirms(parts, mapKey) {
  if (!mapKey) {
    return {
      ok: true,
      points: [],
      message: "Falta la MAP_KEY de NASA FIRMS. Pídela gratis en https://firms.modaps.eosdis.nasa.gov/api/area/ y guárdala en Ajustes o en NASA_FIRMS_MAP_KEY.",
    };
  }
  if (totalArea(parts) > 80) {
    return { ok: true, points: [], message: "Acerca el mapa para consultar focos térmicos (el área máxima es amplia, pero no el mundo entero)." };
  }
  const box = parts[0];
  const key = `firms:${box.w.toFixed(1)},${box.s.toFixed(1)},${box.e.toFixed(1)},${box.n.toFixed(1)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const url = `https://firms.modaps.eosdis.nasa.gov/api/area/csv/${encodeURIComponent(mapKey)}/VIIRS_NOAA20_NRT/${box.w.toFixed(3)},${box.s.toFixed(3)},${box.e.toFixed(3)},${box.n.toFixed(3)}/1`;
  const response = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
  const text = await response.text();
  if (!response.ok) {
    return { ok: true, points: [], message: "NASA FIRMS rechazó la consulta. Revisa la MAP_KEY o reduce el área." };
  }
  const points = parseFirms(text).filter((point) => containsPoint(parts, point.lat, point.lon)).slice(0, 2000);
  const payload = { ok: true, points, message: points.length ? "Focos VIIRS NOAA-20 de las últimas 24 h." : "No hay focos térmicos en esta vista." };
  cache.set(key, payload, 10 * 60 * 1000);
  return payload;
}

export function parseWaze(data) {
  const alerts = [];
  const jams = [];
  if (data?.type === "FeatureCollection" && Array.isArray(data.features)) {
    for (const feature of data.features) {
      if (feature.geometry?.type === "Point") {
        const [lon, lat] = feature.geometry.coordinates || [];
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        alerts.push({
          id: String(feature.id || `${lat},${lon}`),
          lat,
          lon,
          type: feature.properties?.type || "AVISO",
          subtype: feature.properties?.subtype || "",
          street: feature.properties?.street || feature.properties?.name || "",
          description: feature.properties?.description || "",
        });
      } else if (feature.geometry?.type === "LineString") {
        const line = (feature.geometry.coordinates || [])
          .map(([lon, lat]) => [lat, lon])
          .filter((pair) => Number.isFinite(pair[0]) && Number.isFinite(pair[1]));
        if (line.length < 2) continue;
        jams.push({
          id: String(feature.id || line[0].join(",")),
          street: feature.properties?.street || "",
          speed: feature.properties?.speedKMH ?? feature.properties?.speed ?? null,
          line,
        });
      }
    }
    return { alerts, jams };
  }
  for (const alert of data?.alerts || []) {
    const lat = Number(alert.location?.y ?? alert.latitude);
    const lon = Number(alert.location?.x ?? alert.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    alerts.push({
      id: String(alert.uuid || alert.id || `${lat},${lon}`),
      lat,
      lon,
      type: alert.type || "AVISO",
      subtype: alert.subtype || "",
      street: alert.street || "",
      description: alert.reportDescription || alert.description || "",
    });
  }
  for (const jam of data?.jams || []) {
    const line = (jam.line || [])
      .map((point) => [Number(point.y ?? point.lat), Number(point.x ?? point.lon)])
      .filter((pair) => Number.isFinite(pair[0]) && Number.isFinite(pair[1]));
    if (line.length < 2) continue;
    jams.push({
      id: String(jam.uuid || jam.id || line[0].join(",")),
      street: jam.street || "",
      speed: jam.speedKMH ?? jam.speed ?? null,
      line,
    });
  }
  return { alerts, jams };
}

export async function getWaze(parts, feedUrl) {
  if (!feedUrl) {
    return {
      ok: true,
      alerts: [],
      jams: [],
      message:
        "No hay un feed configurado. Waze solo se consulta si pegas en Ajustes la URL https de un feed de partner (Waze for Cities). Esta app no usa endpoints privados ni no oficiales.",
    };
  }
  const data = await fetchPublicJson(feedUrl);
  const parsed = parseWaze(data);
  const alerts = parsed.alerts.filter((alert) => containsPoint(parts, alert.lat, alert.lon));
  const jams = parsed.jams.filter((jam) => jam.line.some((point) => containsPoint(parts, point[0], point[1])));
  return { ok: true, alerts: alerts.slice(0, 500), jams: jams.slice(0, 300), message: "" };
}

function scheduleNominatim(fn) {
  const run = geoChain.then(fn, fn);
  geoChain = run.then(
    () => new Promise((resolve) => setTimeout(resolve, 1100)),
    () => new Promise((resolve) => setTimeout(resolve, 1100)),
  );
  return run;
}

export async function geocode(query) {
  const q = String(query || "").trim();
  if (q.length < 2) return { ok: true, results: [] };
  const key = `geo:${q.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const payload = await scheduleNominatim(async () => {
    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&limit=5`;
    const response = await fetchJson(url, {
      timeout: 10000,
      headers: { "Accept-Language": "es", "User-Agent": UA },
    });
    if (!response.ok || !Array.isArray(response.data)) {
      throw Object.assign(new Error("El buscador de lugares no respondió. Espera un segundo e inténtalo otra vez."), { status: 502 });
    }
    return {
      ok: true,
      results: response.data.map((item) => ({
        label: item.display_name,
        lat: Number(item.lat),
        lon: Number(item.lon),
        bbox: Array.isArray(item.boundingbox)
          ? [Number(item.boundingbox[0]), Number(item.boundingbox[2]), Number(item.boundingbox[1]), Number(item.boundingbox[3])]
          : null,
      })),
    };
  });
  cache.set(key, payload, 24 * 60 * 60 * 1000);
  return payload;
}

export async function reverseGeocode(lat, lon) {
  const key = `rev:${lat.toFixed(2)},${lon.toFixed(2)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const payload = await scheduleNominatim(async () => {
    const url = `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=jsonv2&zoom=10`;
    const response = await fetchJson(url, { timeout: 10000, headers: { "Accept-Language": "es", "User-Agent": UA } });
    if (!response.ok) {
      throw Object.assign(new Error("No se pudo identificar ese punto."), { status: 502 });
    }
    return { ok: true, label: response.data?.display_name || "" };
  });
  cache.set(key, payload, 24 * 60 * 60 * 1000);
  return payload;
}

const STATE_BOX = {
  1: [30.2, -88.5, 35.0, -84.9],
  4: [31.3, -114.8, 37.0, -109.0],
  5: [33.0, -94.6, 36.5, -89.6],
  6: [32.5, -124.5, 42.0, -114.1],
  8: [37.0, -109.1, 41.0, -102.0],
  9: [40.95, -73.73, 42.05, -71.78],
  10: [38.45, -75.8, 39.84, -75.05],
  11: [38.79, -77.12, 39.0, -76.91],
  12: [24.5, -87.6, 31.0, -80.0],
  13: [30.4, -85.6, 35.0, -80.8],
  17: [36.97, -91.51, 42.51, -87.02],
  18: [37.77, -88.1, 41.76, -84.78],
  19: [40.37, -96.64, 43.5, -90.14],
  20: [36.99, -102.05, 40.0, -94.59],
  21: [36.5, -89.57, 39.15, -81.96],
  22: [28.93, -94.04, 33.02, -88.82],
  23: [43.06, -71.08, 47.46, -66.95],
  24: [37.91, -79.49, 39.72, -75.05],
  25: [41.24, -73.51, 42.89, -69.93],
  26: [41.7, -90.42, 48.19, -82.41],
  27: [43.5, -97.24, 49.38, -89.49],
  28: [30.17, -91.66, 34.99, -88.1],
  29: [35.99, -95.77, 40.61, -89.1],
  30: [44.36, -116.05, 49.0, -104.04],
  31: [40.0, -104.05, 43.0, -95.31],
  32: [35.0, -120.01, 42.0, -114.04],
  33: [42.7, -72.56, 45.31, -70.7],
  34: [38.93, -75.56, 41.36, -73.89],
  35: [31.33, -109.05, 37.0, -103.0],
  36: [40.49, -79.76, 45.02, -71.86],
  37: [33.84, -84.32, 36.59, -75.46],
  38: [45.94, -104.05, 49.0, -96.55],
  39: [38.4, -84.82, 41.98, -80.52],
  40: [33.62, -103.0, 37.0, -94.43],
  41: [41.99, -124.57, 46.29, -116.46],
  42: [39.72, -80.52, 42.27, -74.69],
  44: [41.15, -71.86, 42.02, -71.12],
  45: [32.05, -83.35, 35.22, -78.54],
  46: [42.48, -104.06, 45.95, -96.44],
  47: [34.98, -90.31, 36.68, -81.65],
  48: [25.84, -106.65, 36.5, -93.51],
  49: [36.99, -114.05, 42.0, -109.04],
  50: [42.73, -73.44, 45.02, -71.46],
  51: [36.54, -83.68, 39.47, -75.24],
  53: [45.54, -124.85, 49.0, -116.92],
  54: [37.2, -82.64, 40.64, -77.72],
  55: [42.49, -92.89, 47.08, -86.25],
  56: [40.99, -111.06, 45.01, -104.05],
};

function insideState(fips, lat, lon) {
  const box = STATE_BOX[fips];
  if (!box) return false;
  return lat >= box[0] && lon >= box[1] && lat <= box[2] && lon <= box[3];
}

export function nearbyScanners(lat, lon) {
  const ranked = STATES.map(([fips, name, stateLat, stateLon]) => ({
    fips,
    name,
    km: haversineKm(lat, lon, stateLat, stateLon),
    inside: insideState(fips, lat, lon),
    url: `https://www.broadcastify.com/listen/stid/${fips}`,
  })).filter((state) => state.km <= 800 || state.inside);
  const inside = ranked.filter((state) => state.inside).sort((a, b) => a.km - b.km);
  const rest = ranked.filter((state) => !state.inside).sort((a, b) => a.km - b.km);
  const picked = [];
  for (const state of [...inside, ...rest]) {
    if (picked.length >= 4) break;
    if (state.km > 800 && !state.inside) continue;
    picked.push(state);
  }
  const states = picked.map(({ inside: _inside, ...state }) => ({ ...state, km: Math.round(state.km) }));
  return {
    ok: true,
    states,
    directory: "https://www.broadcastify.com/listen/",
    message: states.length
      ? "Enlaces a directorios públicos. El audio se abre en Broadcastify; esta aplicación no lo retransmite."
      : "No hay un estado de EE.UU. cerca. Broadcastify cubre sobre todo ese país. El audio no se retransmite.",
  };
}
