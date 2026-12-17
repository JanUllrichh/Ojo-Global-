import { containsPoint, intersectsAny } from "../../shared/bbox.js";
import { createCache, fetchJson, safeLog } from "./util.js";
import { getSettings } from "./settings.js";

const FINLAND = { s: 58.8, w: 19.0, n: 66.6, e: 30.8 };
const NORWAY = { s: 57.7, w: 4.0, n: 71.6, e: 32.2 };
const SVALBARD = { s: 76.2, w: 8.0, n: 81.0, e: 35.0 };

const cache = createCache();

export const AIS_HELP =
  "Sin clave de aisstream.io solo hay barcos en las aguas abiertas de Finlandia (Digitraffic) y Noruega (Kystverket). aisstream.io cubre el resto del mundo, pero cierra el 31 dic 2026 y ya no crea claves. Guarda una clave existente en Ajustes o en AISSTREAM_API_KEY.";

const NAV = {
  0: "En navegación (motor)",
  1: "Fondeado",
  2: "Sin gobierno",
  3: "Maniobra restringida",
  4: "Restringido por calado",
  5: "Amarrado",
  6: "Varado",
  7: "Pescando",
  8: "A vela",
  11: "Remolque por popa",
  12: "Empujando o remolcando",
  14: "AIS-SART",
  15: "No definido",
};

export function shipTypeLabel(code) {
  const n = Number(code);
  if (!Number.isFinite(n)) return code ? String(code) : "Desconocido";
  if (n >= 20 && n <= 29) return "Ala en efecto suelo";
  if (n === 30) return "Pesca";
  if (n === 31 || n === 32) return "Remolque";
  if (n === 33) return "Draga";
  if (n === 34) return "Buceo";
  if (n === 35) return "Militar";
  if (n === 36) return "Vela";
  if (n === 37) return "Placer";
  if (n >= 40 && n <= 49) return "Alta velocidad";
  if (n === 50) return "Práctico";
  if (n === 51) return "Búsqueda y rescate";
  if (n === 52) return "Remolcador";
  if (n === 53) return "Servicio portuario";
  if (n === 55) return "Fuerzas de seguridad";
  if (n === 58) return "Médico";
  if (n >= 60 && n <= 69) return "Pasaje";
  if (n >= 70 && n <= 79) return "Carga";
  if (n >= 80 && n <= 89) return "Tanque";
  if (n >= 90 && n <= 99) return "Otro";
  return "Desconocido";
}

export function navLabel(code) {
  if (code == null || code === "") return "";
  return NAV[Number(code)] || `Estado ${code}`;
}

function headingOf(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n >= 360 || n === 511) return null;
  return n;
}

function speedOf(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n >= 102) return null;
  return Math.round(n * 10) / 10;
}

export function publicShip(ship) {
  return {
    id: String(ship.mmsi),
    mmsi: String(ship.mmsi),
    name: ship.name || "",
    lat: ship.lat,
    lon: ship.lon,
    speed: ship.speed ?? null,
    course: ship.course ?? null,
    heading: ship.heading ?? null,
    destination: ship.destination || "",
    type: ship.type ?? null,
    typeLabel: shipTypeLabel(ship.type),
    navStatus: ship.navStatus ?? null,
    navLabel: navLabel(ship.navStatus),
    source: ship.source || "",
    trail: ship.trail || [],
  };
}

async function finlandVessels() {
  const hit = cache.get("fi-vessels");
  if (hit) return hit;
  const response = await fetchJson("https://meri.digitraffic.fi/api/ais/v1/vessels", {
    timeout: 20000,
    headers: { "Digitraffic-User": "CentroOperaciones/1.0", Accept: "application/json" },
  });
  if (!response.ok || !Array.isArray(response.data)) throw new Error(`Digitraffic vessels ${response.status}`);
  const map = new Map();
  for (const vessel of response.data) {
    if (vessel?.mmsi) map.set(String(vessel.mmsi), vessel);
  }
  cache.set("fi-vessels", map, 10 * 60 * 1000);
  return map;
}

