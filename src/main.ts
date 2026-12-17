import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "leaflet/dist/leaflet.css";
import "./style.css";
import L from "leaflet";
import {
  apiGet,
  apiPost,
  type Aircraft,
  type AirPoint,
  type Camera,
  type CrimePoint,
  type GeocodeHit,
  type GibsLayer,
  type Hotspot,
  type Incident,
  type OsmPoint,
  type Quake,
  type Satellite,
  type SettingField,
  type Ship,
  type Transit,
} from "./api.js";
import { DENSITY_PER_KM } from "../shared/geo.js";
import { DensityOverlay, ZoneOverlay, legendStops, type DistrictShape } from "./heat.js";

const LAYER_IDS = [
  "aircraft", "ships", "satellites", "cameras", "alpr", "face", "density", "radars",
  "signals", "stops", "signs", "incidents", "waze", "gibs", "firms", "rain", "quakes",
  "air", "nypd", "mta", "scanners",
] as const;
type LayerId = (typeof LAYER_IDS)[number];

const CATALOG: { title: string; note?: string; layers: { id: LayerId; label: string; hint: string }[] }[] = [
  {
    title: "Aire, mar y espacio",
    layers: [
      { id: "aircraft", label: "Aeronaves", hint: "OpenSky o ADS-B de la vista" },
      { id: "ships", label: "Barcos", hint: "Finlandia, Noruega y AIS con clave" },
      { id: "satellites", label: "Satélites", hint: "ISS, Starlink y military público" },
    ],
  },
  {
    title: "Cámaras y vigilancia",
    layers: [
      { id: "cameras", label: "Cámaras de tráfico", hint: "Nueva York, Londres, California" },
      { id: "alpr", label: "Lectores de matrículas", hint: "Solo la ubicación en OSM" },
      { id: "face", label: "Etiqueta facial en OSM", hint: "Infraestructura, no identifica personas" },
      { id: "density", label: "Densidad de vigilancia", hint: "Distritos y condados según la densidad" },
      { id: "radars", label: "Radares de tráfico", hint: "Velocidad y semáforo en OSM" },
    ],
  },
  {
    title: "Tráfico",
    layers: [
      { id: "signals", label: "Semáforos", hint: "Zoom cercano" },
      { id: "stops", label: "Señales de stop", hint: "Zoom cercano" },
      { id: "signs", label: "Otras señales", hint: "Zoom muy cercano" },
      { id: "incidents", label: "Cortes e incidentes", hint: "NYC DOT y 511NY con clave" },
      { id: "waze", label: "Waze for Cities", hint: "Solo un feed de partner" },
    ],
  },
  {
    title: "Tierra y clima",
    note: "Rayos: sin capa. Blitzortung solo autoriza uso personal y no permite redistribuir los datos.",
    layers: [
      { id: "gibs", label: "Imagen NASA", hint: "VIIRS, infrarrojo y GOES-East" },
      { id: "firms", label: "Focos térmicos", hint: "NASA FIRMS con MAP_KEY" },
      { id: "rain", label: "Radar de lluvia", hint: "RainViewer" },
      { id: "quakes", label: "Sismos", hint: "USGS, mundo" },
      { id: "air", label: "Calidad del aire", hint: "Open-Meteo u OpenAQ" },
    ],
  },
  {
    title: "Nueva York y radio",
    layers: [
      { id: "nypd", label: "Denuncias y arrestos", hint: "NYPD, sin datos demográficos" },
      { id: "mta", label: "Metro, tren y bus", hint: "GTFS-RT y Bus Time" },
      { id: "scanners", label: "Radio policial", hint: "Enlaces a Broadcastify, sin audio aquí" },
    ],
  },
];

const PLANE = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M12 1.4 13.1 8.8 21.6 12.2 13.4 13.3 14.6 20.8 12 18.7 9.4 20.8 10.6 13.3 2.4 12.2 10.9 8.8Z"/></svg>`;
const STORE = "centro-ops-v1";
const VIEW_LAYERS = new Set<LayerId>([
  "aircraft", "ships", "satellites", "cameras", "alpr", "face", "density", "radars",
  "signals", "stops", "signs", "incidents", "waze", "firms", "air", "nypd", "mta", "scanners",
]);

type Detail = {
  kicker: string;
  title: string;
  rows: { label: string; value: string }[];
  note?: string;
  imageUrl?: string;
  links?: { href: string; label: string }[];
  lat?: number;
  lon?: number;
};
type Pin =
  | { kind: "aircraft"; id: string }
  | { kind: "ship"; id: string }
  | { kind: "sat"; id: number }
  | { kind: "static"; layer: LayerId; detail: Detail };
type State = {
  layers: Record<LayerId, boolean>;
  satGroups: { stations: boolean; starlink: boolean; military: boolean };
  mtaModes: { subway: boolean; lirr: boolean; mnr: boolean; bus: boolean };
  crimeMode: "points" | "heat";
  crimeDataset: "complaints" | "arrests";
  crimeLaw: "all" | "felony" | "misdemeanor" | "violation";
  crimeFrom: string;
  crimeTo: string;
  gibsOpacity: number;
  gibsId: string;
  track: number | null;
};
type Craft = {
  item: Aircraft;
  marker: L.Marker;
  trail: L.Polyline;
  history: L.LatLngExpression[];
  from: { lat: number; lon: number; heading: number; t: number };
  to: { lat: number; lon: number; heading: number };
};

const must = <T extends HTMLElement = HTMLElement>(id: string) => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Falta #${id}`);
  return node as T;
};
const el = (tag: string, className = "", text?: string) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};
const esc = (value: string) => value.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char] || char);
const localDay = (offset = 0) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
const num = (value: number | null | undefined, suffix = "") =>
  value == null || !Number.isFinite(value) ? "—" : `${Math.round(value).toLocaleString("es-ES")}${suffix}`;
const text = (value: string | number | null | undefined) => (value == null || value === "" ? "—" : String(value));
const clockOf = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleString("es", { hour12: false }) : "—");
const lawEs = (law: string) => ({ FELONY: "Delito mayor", MISDEMEANOR: "Delito menor", VIOLATION: "Infracción" })[law] || law || "—";
const agencyEs = (agency: string) => ({ subway: "Metro", lirr: "LIRR", mnr: "Metro-North", bus: "Bus" })[agency] || agency;

function defaultState(): State {
  return {
    layers: Object.fromEntries(LAYER_IDS.map((id) => [id, id === "aircraft"])) as Record<LayerId, boolean>,
    satGroups: { stations: true, starlink: false, military: false },
    mtaModes: { subway: true, lirr: true, mnr: true, bus: false },
    crimeMode: "points",
    crimeDataset: "complaints",
    crimeLaw: "all",
    crimeFrom: localDay(-120),
    crimeTo: localDay(0),
    gibsOpacity: 0.72,
    gibsId: "viirs",
    track: null,
  };
}
function loadState(): State {
  const state = defaultState();
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || "{}") as Partial<State>;
    for (const id of LAYER_IDS) if (typeof saved.layers?.[id] === "boolean") state.layers[id] = Boolean(saved.layers[id]);
    Object.assign(state.satGroups, saved.satGroups || {});
    Object.assign(state.mtaModes, saved.mtaModes || {});
    if (saved.crimeMode === "heat" || saved.crimeMode === "points") state.crimeMode = saved.crimeMode;
    if (saved.crimeDataset === "arrests" || saved.crimeDataset === "complaints") state.crimeDataset = saved.crimeDataset;
    if (saved.crimeLaw === "all" || saved.crimeLaw === "felony" || saved.crimeLaw === "misdemeanor" || saved.crimeLaw === "violation") state.crimeLaw = saved.crimeLaw;
    if (/^\d{4}-\d{2}-\d{2}$/.test(saved.crimeFrom || "") && /^\d{4}-\d{2}-\d{2}$/.test(saved.crimeTo || "")) {
      state.crimeFrom = saved.crimeFrom || state.crimeFrom;
      state.crimeTo = saved.crimeTo || state.crimeTo;
    }
    if (typeof saved.gibsOpacity === "number") state.gibsOpacity = saved.gibsOpacity;
    if (saved.gibsId) state.gibsId = saved.gibsId;
  } catch {
    /* keep defaults */
  }
  return state;
}

