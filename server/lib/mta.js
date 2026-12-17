import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { unzipSync } from "fflate";
import { containsPoint, intersectsAny, totalArea } from "../../shared/bbox.js";
import { safeLog, UA } from "./util.js";

const FeedMessage = GtfsRealtimeBindings.transit_realtime.FeedMessage;

const SUBWAY_FEEDS = [
  ["ace", "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-ace"],
  ["bdfm", "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-bdfm"],
  ["g", "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-g"],
  ["jz", "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-jz"],
  ["nqrw", "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-nqrw"],
  ["l", "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-l"],
  ["7", "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-7"],
  ["si", "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-si"],
];

const STATIC = {
  subway: "https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip",
  lirr: "https://web.mta.info/developers/data/lirr/google_transit.zip",
  mnr: "https://web.mta.info/developers/data/mnr/google_transit.zip",
};

const LIVE = {
  lirr: "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/lirr%2Fgtfs-lirr",
  mnr: "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/mnr%2Fgtfs-mnr",
};

const COVERAGE = {
  subway: { s: 40.5, w: -74.1, n: 40.95, e: -73.7 },
  lirr: { s: 40.55, w: -74.05, n: 41.2, e: -71.8 },
  mnr: { s: 40.65, w: -74.15, n: 41.95, e: -73.3 },
  bus: { s: 40.48, w: -74.3, n: 40.95, e: -73.68 },
};

const staticCache = new Map();
let railCache = { at: 0, vehicles: [] };
let busCache = { at: 0, key: "", vehicles: [] };

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const source = String(text).replace(/^\uFEFF/, "");
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") field += char;
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  if (!rows.length) return [];
  const header = rows[0].map((item) => item.trim());
  return rows.slice(1).filter((cells) => cells.some(Boolean)).map((cells) => {
    const record = {};
    header.forEach((name, index) => {
      record[name] = cells[index] ?? "";
    });
    return record;
  });
}

function findZip(files, name) {
  const key = Object.keys(files).find((item) => item === name || item.endsWith(`/${name}`));
  return key ? files[key] : null;
}

