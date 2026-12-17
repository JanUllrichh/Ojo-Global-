import { lookup } from "node:dns/promises";
import net from "node:net";

export const UA = "CentroOperaciones/1.0 (mapa situacional educativo; datos abiertos)";

export function createCache(max = 300) {
  const map = new Map();
  return {
    get(key) {
      const hit = map.get(key);
      if (!hit) return null;
      if (hit.exp < Date.now()) {
        map.delete(key);
        return null;
      }
      return hit.value;
    },
    set(key, value, ttlMs) {
      if (map.size >= max) {
        const first = map.keys().next().value;
        map.delete(first);
      }
      map.set(key, { value, exp: Date.now() + ttlMs });
    },
  };
}

export function singleFlight() {
  const inflight = new Map();
  return function once(key, fn) {
    const existing = inflight.get(key);
    if (existing) return existing;
    const promise = Promise.resolve()
      .then(fn)
      .finally(() => inflight.delete(key));
    inflight.set(key, promise);
    return promise;
  };
}

export function safeLog(label, error) {
  const msg = String(error?.message || error).replace(
    /((?:key|apikey|api_key|token|map_key)=)([^&\s]+)/gi,
    "$1***",
  );
  console.error(`[${label}]`, msg);
}

export async function fetchJson(url, { timeout = 12000, headers = {}, method, body } = {}) {
  const response = await fetch(url, {
    method,
    body,
    redirect: "follow",
    signal: AbortSignal.timeout(timeout),
    headers: {
      "User-Agent": UA,
      Accept: "application/json",
      ...headers,
    },
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  return { ok: response.ok, status: response.status, headers: response.headers, data, text };
}

export function isPrivateIp(ip) {
  const value = String(ip).toLowerCase().split("%")[0];
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIp(mapped[1]);
  if (net.isIPv4(value)) {
    const [a, b] = value.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (value === "::1" || value === "::") return true;
  if (value.startsWith("fc") || value.startsWith("fd")) return true;
  if (value.startsWith("fe80") || value.startsWith("ff")) return true;
  return false;
}

const BLOCKED_HOSTS = new Set(["localhost", "metadata.google.internal", "metadata.internal"]);

export async function assertPublicHttps(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw Object.assign(new Error("La URL no es válida."), { status: 400 });
  }
  if (url.protocol !== "https:") {
    throw Object.assign(new Error("Solo se admiten URLs https."), { status: 400 });
  }
  if (url.username || url.password) {
    throw Object.assign(new Error("La URL no puede incluir usuario ni contraseña."), { status: 400 });
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (BLOCKED_HOSTS.has(host) || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localhost")) {
    throw Object.assign(new Error("Ese host no está permitido."), { status: 400 });
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw Object.assign(new Error("Esa IP no está permitida."), { status: 400 });
    return url;
  }
  let records = [];
  try {
    records = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw Object.assign(new Error("No se pudo resolver el host de la fuente."), { status: 400 });
  }
  if (!records.length || records.some((record) => isPrivateIp(record.address))) {
    throw Object.assign(new Error("El host resuelve a una red privada."), { status: 400 });
  }
  return url;
}

export async function fetchPublicJson(raw, { timeout = 8000, maxBytes = 4_000_000 } = {}) {
  let current = await assertPublicHttps(raw);
  for (let hop = 0; hop < 3; hop++) {
    const response = await fetch(current, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeout),
      headers: { "User-Agent": UA, Accept: "application/json, application/geo+json" },
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw Object.assign(new Error("La fuente redirigió sin destino."), { status: 502 });
      current = await assertPublicHttps(new URL(location, current).href);
      continue;
    }
    if (!response.ok) {
      throw Object.assign(new Error(`La fuente respondió ${response.status}.`), { status: 502 });
    }
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      throw Object.assign(new Error("La respuesta de la fuente es demasiado grande."), { status: 502 });
    }
    try {
      return JSON.parse(new TextDecoder().decode(buffer));
    } catch {
      throw Object.assign(new Error("La fuente no devolvió JSON."), { status: 502 });
    }
  }
  throw Object.assign(new Error("Demasiadas redirecciones."), { status: 502 });
}

export function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function roundKey(box, step = 0.2) {
  const q = (value) => Math.round(value / step) * step;
  return [q(box.s), q(box.w), q(box.n), q(box.e)].map((v) => v.toFixed(2)).join(",");
}
