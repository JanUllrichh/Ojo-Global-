import { containsPoint, intersectsAny, totalArea } from "../../shared/bbox.js";
import { fetchJson, safeLog } from "./util.js";

const responseCache = new Map();

function recall(key) {
  const hit = responseCache.get(key);
  if (!hit || hit.exp < Date.now()) return null;
  return hit.value;
}

function remember(key, value, ttl) {
  responseCache.set(key, { value, exp: Date.now() + ttl });
  return value;
}

function areaKey(parts) {
  return parts.map((box) => [box.s, box.w, box.n, box.e].map((n) => n.toFixed(2)).join(",")).join("|");
}

const NYC = { s: 40.48, w: -74.3, n: 40.93, e: -73.68 };
const NY_STATE = { s: 40.4, w: -79.8, n: 45.15, e: -71.8 };

const LAW = {
  F: "FELONY",
  M: "MISDEMEANOR",
  V: "VIOLATION",
  FELONY: "FELONY",
  MISDEMEANOR: "MISDEMEANOR",
  VIOLATION: "VIOLATION",
};

const BORO = {
  M: "Manhattan",
  K: "Brooklyn",
  Q: "Queens",
  B: "Bronx",
  S: "Staten Island",
  X: "Bronx",
};

function day(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) {
    throw Object.assign(new Error("Usa fechas AAAA-MM-DD."), { status: 400 });
  }
  return String(value);
}

function lawCode(dataset, law) {
  if (!law || law === "all") return "";
  const map = {
    complaints: { felony: "FELONY", misdemeanor: "MISDEMEANOR", violation: "VIOLATION" },
    arrests: { felony: "F", misdemeanor: "M", violation: "V" },
  };
  const code = map[dataset]?.[law];
  if (!code) throw Object.assign(new Error("Tipo de delito no válido."), { status: 400 });
  return code;
}

export function toComplaint(row) {
  const lat = Number(row.latitude);
  const lon = Number(row.longitude);
  return {
    id: `c:${row.cmplnt_num}`,
    kind: "complaint",
    date: String(row.cmplnt_fr_dt || "").slice(0, 10),
    time: row.cmplnt_fr_tm && row.cmplnt_fr_tm !== "(null)" ? row.cmplnt_fr_tm : "",
    offense: row.ofns_desc || "",
    law: LAW[row.law_cat_cd] || row.law_cat_cd || "",
    borough: row.boro_nm || "",
    place: row.prem_typ_desc && row.prem_typ_desc !== "(null)" ? row.prem_typ_desc : "",
    lat,
    lon,
  };
}

export function toArrest(row) {
  return {
    id: `a:${row.arrest_key}`,
    kind: "arrest",
    date: String(row.arrest_date || "").slice(0, 10),
    time: "",
    offense: row.ofns_desc || row.pd_desc || "",
    law: LAW[row.law_cat_cd] || row.law_cat_cd || "",
    borough: BORO[row.arrest_boro] || row.arrest_boro || "",
    place: row.pd_desc || "",
    lat: Number(row.latitude),
    lon: Number(row.longitude),
  };
}

async function soda(dataset, params) {
  const url = `https://data.cityofnewyork.us/resource/${dataset}.json?${params}`;
  let status = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetchJson(url, { timeout: 25000 });
    status = response.status;
    if (response.ok && Array.isArray(response.data)) return response.data;
    if (status !== 429 && status !== 503 && status !== 502) break;
    await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
  }
  throw new Error(`NYC Open Data ${status}`);
}