const state = loadState();
const tokens: Partial<Record<LayerId, number>> = {};
const viewKeys: Partial<Record<LayerId, string>> = {};
const notes = new Map<string, { text: string; at: number }>();
const groups = {} as Record<LayerId | "track", L.LayerGroup>;
const crafts = new Map<string, Craft>();
const restShips = new Map<string, Ship>();
const streamShips = new Map<string, Ship>();
const shipMarkers = new Map<string, L.Marker>();
const satById = new Map<number, Satellite>();
let pin: Pin | null = null;
let pinDetail: Detail | null = null;
let shownImage = "";
let imageTimer = 0;
let ring: L.CircleMarker | null = null;
let ais: WebSocket | null = null;
let searchMode: "place" | "flight" = "place";
let usingPointer = false;
let faceNearest: OsmPoint | null = null;
let scannerLinks: { message: string; directory: string; states: { name: string; km: number; url: string }[] } | null = null;
let densityPoints: { lat: number; lon: number }[] = [];
let crimePoints: CrimePoint[] = [];
let quakeCache: Quake[] = [];
let gibsCatalog: GibsLayer[] = [];
let gibsLayer: L.TileLayer | null = null;
let gibsUrl = "";
let rainLayer: L.TileLayer | null = null;
let rainHost = "";
let rainFrames: { path: string }[] = [];
let rainTimer = 0;
let rainIndex = 0;
let here: L.Circle | null = null;
let countAt = 0;

const map = L.map("map", { preferCanvas: true, zoomControl: false, worldCopyJump: true }).setView([40.71, -74], 11);
L.control.zoom({ position: "topright" }).addTo(map);
L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
  attribution: "Tiles © Esri — datos del mapa © OpenStreetMap",
  maxZoom: 18,
  maxNativeZoom: 16,
}).addTo(map);
const labels = map.createPane("labels");
labels.style.zIndex = "350";
labels.style.pointerEvents = "none";
L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", {
  pane: "labels",
  maxZoom: 18,
  maxNativeZoom: 16,
}).addTo(map);
const density = new ZoneOverlay().addTo(map);
density.setOnPick((zone) => {
  const level = zone.band === "baja" ? "Baja" : zone.band === "media" ? "Media" : "Alta";
  staticPin("density", {
    kicker: "Densidad de vigilancia",
    title: zone.name,
    note: "Cámaras públicas dentro de este límite.",
    rows: [
      { label: "Cámaras", value: zone.count.toLocaleString("es-ES") },
      { label: "Nivel", value: level },
      ...(zone.state ? [{ label: "Estado", value: zone.state }] : []),
    ],
  });
});
const crimeHeat = new DensityOverlay("crime").addTo(map);
for (const id of [...LAYER_IDS, "track" as const]) groups[id] = L.layerGroup().addTo(map);

function save() {
  const { track: _track, ...rest } = state;
  localStorage.setItem(STORE, JSON.stringify(rest));
}
function note(id: string, message: string) {
  const clean = message.trim();
  if (!clean) notes.delete(id);
  else notes.set(id, { text: clean, at: Date.now() });
  const top = [...notes.values()].sort((a, b) => b.at - a.at).slice(0, 2);
  must("notice").textContent = top.map((item) => item.text).join(" · ");
}
function setCount(id: LayerId, value: string) {
  const node = document.querySelector<HTMLElement>(`[data-count="${id}"]`);
  if (node) node.textContent = value;
}
function bboxQuery() {
  const bounds = map.getBounds();
  return [bounds.getSouth(), bounds.getWest(), bounds.getNorth(), bounds.getEast()].map((n) => n.toFixed(5)).join(",");
}
function viewKey(id: LayerId) {
  const fine = id === "signals" || id === "stops" || id === "signs" || id === "nypd";
  const step = fine ? 0.01 : 0.08;
  const bounds = map.getBounds();
  const q = (n: number) => Math.round(n / step);
  return `${map.getZoom()}:${q(bounds.getSouth())}:${q(bounds.getWest())}:${q(bounds.getNorth())}:${q(bounds.getEast())}`;
}
function alive(id: LayerId, token: number) {
  return state.layers[id] && tokens[id] === token;
}
function lerpLon(a: number, b: number, t: number) {
  let delta = b - a;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  let next = a + delta * t;
  if (next > 180) next -= 360;
  if (next < -180) next += 360;
  return next;
}
function lerpAngle(a: number, b: number, t: number) {
  const delta = ((b - a + 540) % 360) - 180;
  return (a + delta * t + 360) % 360;
}
function craftIcon(item: Aircraft, heading = item.heading ?? 0) {
  return L.divIcon({
    className: "leaflet-div-icon pin",
    html: `<div class="craft ${item.onGround ? "ground" : ""}"><span class="rot" style="transform:rotate(${heading}deg)">${PLANE}</span></div>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
}
function shipIcon(heading: number | null) {
  return L.divIcon({
    className: "leaflet-div-icon pin",
    html: `<div class="craft"><span class="rot" style="transform:rotate(${heading ?? 0}deg);color:#7ecbff"><svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M12 2 20 20H4Z"/></svg></span></div>`,
    iconSize: [18, 18],
    iconAnchor: [9, 9],
  });
}
function dot(lat: number, lon: number, style: L.CircleMarkerOptions, onClick: () => void) {
  const marker = L.circleMarker([lat, lon], { weight: 1, fillOpacity: 0.85, radius: 5, ...style });
  marker.on("click", onClick);
  return marker;
}
function moveRing(lat: number, lon: number) {
  if (!ring) {
    ring = L.circleMarker([lat, lon], { radius: 14, color: "#3ee0c5", weight: 1, fillOpacity: 0, interactive: false });
    ring.addTo(map);
  } else ring.setLatLng([lat, lon]);
}
function hideRing() {
  ring?.remove();
  ring = null;
}
function staticPin(layer: LayerId, detail: Detail) {
  pin = { kind: "static", layer, detail };
  paintSheet();
}

function aircraftDetail(item: Aircraft): Detail {
  return {
    kicker: item.onGround ? "En tierra" : "En vuelo",
    title: item.callsign || item.registration || item.id.toUpperCase(),
    lat: item.lat,
    lon: item.lon,
    rows: [
      { label: "Indicativo", value: text(item.callsign) },
      { label: "ICAO24", value: item.id.toUpperCase() },
      { label: "País", value: text(item.country) },
      { label: "Matrícula", value: text(item.registration) },
      { label: "Tipo", value: text(item.type) },
      { label: "Operador", value: text(item.operator) },
      { label: "Altitud", value: item.onGround ? "en tierra" : num(item.altFt, " ft") },
      { label: "Velocidad", value: num(item.speedKt, " kt") },
      { label: "Rumbo", value: item.heading == null ? "—" : `${Math.round(item.heading)}°` },
      { label: "Variómetro", value: num(item.vertFpm, " ft/min") },
      { label: "Squawk", value: text(item.squawk) },
    ],
  };
}
function shipDetail(item: Ship): Detail {
  return {
    kicker: item.source || "AIS",
    title: item.name || `MMSI ${item.mmsi}`,
    lat: item.lat,
    lon: item.lon,
    rows: [
      { label: "Nombre", value: text(item.name) },
      { label: "MMSI", value: item.mmsi },
      { label: "Tipo", value: text(item.typeLabel) },
      { label: "Velocidad", value: item.speed == null ? "—" : `${item.speed} kn` },
      { label: "Rumbo", value: item.course == null ? "—" : `${Math.round(item.course)}°` },
      { label: "Proa", value: item.heading == null ? "—" : `${Math.round(item.heading)}°` },
      { label: "Destino", value: text(item.destination) },
      { label: "Estado", value: text(item.navLabel) },
    ],
  };
}
function satDetail(item: Satellite): Detail {
  const group = item.group === "military" ? "Military, catálogo público de CelesTrak" : item.group === "starlink" ? "Starlink" : "Estación";
  return {
    kicker: group,
    title: item.norad === 25544 ? "ISS" : item.name,
    lat: item.lat,
    lon: item.lon,
    note: item.group === "military" ? "Es el grupo público «military» de CelesTrak, no una lista clasificada." : "Traza de ±45 min respecto de ahora.",
    rows: [
      { label: "NORAD", value: String(item.norad) },
      { label: "Altitud", value: num(item.altKm, " km") },
      { label: "Velocidad", value: item.speedKmS == null ? "—" : `${item.speedKmS} km/s` },
      { label: "Época TLE", value: text(item.epoch) },
      { label: "Posición", value: `${item.lat.toFixed(2)}, ${item.lon.toFixed(2)}` },
    ],
  };
}

