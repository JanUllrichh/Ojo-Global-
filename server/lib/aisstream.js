import { WebSocketServer, WebSocket } from "ws";
import { publicShip } from "./ships.js";
import { safeLog } from "./util.js";

function headingOfLocal(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n >= 360) return null;
  return n;
}

function speedOf(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n >= 102) return null;
  return Math.round(n * 10) / 10;
}

function pickStatic(body) {
  const report = body?.ReportA || body?.ReportB || body || {};
  const nested = { ...(body?.ReportA || {}), ...(body?.ReportB || {}), ...report };
  return {
    name: String(nested.Name || body?.Name || "").trim(),
    destination: String(nested.Destination || body?.Destination || "").trim(),
    type: nested.ShipType ?? nested.Type ?? body?.Type ?? null,
    callsign: String(nested.CallSign || body?.CallSign || "").trim(),
  };
}

export function parseAisMessage(message) {
  if (!message || message.MessageType === "SubscriptionConfirmation") return null;
  const type = message.MessageType;
  const meta = message.MetaData || {};
  const body = message.Message?.[type] || {};
  const mmsi = meta.MMSI || body.UserID;
  if (!mmsi) return null;
  const lat = Number(body.Latitude ?? meta.Latitude ?? meta.latitude);
  const lon = Number(body.Longitude ?? meta.Longitude ?? meta.longitude);
  const hasPos = Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  const staticData = pickStatic(body);
  const update = {
    mmsi: String(mmsi),
    source: "aisstream.io",
  };
  if (hasPos && !(lat === 0 && lon === 0)) {
    update.lat = lat;
    update.lon = lon;
  }
  const name = String(meta.ShipName || staticData.name || "").trim();
  if (name) update.name = name;
  if (staticData.destination) update.destination = staticData.destination;
  if (staticData.type != null) update.type = staticData.type;
  const speed = speedOf(body.Sog ?? body.SpeedOverGround);
  if (speed != null) update.speed = speed;
  const course = Number(body.Cog ?? body.CourseOverGround);
  if (Number.isFinite(course) && course < 360) update.course = course;
  const heading = headingOfLocal(body.TrueHeading ?? body.Heading);
  if (heading != null) update.heading = heading;
  if (body.NavigationalStatus != null && body.NavigationalStatus !== "") update.navStatus = body.NavigationalStatus;
  if (!update.lat && !update.name && update.speed == null && !update.destination) return null;
  return update;
}

export function attachAis(httpServer, getKey) {
  const wss = new WebSocketServer({ server: httpServer, path: "/api/ais/stream" });
  const ships = new Map();
  let upstream = null;
  let bbox = null;
  let retryMs = 1000;
  let lastSub = 0;
  let subTimer = null;
  let connecting = false;

  function broadcast(payload) {
    const data = JSON.stringify(payload);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) client.send(data);
    }
  }

  function sendSubscription() {
    const key = getKey();
    if (!key || !bbox || !upstream || upstream.readyState !== WebSocket.OPEN) return;
    const [south, west, north, east] = bbox;
    if (![south, west, north, east].every(Number.isFinite)) return;
    upstream.send(
      JSON.stringify({
        APIKey: key,
        BoundingBoxes: [[[north, west], [south, east]]],
        FilterMessageTypes: [
          "PositionReport",
          "StandardClassBPositionReport",
          "ExtendedClassBPositionReport",
          "ShipStaticData",
          "StaticDataReport",
        ],
      }),
    );
    lastSub = Date.now();
  }

  function scheduleSubscription() {
    const wait = Math.max(0, 3000 - (Date.now() - lastSub));
    clearTimeout(subTimer);
    subTimer = setTimeout(sendSubscription, wait);
  }

  function connectUpstream() {
    const key = getKey();
    if (!key || connecting) return;
    if (upstream && (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING)) {
      scheduleSubscription();
      return;
    }
    connecting = true;
    const socket = new WebSocket("wss://stream.aisstream.io/v0/stream", { perMessageDeflate: true });
    upstream = socket;
    const failTimer = setTimeout(() => {
      try {
        socket.close();
      } catch {
        /* ignore */
      }
    }, 10000);
    socket.on("open", () => {
      clearTimeout(failTimer);
      connecting = false;
      retryMs = 1000;
      sendSubscription();
    });
    socket.on("message", (data) => {
      const text = Buffer.isBuffer(data) ? data.toString("utf8") : String(data);
      let message;
      try {
        message = JSON.parse(text);
      } catch {
        return;
      }
      const update = parseAisMessage(message);
      if (!update) return;
      const prev = ships.get(update.mmsi) || { mmsi: update.mmsi, source: "aisstream.io" };
      const next = { ...prev, ...update, updated: Date.now() };
      ships.set(update.mmsi, next);
      if (next.lat == null || next.lon == null) return;
      broadcast({ type: "upsert", ship: publicShip(next) });
    });
    socket.on("error", (error) => {
      safeLog("aisstream", error);
    });
    socket.on("close", () => {
      clearTimeout(failTimer);
      connecting = false;
      if (upstream === socket) upstream = null;
      if (wss.clients.size && getKey()) {
        setTimeout(connectUpstream, retryMs);
        retryMs = Math.min(retryMs * 2, 30_000);
      }
    });
  }

  wss.on("connection", (socket) => {
    if (!getKey()) {
      socket.send(
        JSON.stringify({
          type: "error",
          message:
            "Falta la clave de aisstream.io. Añádela en Ajustes. El servicio cierra el 31 dic 2026 y ya no emite claves nuevas.",
        }),
      );
      return;
    }
    const snapshot = [];
    for (const ship of ships.values()) {
      if (ship.lat != null && ship.lon != null) snapshot.push(publicShip(ship));
    }
    socket.send(JSON.stringify({ type: "snapshot", ships: snapshot }));
    socket.on("message", (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (message?.type === "bbox" && Array.isArray(message.bbox) && message.bbox.length === 4) {
        bbox = message.bbox.map(Number);
        connectUpstream();
      }
    });
    socket.on("close", () => {
      if (wss.clients.size === 0) {
        try {
          upstream?.close();
        } catch {
          /* ignore */
        }
        upstream = null;
      }
    });
  });

  setInterval(() => {
    const now = Date.now();
    for (const [mmsi, ship] of ships) {
      if (now - (ship.updated || 0) > 3 * 60 * 1000) {
        ships.delete(mmsi);
        broadcast({ type: "remove", mmsi });
      }
    }
  }, 30_000).unref?.();

  return wss;
}