export async function getCrime(parts, { from, to, dataset, law, zoom }) {
  if (!intersectsAny(parts, NYC)) {
    return { ok: true, points: [], message: "Las denuncias y arrestos de la NYPD solo cubren la ciudad de Nueva York." };
  }
  if (zoom < 11 || totalArea(parts) > 2.2) {
    return { ok: true, points: [], message: "Acerca el mapa (zoom 11+) para cargar denuncias o arrestos." };
  }
  const start = day(from);
  const end = day(to);
  const span = (Date.parse(end) - Date.parse(start)) / 86_400_000;
  if (!Number.isFinite(span) || span < 0 || span > 120) {
    throw Object.assign(new Error("El rango de fechas puede tener como máximo 120 días."), { status: 400 });
  }
  const which = dataset === "arrests" ? "arrests" : "complaints";
  const code = lawCode(which, law);
  const cacheKey = `crime:${which}:${start}:${end}:${code}:${areaKey(parts)}`;
  const cached = recall(cacheKey);
  if (cached) return cached;
  const points = [];
  try {
  for (const box of parts) {
    const space = `latitude between ${box.s.toFixed(5)} and ${box.n.toFixed(5)} AND longitude between ${box.w.toFixed(5)} and ${box.e.toFixed(5)}`;
    if (which === "complaints") {
      const where = [
        space,
        `cmplnt_fr_dt between '${start}T00:00:00.000' and '${end}T23:59:59.000'`,
        code ? `law_cat_cd = '${code}'` : "",
        "latitude IS NOT NULL",
      ].filter(Boolean).join(" AND ");
      const rows = await soda("5uac-w243", new URLSearchParams({
        $select: "cmplnt_num,cmplnt_fr_dt,cmplnt_fr_tm,ofns_desc,law_cat_cd,boro_nm,prem_typ_desc,latitude,longitude",
        $where: where,
        $order: "cmplnt_fr_dt DESC",
        $limit: "2000",
      }));
      points.push(...rows.map(toComplaint));
    } else {
      const where = [
        space,
        `arrest_date between '${start}T00:00:00.000' and '${end}T23:59:59.000'`,
        code ? `law_cat_cd = '${code}'` : "",
        "latitude IS NOT NULL",
      ].filter(Boolean).join(" AND ");
      const rows = await soda("uip8-fykc", new URLSearchParams({
        $select: "arrest_key,arrest_date,ofns_desc,pd_desc,law_cat_cd,arrest_boro,latitude,longitude",
        $where: where,
        $order: "arrest_date DESC",
        $limit: "2000",
      }));
      points.push(...rows.map(toArrest));
    }
  }
  } catch (error) {
    safeLog("crime", error);
    return { ok: true, points: [], message: "NYC Open Data no devolvió denuncias o arrestos. Prueba un área más pequeña." };
  }
  const clean = points.filter((point) => Number.isFinite(point.lat) && Number.isFinite(point.lon));
  return remember(cacheKey, {
    ok: true,
    points: clean.slice(0, 2000),
    truncated: clean.length >= 2000,
    message: clean.length >= 2000
      ? "Hay más registros; se muestran los 2000 más recientes del área."
      : clean.length
        ? ""
        : "No hay registros con coordenadas en ese rango. El archivo del año en curso se publica con retraso.",
  }, 3 * 60 * 1000);
}

function pathsOf(geom) {
  if (!geom) return [];
  if (geom.type === "Point") return [[[geom.coordinates[1], geom.coordinates[0]]]];
  if (geom.type === "LineString") return [geom.coordinates.map(([lon, lat]) => [lat, lon])];
  if (geom.type === "MultiLineString") return geom.coordinates.map((line) => line.map(([lon, lat]) => [lat, lon]));
  return [];
}

function closureRecord(row, kind) {
  const paths = pathsOf(row.the_geom);
  const first = paths[0]?.[0];
  return {
    id: `${kind}:${row.uniqueid || row.nodeid || row.segmentid}`,
    kind,
    title: [row.onstreetname, row.fromstreetname, row.tostreetname].filter((part) => part && part !== "DEAD END").join(" · ") || "Corte de calle",
    purpose: row.purpose || "",
    borough: BORO[row.borough_code] || row.borough_code || "",
    start: String(row.work_start_date || "").slice(0, 10),
    end: String(row.work_end_date || "").slice(0, 10),
    paths,
    lat: first?.[0] ?? null,
    lon: first?.[1] ?? null,
  };
}