function resolvePin(): Detail | null {
  if (!pin) return null;
  if (pin.kind === "static") return pin.detail;
  if (pin.kind === "aircraft") return crafts.get(pin.id) ? aircraftDetail(crafts.get(pin.id)!.item) : pinDetail;
  if (pin.kind === "ship") {
    const ship = streamShips.get(pin.id) || restShips.get(pin.id);
    return ship ? shipDetail(ship) : pinDetail;
  }
  const sat = satById.get(pin.id);
  return sat ? satDetail(sat) : pinDetail;
}
function bindImage(url?: string) {
  const slot = document.getElementById("shot");
  if (!slot) return;
  if (!url) {
    window.clearInterval(imageTimer);
    shownImage = "";
    slot.replaceChildren();
    return;
  }
  if (shownImage === url && slot.querySelector("img")) return;
  shownImage = url;
  window.clearInterval(imageTimer);
  const img = document.createElement("img");
  img.alt = "Instantánea de la cámara";
  const paint = () => {
    img.src = `${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`;
  };
  img.addEventListener("error", () => {
    img.alt = "La imagen no cargó";
  });
  paint();
  slot.replaceChildren(img);
  imageTimer = window.setInterval(paint, 5000);
}
function paintSheet() {
  const detail = resolvePin();
  if (!detail) {
    closeSheet();
    return;
  }
  pinDetail = detail;
  must("sheet").hidden = false;
  must("sheet-kicker").textContent = detail.kicker;
  must("sheet-title").textContent = detail.title;
  const body = must("sheet-body");
  body.replaceChildren();
  if (detail.note) body.append(el("p", "sheet-note", detail.note));
  const shot = el("div", "shot");
  shot.id = "shot";
  body.append(shot);
  const list = document.createElement("dl");
  for (const row of detail.rows) list.append(el("dt", "", row.label), el("dd", "", row.value));
  body.append(list);
  for (const link of detail.links || []) {
    const anchor = el("a", "out", link.label) as HTMLAnchorElement;
    anchor.href = link.href;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    body.append(anchor);
  }
  bindImage(detail.imageUrl);
  if (detail.lat != null && detail.lon != null) moveRing(detail.lat, detail.lon);
  else hideRing();
}
function closeSheet() {
  pin = null;
  pinDetail = null;
  shownImage = "";
  window.clearInterval(imageTimer);
  must("sheet").hidden = true;
  hideRing();
}
function pinMatches(layer: LayerId) {
  if (!pin) return false;
  if (pin.kind === "aircraft") return layer === "aircraft";
  if (pin.kind === "ship") return layer === "ships";
  if (pin.kind === "sat") return layer === "satellites";
  return pin.layer === layer;
}

function syncAircraft(list: Aircraft[]) {
  const now = performance.now();
  const seen = new Set<string>();
  for (const item of list) {
    seen.add(item.id);
    const existing = crafts.get(item.id);
    if (!existing) {
      const marker = L.marker([item.lat, item.lon], { icon: craftIcon(item), zIndexOffset: item.onGround ? 0 : 300 });
      marker.on("click", () => {
        pin = { kind: "aircraft", id: item.id };
        paintSheet();
      });
      marker.addTo(groups.aircraft);
      const trail = L.polyline([[item.lat, item.lon]], { color: "#8ef6de", weight: 1, opacity: 0.45, interactive: false });
      trail.addTo(groups.aircraft);
      crafts.set(item.id, {
        item,
        marker,
        trail,
        history: [[item.lat, item.lon]],
        from: { lat: item.lat, lon: item.lon, heading: item.heading ?? 0, t: now - 12000 },
        to: { lat: item.lat, lon: item.lon, heading: item.heading ?? 0 },
      });
    } else {
      const pos = existing.marker.getLatLng();
      existing.from = { lat: pos.lat, lon: pos.lng, heading: existing.to.heading, t: now };
      existing.to = { lat: item.lat, lon: item.lon, heading: item.heading ?? existing.to.heading };
      existing.item = item;
      existing.history.push([item.lat, item.lon]);
      if (existing.history.length > 8) existing.history.shift();
      existing.trail.setLatLngs(existing.history);
      existing.marker.getElement()?.querySelector(".craft")?.classList.toggle("ground", item.onGround);
    }
  }
  for (const [id, craft] of crafts) {
    if (seen.has(id)) continue;
    craft.marker.remove();
    craft.trail.remove();
    crafts.delete(id);
  }
}
function renderShips() {
  const merged = new Map<string, Ship>();
  for (const ship of restShips.values()) merged.set(ship.id, ship);
  for (const ship of streamShips.values()) merged.set(ship.id, ship);
  let list = [...merged.values()].filter((ship) => map.getBounds().pad(0.2).contains([ship.lat, ship.lon]));
  if (list.length > 800) {
    const center = map.getCenter();
    list.sort((a, b) => (a.lat - center.lat) ** 2 + (a.lon - center.lng) ** 2 - ((b.lat - center.lat) ** 2 + (b.lon - center.lng) ** 2));
    list = list.slice(0, 800);
    note("ships", "Hay muchos barcos: se muestran los 800 más cercanos al centro.");
  }
  const seen = new Set<string>();
  for (const ship of list) {
    seen.add(ship.id);
    const heading = ship.heading ?? ship.course;
    let marker = shipMarkers.get(ship.id);
    if (!marker) {
      marker = L.marker([ship.lat, ship.lon], { icon: shipIcon(heading) });
      marker.on("click", () => {
        pin = { kind: "ship", id: ship.id };
        paintSheet();
      });
      marker.addTo(groups.ships);
      shipMarkers.set(ship.id, marker);
    } else {
      marker.setLatLng([ship.lat, ship.lon]);
      marker.getElement()?.querySelector<HTMLElement>(".rot")?.style.setProperty("transform", `rotate(${heading ?? 0}deg)`);
    }
  }
  for (const [id, marker] of shipMarkers) {
    if (seen.has(id)) continue;
    marker.remove();
    shipMarkers.delete(id);
  }
  setCount("ships", String(list.length));
  if (pin?.kind === "ship") paintSheet();
}
function connectAis() {
  if (ais && (ais.readyState === WebSocket.OPEN || ais.readyState === WebSocket.CONNECTING)) {
    sendAis();
    return;
  }
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const socket = new WebSocket(`${proto}://${location.host}/api/ais/stream`);
  ais = socket;
  socket.addEventListener("open", sendAis);
  socket.addEventListener("message", (event) => {
    let message: { type?: string; message?: string; ship?: Ship; ships?: Ship[]; mmsi?: string };
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (message.type === "error") {
      note("ships", message.message || "AIS no disponible");
      return;
    }
    if (message.type === "snapshot") {
      streamShips.clear();
      for (const ship of message.ships || []) streamShips.set(ship.id, ship);
    } else if (message.type === "upsert" && message.ship) streamShips.set(message.ship.id, message.ship);
    else if (message.type === "remove" && message.mmsi) streamShips.delete(message.mmsi);
    if (state.layers.ships) renderShips();
  });
  socket.addEventListener("close", () => {
    if (ais === socket && state.layers.ships) window.setTimeout(connectAis, 4000);
  });
}
function sendAis() {
  if (!ais || ais.readyState !== WebSocket.OPEN) return;
  const bounds = map.getBounds();
  ais.send(JSON.stringify({ type: "bbox", bbox: [bounds.getSouth(), bounds.getWest(), bounds.getNorth(), bounds.getEast()] }));
}
function closeAis() {
  const socket = ais;
  ais = null;
  socket?.close();
}

