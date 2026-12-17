import express from "express";
import http from "node:http";
import path from "node:path";
import { parseBBoxParam } from "../shared/bbox.js";
import { attachAis } from "./lib/aisstream.js";
import { getAircraft, searchAircraft } from "./lib/aircraft.js";
import { getCameras } from "./lib/cameras.js";
import { getAir, geocode, getFirms, getGibs, getQuakes, getRadar, getWaze, nearbyScanners, reverseGeocode } from "./lib/feeds.js";
import { getMta } from "./lib/mta.js";
import { getDistricts } from "./lib/districts.js";
import { getCrime, getIncidents } from "./lib/nyc.js";
import { getOsm } from "./lib/osm.js";
import { getSatellites } from "./lib/satellites.js";
import { getSettings, peek, publicSettings, rootDir, updateSettings } from "./lib/settings.js";
import { getShips } from "./lib/ships.js";
import { safeLog } from "./lib/util.js";

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "20kb" }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  next();
});

function asyncRoute(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res)).catch((error) => {
      if (error?.status) return res.status(error.status).json({ ok: false, message: error.message });
      next(error);
    });
  };
}

function bboxOf(req) {
  return parseBBoxParam(req.query.bbox);
}

function zoomOf(raw) {
  const zoom = Number(raw);
  return Number.isFinite(zoom) ? zoom : 0;
}

app.get("/api/health", (req, res) => {
  res.json({ ok: true, service: "centro-operaciones" });
});

app.get("/api/settings", asyncRoute(async (req, res) => {
  res.json(publicSettings(await getSettings()));
}));

app.post("/api/settings", asyncRoute(async (req, res) => {
  const updated = await updateSettings(req.body || {});
  res.json(publicSettings(updated));
}));

app.get("/api/aircraft/search", asyncRoute(async (req, res) => {
  const q = String(req.query.q || "").trim();
  if (q.length < 2 || q.length > 12) {
    return res.status(400).json({ ok: false, message: "Escribe un indicativo (2–12 caracteres) o un ICAO24." });
  }
  res.json(await searchAircraft(q));
}));

app.get("/api/aircraft", asyncRoute(async (req, res) => {
  res.json(await getAircraft(bboxOf(req)));
}));

app.get("/api/ships", asyncRoute(async (req, res) => {
  res.json(await getShips(bboxOf(req)));
}));

app.get("/api/cameras", asyncRoute(async (req, res) => {
  res.json(await getCameras(bboxOf(req), zoomOf(req.query.zoom)));
}));

app.get("/api/districts", asyncRoute(async (req, res) => {
  res.json(await getDistricts(bboxOf(req), zoomOf(req.query.zoom)));
}));

app.get("/api/osm", asyncRoute(async (req, res) => {
  const kind = String(req.query.kind || "");
  res.json(await getOsm(kind, bboxOf(req), zoomOf(req.query.zoom)));
}));

app.get("/api/gibs", asyncRoute(async (req, res) => {
  res.json(await getGibs());
}));

app.get("/api/radar", asyncRoute(async (req, res) => {
  res.json(await getRadar());
}));

app.get("/api/quakes", asyncRoute(async (req, res) => {
  res.json(await getQuakes());
}));

app.get("/api/air", asyncRoute(async (req, res) => {
  const settings = await getSettings();
  res.json(await getAir(bboxOf(req), settings.values.openaqApiKey));
}));

app.get("/api/firms", asyncRoute(async (req, res) => {
  const settings = await getSettings();
  res.json(await getFirms(bboxOf(req), settings.values.firmsMapKey));
}));

app.get("/api/waze", asyncRoute(async (req, res) => {
  const settings = await getSettings();
  res.json(await getWaze(bboxOf(req), settings.values.wazeFeedUrl));
}));

app.get("/api/geocode", asyncRoute(async (req, res) => {
  res.json(await geocode(req.query.q));
}));

app.get("/api/reverse", asyncRoute(async (req, res) => {
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return res.status(400).json({ ok: false, message: "Coordenadas no válidas." });
  }
  res.json(await reverseGeocode(lat, lon));
}));

app.get("/api/scanners", (req, res) => {
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return res.status(400).json({ ok: false, message: "Coordenadas no válidas." });
  }
  res.json(nearbyScanners(lat, lon));
});

app.get("/api/crime", asyncRoute(async (req, res) => {
  res.json(await getCrime(bboxOf(req), {
    from: req.query.from,
    to: req.query.to,
    dataset: req.query.dataset,
    law: req.query.law,
    zoom: zoomOf(req.query.zoom),
  }));
}));

app.get("/api/incidents", asyncRoute(async (req, res) => {
  const settings = await getSettings();
  res.json(await getIncidents(bboxOf(req), settings.values.ny511ApiKey));
}));

app.get("/api/mta", asyncRoute(async (req, res) => {
  const settings = await getSettings();
  const modes = String(req.query.modes || "subway,lirr,mnr")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => ["subway", "lirr", "mnr", "bus"].includes(item));
  res.json(await getMta(bboxOf(req), modes, settings.values.mtaBusApiKey));
}));

app.get("/api/satellites", asyncRoute(async (req, res) => {
  const groups = String(req.query.groups || "stations")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  res.json(await getSatellites({ groups, parts: bboxOf(req), track: req.query.track }));
}));

app.use("/api", (req, res) => {
  res.status(404).json({ ok: false, message: "Ruta no encontrada." });
});

if (process.env.NODE_ENV === "production") {
  const dist = path.join(rootDir, "dist");
  app.use(express.static(dist));
  app.get("*", (req, res) => {
    res.sendFile(path.join(dist, "index.html"));
  });
}

app.use((error, req, res, next) => {
  safeLog("api", error);
  if (res.headersSent) return next(error);
  const status = error.status || 500;
  res.status(status).json({
    ok: false,
    message: status === 500 ? "Error interno del servidor." : error.message,
  });
});

const port = Number(process.env.PORT) || (process.env.NODE_ENV === "production" ? 8080 : 8787);
const server = http.createServer(app);
attachAis(server, () => peek("aisstreamApiKey"));

await getSettings();
server.listen(port, "0.0.0.0", () => {
  console.log(`Centro de operaciones escuchando en el puerto ${port}`);
});
