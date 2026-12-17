import { clipArea, coveringRadiusNm } from "../../shared/bbox.js";
import { createCache, fetchJson, roundKey, safeLog, singleFlight } from "./util.js";

const cache = createCache();
const once = singleFlight();
let openskyDownUntil = 0;
let openskyNote = "";
let lastUpstream = 0;
let lastPayload = null;
const recent = new Map();

const MIN_GAP_MS = 10_000;

function heading(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return (n % 360 + 360) % 360;
}

export function normalizeOpenSky(payload) {
  const out = [];
  for (const state of payload?.states || []) {
    if (!Array.isArray(state) || state[5] == null || state[6] == null) continue;
    const altM = state[7];
    const speed = state[9];
    const vert = state[11];
    out.push({
      id: String(state[0] || "").toLowerCase(),
      callsign: String(state[1] || "").trim(),
      country: state[2] || "",
      registration: "",
      type: "",
      operator: "",
      lat: Number(state[6]),
      lon: Number(state[5]),
      altFt: altM == null ? null : Math.round(Number(altM) * 3.28084),
      speedKt: speed == null ? null : Math.round(Number(speed) * 1.943844),
      heading: heading(state[10]),
      vertFpm: vert == null ? null : Math.round(Number(vert) * 196.850394),
      onGround: Boolean(state[8]),
      squawk: state[14] || "",
    });
  }
  return out.filter((item) => item.id && Number.isFinite(item.lat) && Number.isFinite(item.lon));
}

export function normalizeAdsb(payload) {
  const list = payload?.aircraft || payload?.ac || [];
  const out = [];
  for (const row of list) {
    if (row?.lat == null || row?.lon == null) continue;
    if (row.seen_pos != null && Number(row.seen_pos) > 180) continue;
    const ground = row.alt_baro === "ground";
    const alt = ground ? 0 : row.alt_baro == null ? null : Math.round(Number(row.alt_baro));
    out.push({
      id: String(row.hex || "").toLowerCase(),
      callsign: String(row.flight || "").trim(),
      country: "",
      registration: String(row.r || "").trim(),
      type: String(row.t || "").trim(),
      operator: String(row.ownOp || "").trim(),
      lat: Number(row.lat),
      lon: Number(row.lon),
      altFt: Number.isFinite(alt) ? alt : null,
      speedKt: row.gs == null ? null : Math.round(Number(row.gs)),
      heading: heading(row.track),
      vertFpm: row.baro_rate == null ? null : Math.round(Number(row.baro_rate)),
      onGround: ground,
      squawk: row.squawk ? String(row.squawk) : "",
    });
  }
  return out.filter((item) => item.id && Number.isFinite(item.lat) && Number.isFinite(item.lon));
}

function remember(list) {
  const now = Date.now();
  for (const item of list) recent.set(item.id, { ...item, seen: now });
  if (recent.size > 5000) {
    for (const [id, item] of recent) {
      if (now - item.seen > 30 * 60 * 1000) recent.delete(id);
    }
  }
}

function pack(source, sourceLabel, aircraft, extra = {}) {
  remember(aircraft);
  return {
    ok: true,
    source,
    sourceLabel,
    aircraft,
    updated: Date.now(),
    clipped: Boolean(extra.clipped),
    stale: Boolean(extra.stale),
    message: extra.message || "",
  };
}

async function fromOpenSky(box) {
  const url =
    "https://opensky-network.org/api/states/all" +
    `?lamin=${box.s.toFixed(4)}&lomin=${box.w.toFixed(4)}&lamax=${box.n.toFixed(4)}&lomax=${box.e.toFixed(4)}`;
  const response = await fetchJson(url, { timeout: 7000 });
  if (response.status === 429) {
    const retry = Number(response.headers.get("x-rate-limit-retry-after-seconds") || 60);
    const error = new Error("rate");
    error.rate = true;
    error.retry = Number.isFinite(retry) ? retry : 60;
    throw error;
  }
  if (!response.ok || !response.data) throw new Error(`OpenSky ${response.status}`);
  return normalizeOpenSky(response.data);
}

async function fromAdsb(lat, lon, nm, which) {
  const radius = Math.max(5, Math.min(200, Math.ceil(nm)));
  const url =
    which === "lol"
      ? `https://api.adsb.lol/v2/point/${lat.toFixed(4)}/${lon.toFixed(4)}/${radius}`
      : `https://opendata.adsb.fi/api/v2/lat/${lat.toFixed(4)}/lon/${lon.toFixed(4)}/dist/${radius}`;
  const response = await fetchJson(url, { timeout: which === "lol" ? 18000 : 8000 });
  if (!response.ok || !response.data) throw new Error(`${which} ${response.status}`);
  return normalizeAdsb(response.data);
}