function paintDots(id: LayerId, points: OsmPoint[], color: string, kicker: string, rows: (point: OsmPoint) => Detail["rows"]) {
  groups[id].clearLayers();
  for (const point of points) {
    groups[id].addLayer(dot(point.lat, point.lon, { color, fillColor: color }, () => {
      staticPin(id, { kicker, title: point.name || point.sign || point.tag || kicker, lat: point.lat, lon: point.lon, rows: rows(point) });
    }));
  }
  setCount(id, String(points.length));
}
function drawQuakes() {
  groups.quakes.clearLayers();
  const bounds = map.getBounds().pad(0.15);
  let shown = 0;
  for (const quake of quakeCache) {
    if (!bounds.contains([quake.lat, quake.lon])) continue;
    shown += 1;
    const mag = quake.mag ?? 0;
    const color = mag >= 5 ? "#ff4d6a" : mag >= 4 ? "#ffb020" : "#ffe08a";
    groups.quakes.addLayer(dot(quake.lat, quake.lon, { color, fillColor: color, radius: 4 + mag }, () => {
      staticPin("quakes", {
        kicker: quake.tsunami ? "Sismo con aviso de tsunami" : "Sismo USGS",
        title: quake.place || "Sismo",
        lat: quake.lat,
        lon: quake.lon,
        rows: [
          { label: "Magnitud", value: quake.mag == null ? "—" : quake.mag.toFixed(1) },
          { label: "Profundidad", value: num(quake.depthKm, " km") },
          { label: "Hora", value: clockOf(quake.time) },
        ],
        links: quake.url ? [{ href: quake.url, label: "Ficha en el USGS" }] : [],
      });
    }));
  }
  setCount("quakes", String(shown));
}
function drawCrime() {
  groups.nypd.clearLayers();
  if (state.crimeMode === "heat") {
    crimeHeat.setData(crimePoints, "heat", map.getZoom());
    setCount("nypd", String(crimePoints.length));
    paintLegend();
    return;
  }
  crimeHeat.setData([], "heat", map.getZoom());
  if (crimePoints.length > 160 && map.getZoom() < 15) {
    const cell = map.getZoom() >= 13 ? 0.01 : 0.02;
    const bins = new Map<string, { lat: number; lon: number; count: number }>();
    for (const point of crimePoints) {
      const key = `${Math.floor(point.lat / cell)}:${Math.floor(point.lon / cell)}`;
      const hit = bins.get(key);
      if (hit) hit.count += 1;
      else bins.set(key, { lat: Math.floor(point.lat / cell) * cell + cell / 2, lon: Math.floor(point.lon / cell) * cell + cell / 2, count: 1 });
    }
    for (const bin of bins.values()) {
      const marker = L.circleMarker([bin.lat, bin.lon], {
        radius: Math.min(22, 6 + Math.sqrt(bin.count)),
        color: "#ffb020",
        fillColor: "#ff7a2e",
        fillOpacity: 0.45,
        weight: 1,
      });
      marker.bindTooltip(String(bin.count), { permanent: true, direction: "center", className: "count" });
      marker.on("click", () => map.setView([bin.lat, bin.lon], Math.min(16, map.getZoom() + 2)));
      groups.nypd.addLayer(marker);
    }
  } else {
    for (const point of crimePoints) {
      const color = point.kind === "arrest" ? "#c084fc" : "#ff8a4c";
      groups.nypd.addLayer(dot(point.lat, point.lon, { color, fillColor: color, radius: 4 }, () => {
        staticPin("nypd", {
          kicker: point.kind === "arrest" ? "Arresto" : "Denuncia",
          title: point.offense || "Registro NYPD",
          lat: point.lat,
          lon: point.lon,
          note: "Sin edad, sexo ni raza. Esos campos no salen de esta aplicación.",
          rows: [
            { label: "Fecha", value: `${point.date} ${point.time}`.trim() },
            { label: "Categoría", value: lawEs(point.law) },
            { label: "Distrito", value: text(point.borough) },
            { label: "Lugar", value: text(point.place) },
          ],
        });
      }));
    }
  }
  setCount("nypd", String(crimePoints.length));
  paintLegend();
}
function paintLegend() {
  const legend = must("legend");
  const watch = state.layers.density && densityPoints.length > 0;
  const crime = state.layers.nypd && state.crimeMode === "heat" && crimePoints.length > 0;
  if (!watch && !crime) {
    legend.hidden = true;
    return;
  }
  legend.hidden = false;
  legend.replaceChildren(el("strong", "", watch ? "Vigilancia" : "NYPD"));
  const stops = legendStops(map.getZoom());
  const rows = watch
    ? ([
        ["baja", `Baja ≤ ${DENSITY_PER_KM.baja}/km²`],
        ["media", `Media ≤ ${DENSITY_PER_KM.media}/km²`],
        ["alta", "Alta"],
      ] as const)
    : ([
        ["baja", `Baja ≤ ${stops.baja}`],
        ["media", `Media ≤ ${stops.media}`],
        ["alta", "Alta"],
      ] as const);
  for (const [band, label] of rows) {
    const row = el("div", "lg");
    row.append(el("i", `sw ${band}`), document.createTextNode(label));
    legend.append(row);
  }
  if (watch) legend.append(el("p", "", "Toca un distrito o condado para ver su nombre."));
}
function applyGibs() {
  const chosen = gibsCatalog.find((layer) => layer.id === state.gibsId) || gibsCatalog[0];
  if (!chosen || !state.layers.gibs) return;
  if (gibsUrl === chosen.template && gibsLayer) {
    gibsLayer.setOpacity(state.gibsOpacity);
    return;
  }
  gibsLayer?.remove();
  gibsUrl = chosen.template;
  gibsLayer = L.tileLayer(chosen.template, {
    opacity: state.gibsOpacity,
    maxNativeZoom: chosen.maxZoom,
    maxZoom: 19,
    attribution: chosen.attribution,
  }).addTo(map);
  setCount("gibs", chosen.when.slice(5, 16));
}
function fillGibsSelect() {
  const select = document.querySelector<HTMLSelectElement>("#gibs-pick");
  if (!select) return;
  const current = select.value;
  select.replaceChildren();
  for (const layer of gibsCatalog) {
    const option = document.createElement("option");
    option.value = layer.id;
    option.textContent = `${layer.title} · ${layer.when}`;
    select.append(option);
  }
  select.value = gibsCatalog.some((layer) => layer.id === state.gibsId) ? state.gibsId : gibsCatalog[0]?.id || current;
  state.gibsId = select.value || state.gibsId;
}
function showRain(index: number) {
  const frame = rainFrames[index];
  if (!frame) return;
  const url = `${rainHost.replace(/\/$/, "")}${frame.path}/256/{z}/{x}/{y}/2/1_1.png`;
  if (!rainLayer) rainLayer = L.tileLayer(url, { opacity: 0.55, maxZoom: 12, attribution: "RainViewer" }).addTo(map);
  else rainLayer.setUrl(url);
}
function playRain() {
  window.clearInterval(rainTimer);
  if (!state.layers.rain || !rainFrames.length) return;
  showRain(rainIndex % rainFrames.length);
  rainTimer = window.setInterval(() => {
    if (!state.layers.rain) return;
    rainIndex = (rainIndex + 1) % rainFrames.length;
    showRain(rainIndex);
  }, 800);
}
function drawTrack(segments: number[][][]) {
  groups.track.clearLayers();
  for (const segment of segments) {
    if (segment.length < 2) continue;
    groups.track.addLayer(L.polyline(segment as L.LatLngExpression[], { color: "#ffe14a", weight: 1.4, opacity: 0.85, dashArray: "4 6", interactive: false }));
  }
}

