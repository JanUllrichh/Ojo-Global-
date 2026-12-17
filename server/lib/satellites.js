import * as satellite from "satellite.js";
import { containsPoint } from "../../shared/bbox.js";
import { safeLog, UA } from "./util.js";

const GROUPS = {
  stations: "stations",
  military: "military",
  starlink: "starlink",
};

const tleCache = new Map();
const positionCache = new Map();

export function parseTle(text) {
  const lines = String(text).replace(/\r/g, "").split("\n");
  const sats = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i].trimEnd();
    if (!line) {
      i += 1;
      continue;
    }
    const next = lines[i + 1]?.trim() || "";
    const after = lines[i + 2]?.trim() || "";
    if (line.startsWith("1 ") && next.startsWith("2 ")) {
      sats.push({ name: "SAT", line1: line.trim(), line2: next });
      i += 2;
      continue;
    }
    if (next.startsWith("1 ") && after.startsWith("2 ")) {
      sats.push({ name: line.trim(), line1: next, line2: after });
      i += 3;
      continue;
    }
    i += 1;
  }
  return sats;
}

export function tleEpochIso(line1) {
  const yy = Number(line1.slice(18, 20));
  const day = Number(line1.slice(20, 32));
  if (!Number.isFinite(yy) || !Number.isFinite(day)) return "";
  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  const ms = Date.UTC(year, 0, 1) + (day - 1) * 86_400_000;
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : "";
}

function propagate(satrec, date) {
  const pv = satellite.propagate(satrec, date);
  if (!pv?.position || typeof pv.position.x !== "number") return null;
  const gmst = satellite.gstime(date);
  const geo = satellite.eciToGeodetic(pv.position, gmst);
  const lat = satellite.degreesLat(geo.latitude);
  const lon = satellite.degreesLong(geo.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  let speed = null;
  if (pv.velocity && typeof pv.velocity.x === "number") {
    speed = Math.sqrt(pv.velocity.x ** 2 + pv.velocity.y ** 2 + pv.velocity.z ** 2);
  }
  return { lat, lon, altKm: geo.height, speedKmS: speed };
}

export function splitTrack(points) {
  const segments = [];
  let current = [];
  for (const point of points) {
    const prev = current[current.length - 1];
    if (prev && Math.abs(point[1] - prev[1]) > 35) {
      if (current.length > 1) segments.push(current);
      current = [point];
    } else {
      current.push(point);
    }
  }
  if (current.length > 1) segments.push(current);
  return segments;
}

async function loadGroup(group) {
  const hit = tleCache.get(group);
  if (hit && Date.now() - hit.fetched < 4 * 60 * 60 * 1000) return hit;
  const response = await fetch(`https://celestrak.org/NORAD/elements/gp.php?GROUP=${group}&FORMAT=tle`, {
    headers: { "User-Agent": UA, Accept: "text/plain" },
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`CelesTrak ${group} ${response.status}`);
  const text = await response.text();
  const parsed = parseTle(text);
  const sats = [];
  for (const row of parsed) {
    try {
      const satrec = satellite.twoline2satrec(row.line1, row.line2);
      const norad = Number(row.line1.slice(2, 7));
      if (!Number.isFinite(norad)) continue;
      sats.push({
        name: row.name,
        norad,
        line1: row.line1,
        epoch: tleEpochIso(row.line1),
        satrec,
      });
    } catch {
      /* skip a bad element set */
    }
  }
  const record = { fetched: Date.now(), sats };
  tleCache.set(group, record);
  return record;
}

function toPoint(sat, pos, group) {
  return {
    norad: sat.norad,
    name: sat.name,
    group,
    lat: pos.lat,
    lon: pos.lon,
    altKm: Math.round(pos.altKm),
    speedKmS: pos.speedKmS == null ? null : Math.round(pos.speedKmS * 10) / 10,
    epoch: sat.epoch,
  };
}

function stride(list, max) {
  if (list.length <= max) return list;
  const step = Math.ceil(list.length / max);
  const out = [];
  for (let i = 0; i < list.length && out.length < max; i += step) out.push(list[i]);
  return out;
}

async function positionsFor(group, now) {
  const hit = positionCache.get(group);
  if (hit && Date.now() - hit.at < 4000) return hit;
  const loaded = await loadGroup(group);
  const points = [];
  const byNorad = new Map();
  for (const sat of loaded.sats) {
    const pos = propagate(sat.satrec, now);
    if (!pos) continue;
    const point = toPoint(sat, pos, group);
    points.push(point);
    byNorad.set(sat.norad, { sat, point });
  }
  const record = { at: Date.now(), points, byNorad };
  positionCache.set(group, record);
  return record;
}

export async function getSatellites({ groups, parts, track }) {
  const wanted = (groups || []).map((group) => GROUPS[group]).filter(Boolean);
  if (!wanted.length) {
    return { ok: true, groups: {}, message: "Elige al menos un grupo (estaciones, Starlink o military)." };
  }
  const now = new Date();
  const result = {};
  const warnings = [];
  const byNorad = new Map();

  for (const group of wanted) {
    try {
      const loaded = await positionsFor(group, now);
      for (const [norad, value] of loaded.byNorad) byNorad.set(norad, value);
      const positions =
        group === "starlink"
          ? loaded.points.filter((point) => containsPoint(parts, point.lat, point.lon))
          : loaded.points;
      const shown = group === "starlink" ? stride(positions, 400) : positions;
      result[group] = {
        total: group === "starlink" ? loaded.points.length : positions.length,
        matched: positions.length,
        shown: shown.length,
        satellites: shown,
      };
    } catch (error) {
      safeLog(`celestrak-${group}`, error);
      warnings.push(`No se pudo descargar el grupo ${group} de CelesTrak.`);
      result[group] = { total: 0, matched: 0, shown: 0, satellites: [] };
    }
  }

  let trackData = null;
  const norad = Number(track);
  if (Number.isFinite(norad)) {
    let found = byNorad.get(norad);
    if (!found) {
      for (const group of Object.keys(GROUPS)) {
        if (wanted.includes(group)) continue;
        try {
          const loaded = await loadGroup(group);
          const sat = loaded.sats.find((item) => item.norad === norad);
          if (!sat) continue;
          const pos = propagate(sat.satrec, now);
          if (pos) found = { sat, point: toPoint(sat, pos, group) };
          break;
        } catch {
          /* ignore */
        }
      }
    }
    if (found) {
      const points = [];
      for (let dt = -45 * 60; dt <= 45 * 60; dt += 45) {
        const pos = propagate(found.sat.satrec, new Date(now.getTime() + dt * 1000));
        if (pos) points.push([pos.lat, pos.lon]);
      }
      trackData = { norad, name: found.sat.name, segments: splitTrack(points) };
    }
  }

  const star = result.starlink;
  const message = [
    warnings.join(" "),
    star && star.matched > star.shown ? `Starlink: ${star.shown} de ${star.matched} sobre la vista (hay ${star.total} en el catálogo).` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return { ok: true, updated: now.toISOString(), groups: result, track: trackData, message };
}