async function upstreamPart(main) {
  const { box, clipped: areaClipped } = clipArea(main, 25);
  const cover = coveringRadiusNm(box);
  const clipped = areaClipped || cover.nm > 200;
  const nm = Math.min(200, cover.nm);
  const note = clipped ? "Vista recortada para respetar el límite de la fuente. " : "";

  if (Date.now() >= openskyDownUntil) {
    try {
      const aircraft = await fromOpenSky(box);
      openskyNote = "";
      return pack("opensky", "OpenSky", aircraft, { clipped, message: note.trim() });
    } catch (error) {
      if (error.rate) {
        openskyDownUntil = Date.now() + Math.min(error.retry, 300) * 1000;
        openskyNote = `OpenSky limitó las consultas (reintento en ${error.retry} s). `;
      } else {
        openskyDownUntil = Date.now() + 90_000;
        openskyNote = "OpenSky no respondió. ";
        safeLog("opensky", error);
      }
    }
  }

  try {
    const aircraft = await fromAdsb(cover.lat, cover.lon, nm, "fi");
    return pack("adsb.fi", "adsb.fi", aircraft, {
      clipped,
      message: `${note}${openskyNote}Mostrando ADS-B comunitario (adsb.fi).`.trim(),
    });
  } catch (error) {
    safeLog("adsb.fi", error);
  }

  try {
    const aircraft = await fromAdsb(cover.lat, cover.lon, nm, "lol");
    return pack("adsb.lol", "adsb.lol", aircraft, {
      clipped,
      message: `${note}${openskyNote}Mostrando ADS-B comunitario (adsb.lol).`.trim(),
    });
  } catch (error) {
    safeLog("adsb.lol", error);
  }

  return pack("none", "sin fuente", [], {
    clipped,
    message: `${openskyNote}Tampoco respondió la fuente ADS-B alternativa.`.trim(),
  });
}

async function upstream(parts) {
  const merged = new Map();
  let clipped = false;
  let message = "";
  let source = "none";
  let sourceLabel = "sin fuente";
  for (const part of parts.slice(0, 2)) {
    const one = await upstreamPart(part);
    clipped = clipped || one.clipped;
    if (one.message) message = one.message;
    if (one.source !== "none") {
      source = one.source;
      sourceLabel = one.sourceLabel;
    }
    for (const item of one.aircraft) merged.set(item.id, item);
  }
  return pack(source, sourceLabel, [...merged.values()], { clipped, message });
}

export async function getAircraft(parts) {
  const key = parts.map((box) => roundKey(box, 0.25)).join("|");
  const hit = cache.get(key);
  if (hit) return hit;
  const now = Date.now();
  if (now - lastUpstream < MIN_GAP_MS && lastPayload) {
    return { ...lastPayload, stale: true, message: lastPayload.message };
  }
  return once(key, async () => {
    lastUpstream = Date.now();
    const payload = await upstream(parts);
    cache.set(key, payload, 12_000);
    lastPayload = payload;
    return payload;
  });
}

function byCallsign(query) {
  const q = query.toUpperCase();
  const exact = [];
  const partial = [];
  for (const item of recent.values()) {
    const callsign = (item.callsign || "").toUpperCase();
    if (!callsign && item.id !== q.toLowerCase()) continue;
    if (callsign === q || item.id === q.toLowerCase()) exact.push(item);
    else if (callsign.includes(q)) partial.push(item);
  }
  return [...exact, ...partial].slice(0, 8);
}

async function searchUpstream(query) {
  const q = encodeURIComponent(query);
  const urls = [
    `https://opendata.adsb.fi/api/v2/callsign/${q}`,
    `https://opendata.adsb.fi/api/v2/hex/${q}`,
    `https://api.adsb.lol/v2/callsign/${q}`,
  ];
  if (/^[0-9a-f]{6}$/i.test(query)) urls.splice(1, 0, `https://api.adsb.lol/v2/hex/${q}`);
  for (const url of urls) {
    try {
      const response = await fetchJson(url, { timeout: 8000 });
      if (!response.ok || !response.data) continue;
      const aircraft = normalizeAdsb(response.data);
      if (aircraft.length) return aircraft.slice(0, 8);
    } catch (error) {
      safeLog("aircraft-search", error);
    }
  }
  return [];
}

export async function searchAircraft(query) {
  const q = String(query || "").trim();
  const local = byCallsign(q);
  if (local.length) {
    return { ok: true, aircraft: local, message: "" };
  }
  const aircraft = await searchUpstream(q);
  return {
    ok: true,
    aircraft,
    message: aircraft.length ? "" : `No hay ningún vuelo «${q}» en este momento.`,
  };
}

export function __resetAircraftForTests() {
  recent.clear();
  lastPayload = null;
  lastUpstream = 0;
}