const loaders: Record<LayerId, (token: number) => Promise<void>> = {
  async aircraft(token) {
    const data = await apiGet<{ sourceLabel: string; message: string; updated: number; aircraft: Aircraft[] }>(`/api/aircraft?bbox=${bboxQuery()}`);
    if (!alive("aircraft", token)) return;
    note("aircraft", data.message);
    syncAircraft(data.aircraft);
    const row = document.querySelector<HTMLElement>('[data-layer-row="aircraft"]');
    if (row) row.title = `${data.sourceLabel} · ${new Date(data.updated).toLocaleTimeString("es", { hour12: false })}`;
    if (pin?.kind === "aircraft") paintSheet();
  },
  async ships(token) {
    const data = await apiGet<{ message: string; ships: Ship[] }>(`/api/ships?bbox=${bboxQuery()}`);
    if (!alive("ships", token)) return;
    restShips.clear();
    for (const ship of data.ships) restShips.set(ship.id, ship);
    note("ships", data.message);
    renderShips();
  },
  async satellites(token) {
    const groupsOn = (Object.entries(state.satGroups) as [string, boolean][]).filter(([, on]) => on).map(([name]) => name);
    const track = state.track ? `&track=${state.track}` : "";
    const data = await apiGet<{ message: string; track: { segments: number[][][] } | null; groups: Record<string, { satellites: Satellite[]; shown: number; total: number }> }>(
      `/api/satellites?groups=${groupsOn.join(",")}&bbox=${bboxQuery()}${track}`,
    );
    if (!alive("satellites", token)) return;
    note("satellites", data.message);
    groups.satellites.clearLayers();
    satById.clear();
    let shown = 0;
    for (const bucket of Object.values(data.groups || {})) {
      for (const sat of bucket.satellites) {
        satById.set(sat.norad, sat);
        shown += 1;
        if (sat.group === "starlink") {
          const marker = dot(sat.lat, sat.lon, { radius: 2.5, color: "#9aa7ff", fillColor: "#9aa7ff", weight: 0 }, () => selectSat(sat.norad));
          groups.satellites.addLayer(marker);
        } else {
          const marker = L.marker([sat.lat, sat.lon], { icon: L.divIcon({
            className: "leaflet-div-icon pin",
            html: `<div class="sat ${sat.group === "military" ? "mil" : "station"} ${state.track === sat.norad ? "sel" : ""}">${sat.norad === 25544 ? "ISS" : ""}</div>`,
            iconSize: [22, 22],
            iconAnchor: [11, 11],
          }) });
          marker.on("click", () => selectSat(sat.norad));
          groups.satellites.addLayer(marker);
        }
      }
    }
    drawTrack(data.track?.segments || []);
    setCount("satellites", String(shown));
    if (pin?.kind === "sat") paintSheet();
  },
  async cameras(token) {
    const data = await apiGet<{ message: string; cameras: Camera[] }>(`/api/cameras?bbox=${bboxQuery()}&zoom=${map.getZoom()}`);
    if (!alive("cameras", token)) return;
    note("cameras", data.message);
    groups.cameras.clearLayers();
    for (const camera of data.cameras) {
      const color = camera.online ? "#3ee0c5" : "#66788a";
      groups.cameras.addLayer(dot(camera.lat, camera.lon, { color, fillColor: color, radius: 5 }, () => {
        staticPin("cameras", {
          kicker: camera.providerName,
          title: camera.name,
          lat: camera.lat,
          lon: camera.lon,
          imageUrl: camera.imageUrl,
          note: camera.online ? "La instantánea se refresca cada 5 s." : "La cámara figura fuera de servicio.",
          rows: [{ label: "Zona", value: text(camera.area) }, { label: "Estado", value: camera.online ? "en línea" : "fuera de servicio" }],
        });
      }));
    }
    setCount("cameras", String(data.cameras.length));
  },
  async alpr(token) {
    const data = await apiGet<{ message: string; points: OsmPoint[] }>(`/api/osm?kind=alpr&bbox=${bboxQuery()}&zoom=${map.getZoom()}`);
    if (!alive("alpr", token)) return;
    note("alpr", data.message || "Solo el poste. No se leen matrículas.");
    paintDots("alpr", data.points, "#ffb020", "Lector de matrículas", (point) => [
      { label: "Etiqueta", value: text(point.type) },
      { label: "Nombre", value: text(point.name) },
    ]);
  },
  async face(token) {
    const data = await apiGet<{ message: string; points: OsmPoint[]; nearest: OsmPoint | null }>(`/api/osm?kind=face&bbox=${bboxQuery()}&zoom=${map.getZoom()}`);
    if (!alive("face", token)) return;
    note("face", data.message);
    paintDots("face", data.points, "#ff4d9a", "Etiqueta facial", (point) => [
      { label: "Etiqueta", value: text(point.tag) },
      { label: "Nombre", value: text(point.name) },
    ]);
    faceNearest = data.points.length ? null : data.nearest;
    paintFaceJump();
  },
  async density(token) {
    const zoom = map.getZoom();
    const box = bboxQuery();
    const [surv, cams, speed, districts] = await Promise.all([
      apiGet<{ points: OsmPoint[]; message: string }>(`/api/osm?kind=surveillance&bbox=${box}&zoom=${zoom}`).catch(() => ({ points: [], message: "OSM no respondió." })),
      apiGet<{ cameras: Camera[]; message: string }>(`/api/cameras?bbox=${box}&zoom=${zoom}`).catch(() => ({ cameras: [], message: "" })),
      apiGet<{ points: OsmPoint[]; message: string }>(`/api/osm?kind=speed&bbox=${box}&zoom=${zoom}`).catch(() => ({ points: [], message: "" })),
      apiGet<{ features: DistrictShape[]; message: string }>(`/api/districts?bbox=${box}&zoom=${zoom}`).catch(() => ({ features: [], message: "No se pudieron cargar los distritos." })),
    ]);
    if (!alive("density", token)) return;
    densityPoints = [...surv.points, ...cams.cameras, ...speed.points].map((point) => ({ lat: point.lat, lon: point.lon }));
    density.setData(densityPoints, districts.features || []);
    setCount("density", String(densityPoints.length));
    const empty = densityPoints.length ? "" : surv.message || cams.message || "Acerca el mapa para calcular la densidad.";
    note("density", districts.message || empty);
    paintLegend();
  },
  async radars(token) {
    const data = await apiGet<{ message: string; points: OsmPoint[] }>(`/api/osm?kind=speed&bbox=${bboxQuery()}&zoom=${map.getZoom()}`);
    if (!alive("radars", token)) return;
    note("radars", data.message);
    groups.radars.clearLayers();
    for (const point of data.points) {
      const color = point.kind === "red" ? "#ff2d55" : "#ff5a36";
      groups.radars.addLayer(dot(point.lat, point.lon, { color, fillColor: color }, () => {
        staticPin("radars", {
          kicker: point.kind === "red" ? "Semáforo en rojo" : "Radar de velocidad",
          title: point.name || "Cámara de tráfico",
          lat: point.lat,
          lon: point.lon,
          note: "Ubicación publicada en OSM. No se usan datasets de multas ni matrículas.",
          rows: [{ label: "Tipo", value: point.kind === "red" ? "semáforo" : "velocidad" }],
        });
      }));
    }
    setCount("radars", String(data.points.length));
  },
  async signals(token) { await loadPlain("signals", token, "Semáforo", "#c8f54a"); },
  async stops(token) { await loadPlain("stops", token, "Stop", "#ff5d73"); },
  async signs(token) { await loadPlain("signs", token, "Señal", "#d0d6de"); },
  async incidents(token) {
    const data = await apiGet<{ message: string; events: Incident[] }>(`/api/incidents?bbox=${bboxQuery()}`);
    if (!alive("incidents", token)) return;
    note("incidents", data.message);
    groups.incidents.clearLayers();
    for (const event of data.events) {
      const open = () => staticPin("incidents", {
        kicker: event.kind === "511" ? "511NY" : event.kind === "cruce" ? "Cruce cerrado" : "Tramo cerrado",
        title: event.title,
        lat: event.lat ?? undefined,
        lon: event.lon ?? undefined,
        rows: [
          { label: "Motivo", value: text(event.purpose) },
          { label: "Zona", value: text(event.borough) },
          { label: "Desde", value: text(event.start) },
          { label: "Hasta", value: text(event.end) },
        ],
      });
      for (const path of event.paths || []) {
        if (Array.isArray(path[0]) && path.length >= 2) {
          const line = L.polyline(path as L.LatLngExpression[], { color: "#ffb020", weight: 3, opacity: 0.85 });
          line.on("click", open);
          groups.incidents.addLayer(line);
        }
      }
      if (event.lat != null && event.lon != null) groups.incidents.addLayer(dot(event.lat, event.lon, { color: "#ffb020", fillColor: "#ffb020", radius: 4 }, open));
    }
    setCount("incidents", String(data.events.length));
  },
  async waze(token) {
    const data = await apiGet<{ message: string; alerts: { id: string; lat: number; lon: number; type: string; subtype: string; street: string; description: string }[]; jams: { street: string; speed: number | null; line: [number, number][] }[] }>(`/api/waze?bbox=${bboxQuery()}`);
    if (!alive("waze", token)) return;
    note("waze", data.message);
    groups.waze.clearLayers();
    for (const alert of data.alerts) {
      groups.waze.addLayer(dot(alert.lat, alert.lon, { color: "#c084fc", fillColor: "#c084fc" }, () => {
        staticPin("waze", {
          kicker: "Waze",
          title: alert.subtype || alert.type,
          lat: alert.lat,
          lon: alert.lon,
          rows: [{ label: "Calle", value: text(alert.street) }, { label: "Detalle", value: text(alert.description) }],
        });
      }));
    }
    for (const jam of data.jams) {
      groups.waze.addLayer(L.polyline(jam.line, { color: "#ff5d73", weight: 3, opacity: 0.8 }));
    }
    setCount("waze", String(data.alerts.length + data.jams.length));
  },
  async gibs(token) {
    const data = await apiGet<{ message: string; layers: GibsLayer[] }>("/api/gibs");
    if (!alive("gibs", token)) return;
    note("gibs", data.message);
    gibsCatalog = data.layers;
    fillGibsSelect();
    applyGibs();
  },
  async firms(token) {
    const data = await apiGet<{ message: string; points: Hotspot[] }>(`/api/firms?bbox=${bboxQuery()}`);
    if (!alive("firms", token)) return;
    note("firms", data.message);
    groups.firms.clearLayers();
    for (const point of data.points) {
      groups.firms.addLayer(dot(point.lat, point.lon, { color: "#ff6a00", fillColor: "#ff6a00", radius: 4 }, () => {
        staticPin("firms", {
          kicker: "Foco térmico",
          title: point.satellite || "VIIRS",
          lat: point.lat,
          lon: point.lon,
          rows: [
            { label: "Fecha", value: `${point.date} ${point.time}`.trim() },
            { label: "Confianza", value: text(point.confidence) },
            { label: "FRP", value: text(point.frp) },
            { label: "Día/noche", value: text(point.daynight) },
          ],
        });
      }));
    }
    setCount("firms", String(data.points.length));
  },
  async rain(token) {
    const data = await apiGet<{ host: string; frames: { path: string }[] }>("/api/radar");
    if (!alive("rain", token)) return;
    rainHost = data.host;
    rainFrames = data.frames;
    setCount("rain", String(data.frames.length));
    if (!data.frames.length) note("rain", "RainViewer no tiene fotogramas ahora.");
    else note("rain", "");
    playRain();
  },
  async quakes(token) {
    const data = await apiGet<{ quakes: Quake[] }>("/api/quakes");
    if (!alive("quakes", token)) return;
    quakeCache = data.quakes;
    drawQuakes();
  },
  async air(token) {
    const data = await apiGet<{ message: string; source: string; points: AirPoint[] }>(`/api/air?bbox=${bboxQuery()}`);
    if (!alive("air", token)) return;
    note("air", data.message);
    groups.air.clearLayers();
    for (const point of data.points) {
      const aqi = point.aqi ?? (point.pm25 == null ? null : point.pm25 * 4);
      const color = aqi == null ? "#9bb" : aqi <= 50 ? "#3ee0a0" : aqi <= 100 ? "#ffe14a" : aqi <= 150 ? "#ffb020" : "#ff5d73";
      const marker = L.marker([point.lat, point.lon], {
        icon: L.divIcon({
          className: "leaflet-div-icon pin",
          html: `<div class="pill" style="border-color:${color};color:${color}">${point.aqi ?? "·"}</div>`,
          iconSize: [36, 18],
          iconAnchor: [18, 9],
        }),
      });
      marker.on("click", () => staticPin("air", {
        kicker: point.source,
        title: point.name || "Aire",
        lat: point.lat,
        lon: point.lon,
        rows: [
          { label: "AQI EE.UU.", value: point.aqi == null ? "—" : `${Math.round(point.aqi)} (${aqi == null ? "" : aqi <= 50 ? "buena" : aqi <= 100 ? "moderada" : aqi <= 150 ? "sensible" : "insalubre"})` },
          { label: "PM2.5", value: point.pm25 == null ? "—" : `${point.pm25}` },
          { label: "PM10", value: point.pm10 == null ? "—" : `${point.pm10}` },
          { label: "NO₂", value: point.no2 == null ? "—" : `${point.no2}` },
          { label: "Ozono", value: point.o3 == null ? "—" : `${point.o3}` },
          { label: "Hora", value: text(point.time) },
        ],
      }));
      groups.air.addLayer(marker);
    }
    setCount("air", String(data.points.length));
  },
  async nypd(token) {
    const data = await apiGet<{ message: string; points: CrimePoint[] }>(
      `/api/crime?bbox=${bboxQuery()}&zoom=${map.getZoom()}&from=${state.crimeFrom}&to=${state.crimeTo}&dataset=${state.crimeDataset}&law=${state.crimeLaw}`,
    );
    if (!alive("nypd", token)) return;
    note("nypd", data.message);
    crimePoints = data.points;
    drawCrime();
  },
  async mta(token) {
    const modes = (Object.entries(state.mtaModes) as [string, boolean][]).filter(([, on]) => on).map(([name]) => name);
    const data = await apiGet<{ message: string; vehicles: Transit[] }>(`/api/mta?bbox=${bboxQuery()}&modes=${modes.join(",")}`);
    if (!alive("mta", token)) return;
    note("mta", data.message);
    groups.mta.clearLayers();
    for (const vehicle of data.vehicles) {
      const marker = L.marker([vehicle.lat, vehicle.lon], {
        icon: L.divIcon({
          className: "leaflet-div-icon pin",
          html: `<div class="pill ${esc(vehicle.agency)} ${vehicle.approximate ? "approx" : ""}">${esc((vehicle.route || "?").slice(0, 6))}</div>`,
          iconSize: [42, 18],
          iconAnchor: [21, 9],
        }),
      });
      marker.on("click", () => staticPin("mta", {
        kicker: agencyEs(vehicle.agency),
        title: vehicle.route || agencyEs(vehicle.agency),
        lat: vehicle.lat,
        lon: vehicle.lon,
        note: vehicle.note,
        rows: [
          { label: "Destino", value: text(vehicle.destination) },
          { label: "Parada", value: text(vehicle.stopName) },
          { label: "Posición", value: vehicle.approximate ? "aproximada" : "GPS del feed" },
        ],
      }));
      groups.mta.addLayer(marker);
    }
    setCount("mta", String(data.vehicles.length));
  },
  async scanners(token) {
    const center = map.getCenter();
    const data = await apiGet<{ message: string; directory: string; states: { name: string; km: number; url: string }[] }>(`/api/scanners?lat=${center.lat}&lon=${center.lng}`);
    if (!alive("scanners", token)) return;
    note("scanners", data.message);
    setCount("scanners", String(data.states.length));
    scannerLinks = data;
    paintScanners();
  },
};