async function closures(parts) {
  const today = new Date().toISOString().slice(0, 10);
  const cacheKey = `close:${areaKey(parts)}:${today}`;
  const cached = recall(cacheKey);
  if (cached) return cached;
  const events = [];
  for (const box of parts) {
    const poly = `POLYGON((${box.w.toFixed(5)} ${box.s.toFixed(5)}, ${box.e.toFixed(5)} ${box.s.toFixed(5)}, ${box.e.toFixed(5)} ${box.n.toFixed(5)}, ${box.w.toFixed(5)} ${box.n.toFixed(5)}, ${box.w.toFixed(5)} ${box.s.toFixed(5)}))`;
    const where = `intersects(the_geom, '${poly}') AND work_start_date <= '${today}T23:59:59' AND work_end_date >= '${today}T00:00:00'`;
    const [blocks, nodes] = await Promise.all([
      soda("i6b5-j7bu", new URLSearchParams({ $where: where, $limit: "400" })),
      soda("478a-yykk", new URLSearchParams({ $where: where, $limit: "400" })),
    ]);
    events.push(...blocks.map((row) => closureRecord(row, "tramo")), ...nodes.map((row) => closureRecord(row, "cruce")));
  }
  return remember(cacheKey, events.filter((event) => event.paths.length), 3 * 60 * 1000);
}

function eventList(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.events)) return data.events;
  if (Array.isArray(data?.Events)) return data.Events;
  return [];
}

function pick(row, names) {
  for (const name of names) {
    if (row[name] != null && row[name] !== "") return row[name];
  }
  return "";
}

async function ny511(key, parts) {
  const response = await fetchJson(`https://511ny.org/api/getevents?key=${encodeURIComponent(key)}&format=json`, {
    timeout: 20000,
  });
  if (!response.ok) throw new Error(`511NY ${response.status}`);
  const events = [];
  for (const row of eventList(response.data)) {
    const lat = Number(pick(row, ["Latitude", "latitude", "lat"]));
    const lon = Number(pick(row, ["Longitude", "longitude", "lon"]));
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !containsPoint(parts, lat, lon)) continue;
    events.push({
      id: `511:${pick(row, ["EventID", "eventId", "id"]) || `${lat},${lon}`}`,
      kind: "511",
      title: pick(row, ["EventType", "eventType", "type"]) || "Incidente",
      purpose: pick(row, ["Description", "description"]) || "",
      borough: pick(row, ["City", "County", "RoadwayName", "FacilityName"]) || "",
      start: String(pick(row, ["StartDate", "startDate"]) || "").slice(0, 10),
      end: "",
      lat,
      lon,
      paths: [[[lat, lon]]],
    });
  }
  return events;
}

export async function getIncidents(parts, ny511Key) {
  if (totalArea(parts) > 30) {
    return { ok: true, events: [], message: "Acerca el mapa para ver incidentes y cortes." };
  }
  const warnings = [];
  const events = [];
  if (intersectsAny(parts, NYC)) {
    try {
      events.push(...(await closures(parts)));
    } catch (error) {
      safeLog("closures", error);
      warnings.push("NYC DOT no devolvió los cortes de calle.");
    }
  }
  if (ny511Key && intersectsAny(parts, NY_STATE)) {
    try {
      events.push(...(await ny511(ny511Key, parts)));
    } catch (error) {
      safeLog("511ny", error);
      warnings.push("511NY no aceptó la consulta. Revisa la clave.");
    }
  } else if (!ny511Key && intersectsAny(parts, NY_STATE) && !events.length) {
    warnings.push("Los cortes de obra de NYC DOT aparecen sobre la ciudad. Para incidentes de todo el estado configura una clave 511NY.");
  }
  if (!intersectsAny(parts, NY_STATE)) {
    warnings.push("Esta capa tiene fuentes para Nueva York. En otras regiones aún no hay un proveedor conectado.");
  }
  return { ok: true, events: events.slice(0, 800), message: warnings.join(" ") };
}