async function loadStatic(agency) {
  const hit = staticCache.get(agency);
  if (hit) return hit;
  const response = await fetch(STATIC[agency], {
    headers: { "User-Agent": UA },
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`GTFS ${agency} ${response.status}`);
  const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
  const stopsFile = findZip(files, "stops.txt");
  const routesFile = findZip(files, "routes.txt");
  if (!stopsFile) throw new Error(`GTFS ${agency} sin stops.txt`);
  const stops = new Map();
  for (const row of parseCsv(new TextDecoder().decode(stopsFile))) {
    const lat = Number(row.stop_lat);
    const lon = Number(row.stop_lon);
    if (!row.stop_id || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    stops.set(row.stop_id, { lat, lon, name: row.stop_name || "" });
  }
  const routes = new Map();
  if (routesFile) {
    for (const row of parseCsv(new TextDecoder().decode(routesFile))) {
      routes.set(row.route_id, row.route_short_name || row.route_long_name || row.route_id);
    }
  }
  const record = { stops, routes };
  staticCache.set(agency, record);
  return record;
}

function epoch(value) {
  if (value == null || value === "") return null;
  if (typeof value === "object" && typeof value.toNumber === "function") return value.toNumber();
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function stopPosition(stops, stopId) {
  if (!stopId) return null;
  return stops.get(stopId) || stops.get(String(stopId).replace(/[NS]$/, "")) || null;
}

async function decodeFeed(url) {
  const response = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`GTFS-RT ${response.status}`);
  return FeedMessage.decode(new Uint8Array(await response.arrayBuffer()));
}

function collectRail(feed, agency, tables, now) {
  const routesByTrip = new Map();
  for (const entity of feed.entity) {
    const trip = entity.tripUpdate?.trip;
    if (trip?.tripId && trip.routeId) routesByTrip.set(trip.tripId, trip.routeId);
  }
  const vehicles = [];
  for (const entity of feed.entity) {
    const position = entity.vehicle?.position;
    const lat = Number(position?.latitude);
    const lon = Number(position?.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lon) && !(lat === 0 && lon === 0)) {
      const tripId = entity.vehicle.trip?.tripId || "";
      const routeId = entity.vehicle.trip?.routeId || routesByTrip.get(tripId) || "";
      vehicles.push({
        id: `${agency}:${entity.id}`,
        agency,
        route: tables.routes.get(routeId) || routeId || agency.toUpperCase(),
        routeId,
        lat,
        lon,
        bearing: Number.isFinite(Number(position.bearing)) ? Number(position.bearing) : null,
        approximate: false,
        stopName: "",
        note: "Posición del vehículo publicada en GTFS-RT.",
      });
      continue;
    }
    const update = entity.tripUpdate?.stopTimeUpdate?.[0];
    if (!update) continue;
    const when = epoch(update.arrival?.time ?? update.departure?.time);
    if (when == null || when < now - 120 || when > now + 360) continue;
    const stop = stopPosition(tables.stops, update.stopId);
    if (!stop) continue;
    const routeId = entity.tripUpdate.trip?.routeId || "";
    vehicles.push({
      id: `${agency}:${entity.id}`,
      agency,
      route: tables.routes.get(routeId) || routeId || "?",
      routeId,
      lat: stop.lat,
      lon: stop.lon,
      bearing: null,
      approximate: true,
      stopName: stop.name,
      note: "Posición aproximada: próxima parada del feed, no es el GPS del tren.",
    });
  }
  return vehicles;
}

async function loadRail() {
  if (Date.now() - railCache.at < 15_000) return railCache.vehicles;
  const now = Date.now() / 1000;
  const [subway, lirr, mnr] = await Promise.all([
    loadStatic("subway"),
    loadStatic("lirr"),
    loadStatic("mnr"),
  ]);
  const jobs = [
    ...SUBWAY_FEEDS.map(async ([, url]) => {
      try {
        return collectRail(await decodeFeed(url), "subway", subway, now);
      } catch (error) {
        safeLog("mta-subway", error);
        return [];
      }
    }),
    (async () => {
      try {
        return collectRail(await decodeFeed(LIVE.lirr), "lirr", lirr, now);
      } catch (error) {
        safeLog("mta-lirr", error);
        return [];
      }
    })(),
    (async () => {
      try {
        return collectRail(await decodeFeed(LIVE.mnr), "mnr", mnr, now);
      } catch (error) {
        safeLog("mta-mnr", error);
        return [];
      }
    })(),
  ];
  const lists = await Promise.all(jobs);
  railCache = { at: Date.now(), vehicles: lists.flat() };
  return railCache.vehicles;
}

export function parseSiri(data) {
  const delivery = data?.Siri?.ServiceDelivery?.VehicleMonitoringDelivery?.[0];
  const error = delivery?.ErrorCondition;
  if (error) {
    const text = error.Description || error.OtherError?.ErrorText || "La clave de Bus Time fue rechazada.";
    throw new Error(typeof text === "string" ? text : "La clave de Bus Time fue rechazada.");
  }
  const buses = [];
  for (const activity of delivery?.VehicleActivity || []) {
    const journey = activity.MonitoredVehicleJourney || {};
    const loc = journey.VehicleLocation || {};
    const lat = Number(loc.Latitude);
    const lon = Number(loc.Longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const line = Array.isArray(journey.PublishedLineName) ? journey.PublishedLineName[0] : journey.PublishedLineName || journey.LineRef || "";
    const destination = Array.isArray(journey.DestinationName) ? journey.DestinationName[0] : journey.DestinationName || "";
    buses.push({
      id: `bus:${journey.VehicleRef || `${lat},${lon}`}`,
      agency: "bus",
      route: String(line).replace(/^MTA NYCT_/, ""),
      routeId: String(line),
      lat,
      lon,
      bearing: Number.isFinite(Number(journey.Bearing)) ? Number(journey.Bearing) : null,
      approximate: false,
      stopName: "",
      destination: String(destination),
      note: "Posición SIRI de MTA Bus Time.",
    });
  }
  return buses;
}

async function loadBuses(key) {
  if (!key) return { vehicles: [], message: "Para buses hace falta una clave SIRI de MTA Bus Time (Ajustes o MTA_BUS_API_KEY)." };
  if (busCache.key === key && Date.now() - busCache.at < 20_000) return { vehicles: busCache.vehicles, message: "" };
  const url = `https://bustime.mta.info/api/siri/vehicle-monitoring.json?key=${encodeURIComponent(key)}&VehicleMonitoringDetailLevel=minimum`;
  const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(20000) });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(`Bus Time ${response.status}`);
  const vehicles = parseSiri(data);
  busCache = { at: Date.now(), key, vehicles };
  return { vehicles, message: "" };
}

export async function getMta(parts, modes, busKey) {
  if (totalArea(parts) > 40) {
    return { ok: true, vehicles: [], message: "Acerca el mapa al área de Nueva York para ver la MTA." };
  }
  const selected = modes.filter((mode) => COVERAGE[mode] && intersectsAny(parts, COVERAGE[mode]));
  if (!selected.length) {
    return { ok: true, vehicles: [], message: "La MTA solo cubre metro, buses, LIRR y Metro-North en el área de Nueva York." };
  }
  const warnings = [];
  let vehicles = [];
  const railModes = selected.filter((mode) => mode !== "bus");
  if (railModes.length) {
    try {
      const all = await loadRail();
      vehicles = all.filter((item) => railModes.includes(item.agency) && containsPoint(parts, item.lat, item.lon));
    } catch (error) {
      safeLog("mta", error);
      warnings.push("No se pudo leer el feed de trenes de la MTA.");
    }
  }
  if (selected.includes("bus")) {
    try {
      const buses = await loadBuses(busKey);
      if (buses.message) warnings.push(buses.message);
      vehicles.push(...buses.vehicles.filter((item) => containsPoint(parts, item.lat, item.lon)));
    } catch (error) {
      safeLog("mta-bus", error);
      warnings.push("MTA Bus Time no aceptó la consulta. Revisa la clave SIRI.");
    }
  }
  return {
    ok: true,
    vehicles: vehicles.slice(0, 2500),
    updated: Date.now(),
    message: warnings.join(" "),
  };
}