function paintFaceJump() {
  const slot = document.getElementById("face-jump");
  if (!slot) return;
  slot.replaceChildren();
  const nearest = faceNearest;
  if (!nearest) return;
  const button = el("button", "", `Ir al más cercano (${nearest.km ?? "?"} km)`) as HTMLButtonElement;
  button.type = "button";
  button.addEventListener("click", () => map.setView([nearest.lat, nearest.lon], 16));
  slot.append(button);
}

function paintScanners() {
  const slot = document.getElementById("scanner-links");
  const data = scannerLinks;
  if (!slot || !data) return;
  slot.replaceChildren();
  for (const item of data.states) {
    const anchor = el("a", "", `${item.name} · ${item.km} km`) as HTMLAnchorElement;
    anchor.href = item.url;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    slot.append(anchor);
  }
  const all = el("a", "", "Directorio Broadcastify") as HTMLAnchorElement;
  all.href = data.directory;
  all.target = "_blank";
  all.rel = "noopener noreferrer";
  slot.append(all);
}

async function loadPlain(id: "signals" | "stops" | "signs", token: number, kicker: string, color: string) {
  const kind = id === "signals" ? "signals" : id === "stops" ? "stops" : "signs";
  const data = await apiGet<{ message: string; points: OsmPoint[] }>(`/api/osm?kind=${kind}&bbox=${bboxQuery()}&zoom=${map.getZoom()}`);
  if (!alive(id, token)) return;
  note(id, data.message);
  paintDots(id, data.points, color, kicker, (point) => [{ label: "Señal", value: text(point.sign || kicker) }]);
}
function selectSat(norad: number) {
  state.track = norad;
  pin = { kind: "sat", id: norad };
  paintSheet();
  void refresh("satellites", "user");
}

async function refresh(id: LayerId, reason: "view" | "clock" | "user") {
  if (!state.layers[id]) return;
  if (reason === "view") {
    const key = viewKey(id);
    if (viewKeys[id] === key) return;
    viewKeys[id] = key;
  }
  const token = (tokens[id] = (tokens[id] || 0) + 1);
  if (reason !== "view") setCount(id, "…");
  try {
    await loaders[id](token);
  } catch (error) {
    if (tokens[id] !== token) return;
    delete viewKeys[id];
    note(id, error instanceof Error ? error.message : "Error de red");
    setCount(id, "—");
  }
}
function clearLayer(id: LayerId) {
  tokens[id] = (tokens[id] || 0) + 1;
  delete viewKeys[id];
  groups[id].clearLayers();
  if (id === "aircraft") crafts.clear();
  if (id === "ships") {
    shipMarkers.clear();
    restShips.clear();
    streamShips.clear();
  }
  if (id === "satellites") {
    satById.clear();
    groups.track.clearLayers();
  }
  if (id === "gibs") {
    gibsLayer?.remove();
    gibsLayer = null;
    gibsUrl = "";
  }
  if (id === "rain") {
    window.clearInterval(rainTimer);
    rainLayer?.remove();
    rainLayer = null;
  }
  if (id === "density") {
    densityPoints = [];
    density.setData([], []);
  }
  if (id === "nypd") {
    crimePoints = [];
    crimeHeat.setData([], "heat", map.getZoom());
  }
  if (id === "quakes") quakeCache = [];
  setCount(id, "");
  note(id, "");
  paintLegend();
}
function setLayer(id: LayerId, on: boolean) {
  state.layers[id] = on;
  const input = document.querySelector<HTMLInputElement>(`input[data-layer="${id}"]`);
  if (input) input.checked = on;
  save();
  renderOptions();
  if (!on) {
    clearLayer(id);
    if (id === "ships") closeAis();
    if (pinMatches(id)) closeSheet();
    return;
  }
  void refresh(id, "user");
  if (id === "ships") connectAis();
}