async function finlandShips(parts) {
  const [locations, vessels] = await Promise.all([
    fetchJson("https://meri.digitraffic.fi/api/ais/v1/locations", {
      timeout: 20000,
      headers: { "Digitraffic-User": "CentroOperaciones/1.0", Accept: "application/geo+json" },
    }),
    finlandVessels(),
  ]);
  if (!locations.ok) throw new Error(`Digitraffic locations ${locations.status}`);
  const ships = [];
  for (const feature of locations.data?.features || []) {
    const coords = feature.geometry?.coordinates;
    const props = feature.properties || {};
    if (!coords || coords.length < 2) continue;
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!containsPoint(parts, lat, lon)) continue;
    const meta = vessels.get(String(props.mmsi)) || {};
    ships.push(
      publicShip({
        mmsi: props.mmsi,
        name: meta.name || "",
        lat,
        lon,
        speed: speedOf(props.sog),
        course: Number.isFinite(Number(props.cog)) ? Number(props.cog) : null,
        heading: headingOf(props.heading),
        destination: meta.destination || "",
        type: meta.shipType,
        navStatus: props.navStat,
        source: "Digitraffic (Finlandia)",
        trail: [],
      }),
    );
  }
  return ships;
}

async function norwayShips(parts) {
  const hit = cache.get("no-ais");
  let features = hit;
  if (!features) {
    const response = await fetchJson("https://kystdatahuset.kystverket.no/ws/api/ais/realtime/geojson", {
      timeout: 25000,
      headers: { Accept: "application/geo+json" },
    });
    if (!response.ok || !response.data?.features) throw new Error(`Kystverket ${response.status}`);
    features = response.data.features;
    cache.set("no-ais", features, 60_000);
  }
  const ships = [];
  for (const feature of features) {
    const props = feature.properties || {};
    const line = feature.geometry?.type === "LineString" ? feature.geometry.coordinates : null;
    const point = feature.geometry?.type === "Point" ? feature.geometry.coordinates : null;
    const coords = line?.length ? line[line.length - 1] : point;
    if (!coords) continue;
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) continue;
    if (!containsPoint(parts, lat, lon)) continue;
    const trail = (line || [])
      .slice(-8)
      .map(([x, y]) => [Number(y), Number(x)])
      .filter((pair) => Number.isFinite(pair[0]) && Number.isFinite(pair[1]));
    ships.push(
      publicShip({
        mmsi: props.mmsi,
        name: props.ship_name || "",
        lat,
        lon,
        speed: speedOf(props.speed),
        course: Number.isFinite(Number(props.cog)) ? Number(props.cog) : null,
        heading: headingOf(props.true_heading),
        destination: props.destination || "",
        type: props.ship_type,
        navStatus: props.status,
        source: "Kystverket (Noruega)",
        trail,
      }),
    );
  }
  return ships;
}

export async function getShips(parts) {
  const settings = await getSettings();
  const aisstream = Boolean(settings.values.aisstreamApiKey);
  const ships = [];
  const warnings = [];
  const jobs = [];
  if (intersectsAny(parts, FINLAND)) {
    jobs.push(
      finlandShips(parts).catch((error) => {
        safeLog("ships-fi", error);
        warnings.push("Digitraffic (Finlandia) no respondió.");
        return [];
      }),
    );
  }
  if (intersectsAny(parts, NORWAY) || intersectsAny(parts, SVALBARD)) {
    jobs.push(
      norwayShips(parts).catch((error) => {
        safeLog("ships-no", error);
        warnings.push("Kystverket (Noruega) no respondió.");
        return [];
      }),
    );
  }
  const lists = await Promise.all(jobs);
  for (const list of lists) ships.push(...list);

  let message = "";
  if (!ships.length && !aisstream) message = AIS_HELP;
  else if (!ships.length && aisstream) message = "Clave AIS lista. El stream en vivo cubre la vista actual.";
  else if (warnings.length) message = warnings.join(" ");

  const capped = ships.slice(0, 2500);
  return {
    ok: true,
    aisstream,
    ships: capped,
    truncated: ships.length > capped.length,
    message,
    updated: Date.now(),
  };
}