function renderOptions() {
  const root = must("options");
  root.replaceChildren();
  if (state.layers.satellites) {
    const block = el("div", "block");
    block.append(el("h3", "", "Satélites"));
    const checks = el("div", "checks");
    for (const [id, label] of [["stations", "Estaciones (ISS)"], ["starlink", "Starlink en la vista"], ["military", "Military público"]] as const) {
      const labelEl = el("label", "") as HTMLLabelElement;
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = state.satGroups[id];
      input.addEventListener("change", () => {
        state.satGroups[id] = input.checked;
        save();
        void refresh("satellites", "user");
      });
      labelEl.append(document.createTextNode(label), input);
      checks.append(labelEl);
    }
    const jump = el("button", "", "Ir a la ISS") as HTMLButtonElement;
    jump.type = "button";
    jump.addEventListener("click", () => {
      state.satGroups.stations = true;
      state.track = 25544;
      save();
      const iss = satById.get(25544);
      if (iss) map.setView([iss.lat, iss.lon], 3);
      pin = { kind: "sat", id: 25544 };
      void refresh("satellites", "user");
    });
    block.append(checks, el("p", "aside-note", "Starlink se recorta a 400 satélites sobre el mapa. Military es el grupo público de CelesTrak."), jump);
    root.append(block);
  }
  if (state.layers.face) {
    const block = el("div", "block");
    const slot = el("div");
    slot.id = "face-jump";
    block.append(el("h3", "", "Etiqueta facial"), slot);
    root.append(block);
  }
  if (state.layers.gibs) {
    const block = el("div", "block");
    block.append(el("h3", "", "Imagen NASA"));
    const select = document.createElement("select");
    select.id = "gibs-pick";
    select.addEventListener("change", () => {
      state.gibsId = select.value;
      save();
      applyGibs();
    });
    const range = document.createElement("input");
    range.type = "range";
    range.min = "0.2";
    range.max = "1";
    range.step = "0.05";
    range.value = String(state.gibsOpacity);
    range.addEventListener("input", () => {
      state.gibsOpacity = Number(range.value);
      gibsLayer?.setOpacity(state.gibsOpacity);
      save();
    });
    block.append(select, range);
    root.append(block);
    fillGibsSelect();
  }
  if (state.layers.nypd) {
    const block = el("div", "block");
    block.append(el("h3", "", "NYPD"));
    const dataset = document.createElement("select");
    for (const [value, label] of [["complaints", "Denuncias"], ["arrests", "Arrestos"]] as const) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      dataset.append(option);
    }
    dataset.value = state.crimeDataset;
    const law = document.createElement("select");
    for (const [value, label] of [["all", "Todos"], ["felony", "Delito mayor"], ["misdemeanor", "Delito menor"], ["violation", "Infracción"]] as const) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      law.append(option);
    }
    law.value = state.crimeLaw;
    const from = document.createElement("input");
    from.type = "date";
    from.value = state.crimeFrom;
    const to = document.createElement("input");
    to.type = "date";
    to.value = state.crimeTo;
    const apply = () => {
      state.crimeDataset = dataset.value === "arrests" ? "arrests" : "complaints";
      state.crimeLaw = (law.value as State["crimeLaw"]) || "all";
      state.crimeFrom = from.value || state.crimeFrom;
      state.crimeTo = to.value || state.crimeTo;
      save();
      void refresh("nypd", "user");
    };
    dataset.addEventListener("change", apply);
    law.addEventListener("change", apply);
    from.addEventListener("change", apply);
    to.addEventListener("change", apply);
    const mode = el("div", "opt-row");
    for (const [id, label] of [["points", "Puntos"], ["heat", "Calor"]] as const) {
      const button = el("button", state.crimeMode === id ? "on" : "", label) as HTMLButtonElement;
      button.type = "button";
      button.addEventListener("click", () => {
        state.crimeMode = id;
        save();
        drawCrime();
        renderOptions();
      });
      mode.append(button);
    }
    block.append(dataset, law, from, to, mode, el("p", "aside-note", "Máximo 120 días y zoom 11. NYC Open Data va con meses de retraso."));
    root.append(block);
  }
  if (state.layers.mta) {
    const block = el("div", "block");
    block.append(el("h3", "", "MTA"));
    const checks = el("div", "checks");
    for (const [id, label] of [["subway", "Metro"], ["lirr", "LIRR"], ["mnr", "Metro-North"], ["bus", "Bus (clave)"]] as const) {
      const labelEl = el("label", "") as HTMLLabelElement;
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = state.mtaModes[id];
      input.addEventListener("change", () => {
        state.mtaModes[id] = input.checked;
        save();
        void refresh("mta", "user");
      });
      labelEl.append(document.createTextNode(label), input);
      checks.append(labelEl);
    }
    block.append(checks, el("p", "aside-note", "El metro se dibuja en la próxima parada, no con GPS. LIRR y Metro-North sí traen posición."));
    root.append(block);
  }
  if (state.layers.scanners) {
    const block = el("div", "block");
    block.append(el("h3", "", "Radio pública"), el("p", "aside-note", "Se abre la ficha de Broadcastify. El audio no pasa por este servidor."), Object.assign(el("div"), { id: "scanner-links" }));
    root.append(block);
  }
  paintFaceJump();
  paintScanners();
}

function buildPanel() {
  const root = must("layers");
  for (const group of CATALOG) {
    const section = el("section", "group");
    section.append(el("h2", "", group.title));
    for (const layer of group.layers) {
      const row = el("label", "layer") as HTMLLabelElement;
      row.dataset.layerRow = layer.id;
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = state.layers[layer.id];
      input.dataset.layer = layer.id;
      input.addEventListener("change", () => setLayer(layer.id, input.checked));
      const copy = el("span", "layer-text");
      copy.append(el("span", "layer-name", layer.label), el("span", "layer-hint", layer.hint));
      const count = el("span", "count");
      count.dataset.count = layer.id;
      row.append(input, copy, count);
      section.append(row);
    }
    if (group.note) section.append(el("p", "aside-note", group.note));
    root.append(section);
  }
}

function showResults(items: { label: string; run: () => void }[]) {
  const list = must<HTMLUListElement>("results");
  list.replaceChildren();
  if (!items.length) {
    list.hidden = true;
    return;
  }
  for (const item of items) {
    const li = document.createElement("li");
    const button = el("button", "", item.label) as HTMLButtonElement;
    button.type = "button";
    button.addEventListener("click", () => {
      list.hidden = true;
      item.run();
    });
    li.append(button);
    list.append(li);
  }
  list.hidden = false;
}
function flyPlace(hit: GeocodeHit) {
  if (hit.bbox && hit.bbox.every(Number.isFinite)) map.fitBounds([[hit.bbox[0], hit.bbox[1]], [hit.bbox[2], hit.bbox[3]]]);
  else map.setView([hit.lat, hit.lon], 12);
}
async function runSearch(query: string) {
  if (searchMode === "flight") {
    const data = await apiGet<{ message: string; aircraft: Aircraft[] }>(`/api/aircraft/search?q=${encodeURIComponent(query)}`);
    if (!data.aircraft.length) {
      note("search", data.message);
      showResults([]);
      return;
    }
    note("search", "");
    const go = (item: Aircraft) => {
      setLayer("aircraft", true);
      map.setView([item.lat, item.lon], Math.max(map.getZoom(), 11));
      pin = { kind: "aircraft", id: item.id };
      pinDetail = aircraftDetail(item);
      paintSheet();
      void refresh("aircraft", "user");
    };
    if (data.aircraft.length === 1) {
      showResults([]);
      go(data.aircraft[0]);
      return;
    }
    showResults(data.aircraft.map((item) => ({ label: `${item.callsign || item.id} · ${item.type || item.country || "vuelo"}`, run: () => go(item) })));
    return;
  }
  const data = await apiGet<{ results: GeocodeHit[] }>(`/api/geocode?q=${encodeURIComponent(query)}`);
  if (!data.results.length) {
    note("search", "No hay un lugar con ese nombre.");
    showResults([]);
    return;
  }
  note("search", "");
  if (data.results.length === 1) {
    showResults([]);
    flyPlace(data.results[0]);
    return;
  }
  showResults(data.results.map((hit) => ({ label: hit.label, run: () => flyPlace(hit) })));
}

function paintSettings(fields: Record<string, SettingField>) {
  const dialog = must<HTMLDialogElement>("settings");
  const form = document.createElement("form");
  form.append(el("h2", "", "Ajustes y claves"));
  form.append(el("p", "aside-note", "Las claves se quedan en el servidor. Si una variable de entorno está puesta, manda ella y aquí no se puede cambiar."));
  const dirty = new Map<string, string>();
  for (const [key, field] of Object.entries(fields)) {
    const wrap = el("label", "field");
    wrap.append(el("strong", "", field.label));
    wrap.append(el("small", "", field.help));
    wrap.append(el("span", "src", field.source === "env" ? `Activa por ${field.env}` : field.set ? "Guardada en el servidor" : `Vacía. Variable: ${field.env}`));
    const input = document.createElement("input");
    input.type = field.url ? "url" : "password";
    input.autocomplete = "off";
    input.placeholder = field.set ? "Dejar en blanco conserva la actual" : "Pegar aquí";
    input.disabled = field.source === "env";
    input.addEventListener("input", () => dirty.set(key, input.value));
    wrap.append(input);
    if (field.set && field.source !== "env") {
      const clear = el("button", "", "Quitar") as HTMLButtonElement;
      clear.type = "button";
      clear.addEventListener("click", () => dirty.set(key, ""));
      wrap.append(clear);
    }
    form.append(wrap);
  }
  const actions = el("div", "dialog-actions");
  const cancel = el("button", "", "Cerrar") as HTMLButtonElement;
  cancel.type = "button";
  cancel.addEventListener("click", () => dialog.close());
  const saveButton = el("button", "", "Guardar") as HTMLButtonElement;
  saveButton.type = "submit";
  actions.append(cancel, saveButton);
  form.append(actions);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!dirty.size) {
      dialog.close();
      return;
    }
    saveButton.disabled = true;
    try {
      await apiPost("/api/settings", Object.fromEntries(dirty));
      dialog.close();
      note("settings", "Ajustes guardados.");
      if (state.layers.ships) {
        closeAis();
        connectAis();
        void refresh("ships", "user");
      }
      for (const id of ["firms", "air", "waze", "incidents", "mta"] as const) if (state.layers[id]) void refresh(id, "user");
    } catch (error) {
      note("settings", error instanceof Error ? error.message : "No se pudo guardar.");
      saveButton.disabled = false;
    }
  });
  dialog.replaceChildren(form);
}

function paintCoords(forceCenter = false) {
  const center = map.getCenter();
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  if (forceCenter || coarse || !usingPointer) {
    must("coords").textContent = `centro ${center.lat.toFixed(5)}, ${center.lng.toFixed(5)} · z ${map.getZoom()}`;
  }
}
function onMove() {
  paintCoords(true);
  if (state.layers.ships) sendAis();
  if (state.layers.quakes) drawQuakes();
  if (state.layers.density) density.redraw();
  if (state.layers.nypd && state.crimeMode === "heat") crimeHeat.setData(crimePoints, "heat", map.getZoom());
  paintLegend();
  for (const id of VIEW_LAYERS) if (state.layers[id]) void refresh(id, "view");
}
function frame(now: number) {
  const bounds = map.getBounds();
  let inside = 0;
  for (const craft of crafts.values()) {
    const t = Math.min(1, (now - craft.from.t) / 12000);
    const lat = craft.from.lat + (craft.to.lat - craft.from.lat) * t;
    const lon = lerpLon(craft.from.lon, craft.to.lon, t);
    const heading = lerpAngle(craft.from.heading, craft.to.heading, t);
    craft.marker.setLatLng([lat, lon]);
    craft.marker.getElement()?.querySelector<HTMLElement>(".rot")?.style.setProperty("transform", `rotate(${heading}deg)`);
    if (bounds.contains([lat, lon])) inside += 1;
    if (pin?.kind === "aircraft" && pin.id === craft.item.id) moveRing(lat, lon);
  }
  if (state.layers.aircraft && now - countAt > 500) {
    countAt = now;
    setCount("aircraft", String(inside));
  }
  requestAnimationFrame(frame);
}

buildPanel();
renderOptions();
must<HTMLButtonElement>("sheet-close").addEventListener("click", closeSheet);
must("menu").addEventListener("click", () => {
  must("panel").classList.toggle("open");
  must("scrim").classList.toggle("show", must("panel").classList.contains("open"));
});
must("scrim").addEventListener("click", () => {
  must("panel").classList.remove("open");
  must("scrim").classList.remove("show");
});
must("locate").addEventListener("click", () => {
  if (!navigator.geolocation) {
    note("geo", "Este navegador no comparte la ubicación.");
    return;
  }
  navigator.geolocation.getCurrentPosition((pos) => {
    here?.remove();
    here = L.circle([pos.coords.latitude, pos.coords.longitude], { radius: pos.coords.accuracy, color: "#3ee0c5", weight: 1, fillOpacity: 0.1 }).addTo(map);
    map.setView([pos.coords.latitude, pos.coords.longitude], 14);
  }, () => note("geo", "No se pudo leer la ubicación."), { enableHighAccuracy: true, timeout: 8000 });
});
must<HTMLFormElement>("search").addEventListener("submit", (event) => {
  event.preventDefault();
  const query = must<HTMLInputElement>("q").value.trim();
  if (query.length < 2) return;
  note("search", "Buscando…");
  void runSearch(query).catch((error) => note("search", error instanceof Error ? error.message : "La búsqueda falló."));
});
for (const mode of ["place", "flight"] as const) {
  must(`mode-${mode}`).addEventListener("click", () => {
    searchMode = mode;
    must("mode-place").classList.toggle("on", mode === "place");
    must("mode-flight").classList.toggle("on", mode === "flight");
    must<HTMLInputElement>("q").placeholder = mode === "flight" ? "Indicativo o ICAO24" : "Buscar un lugar";
  });
}
must("open-settings").addEventListener("click", async () => {
  const dialog = must<HTMLDialogElement>("settings");
  dialog.replaceChildren(el("p", "", "Cargando ajustes…"));
  dialog.showModal();
  try {
    paintSettings((await apiGet<{ fields: Record<string, SettingField> }>("/api/settings")).fields);
  } catch (error) {
    dialog.replaceChildren(el("p", "", error instanceof Error ? error.message : "No se pudieron leer los ajustes."));
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!must("sheet").hidden) closeSheet();
  else {
    must("panel").classList.remove("open");
    must("scrim").classList.remove("show");
    must("results").hidden = true;
  }
});
map.on("mousemove", (event) => {
  usingPointer = true;
  if (window.matchMedia("(pointer: coarse)").matches) return;
  must("coords").textContent = `${event.latlng.lat.toFixed(5)}, ${event.latlng.lng.toFixed(5)} · z ${map.getZoom()}`;
});
map.on("mouseout", () => {
  usingPointer = false;
  paintCoords(true);
});
map.on("click", () => {
  must("results").hidden = true;
});
map.on("moveend", onMove);
window.setInterval(() => {
  must("utc").textContent = new Date().toISOString().slice(11, 19);
  must("local").textContent = new Date().toLocaleTimeString("es", { hour12: false });
}, 1000);
must("utc").textContent = new Date().toISOString().slice(11, 19);
must("local").textContent = new Date().toLocaleTimeString("es", { hour12: false });
window.setInterval(() => { if (state.layers.aircraft) void refresh("aircraft", "clock"); }, 12000);
window.setInterval(() => { if (state.layers.ships) void refresh("ships", "clock"); }, 30000);
window.setInterval(() => { if (state.layers.satellites) void refresh("satellites", "clock"); }, 6000);
window.setInterval(() => { if (state.layers.cameras) void refresh("cameras", "clock"); }, 60000);
window.setInterval(() => { if (state.layers.mta) void refresh("mta", "clock"); }, 20000);
window.setInterval(() => { if (state.layers.quakes) void refresh("quakes", "clock"); }, 60000);
window.setInterval(() => { if (state.layers.rain) void refresh("rain", "clock"); }, 120000);
window.setInterval(() => { if (state.layers.gibs) void refresh("gibs", "clock"); }, 600000);
window.setInterval(() => {
  for (const id of ["air", "firms", "waze", "incidents", "nypd", "alpr", "face", "density", "radars", "signals", "stops", "signs"] as const) {
    if (state.layers[id]) void refresh(id, "clock");
  }
}, 180000);
if (state.layers.ships) connectAis();
onMove();
requestAnimationFrame(frame);
window.setTimeout(() => map.invalidateSize(), 250);
