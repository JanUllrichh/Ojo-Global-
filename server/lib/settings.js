import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const filePath = path.join(root, "data", "settings.json");

export const FIELDS = [
  {
    key: "aisstreamApiKey",
    env: "AISSTREAM_API_KEY",
    label: "Clave aisstream.io",
    help: "Cuenta en https://aisstream.io. El servicio cierra el 31 dic 2026 y ya no crea claves nuevas. La clave se queda en el servidor.",
  },
  {
    key: "firmsMapKey",
    env: "NASA_FIRMS_MAP_KEY",
    label: "NASA FIRMS MAP_KEY",
    help: "Clave gratuita en https://firms.modaps.eosdis.nasa.gov/api/area/ para focos térmicos.",
  },
  {
    key: "ny511ApiKey",
    env: "NY511_API_KEY",
    label: "Clave 511NY",
    help: "Regístrate en el portal de desarrolladores de 511NY (https://511ny.org) para incidentes del estado de Nueva York.",
  },
  {
    key: "mtaBusApiKey",
    env: "MTA_BUS_API_KEY",
    label: "Clave MTA Bus Time",
    help: "Clave SIRI gratuita. Instrucciones en https://bt.mta.info/wiki/Developers/Index y https://www.mta.info/developers.",
  },
  {
    key: "openaqApiKey",
    env: "OPENAQ_API_KEY",
    label: "Clave OpenAQ",
    help: "Opcional. Sin ella se usa Open-Meteo. Registro en https://docs.openaq.org/.",
  },
  {
    key: "wazeFeedUrl",
    env: "WAZE_FEED_URL",
    label: "URL del feed Waze for Cities",
    help: "Pega la URL https del feed de partner que te haya entregado Waze. No uses endpoints no oficiales.",
    url: true,
  },
];

let fileCache = null;

async function readFileSettings() {
  if (fileCache) return fileCache;
  try {
    fileCache = JSON.parse(await readFile(filePath, "utf8"));
  } catch {
    fileCache = {};
  }
  return fileCache;
}

export function peek(key) {
  const field = FIELDS.find((item) => item.key === key);
  if (!field) return "";
  if (process.env[field.env]) return String(process.env[field.env]).trim();
  return fileCache?.[key] ? String(fileCache[key]).trim() : "";
}

export async function getSettings() {
  const file = await readFileSettings();
  const out = {};
  const sources = {};
  for (const field of FIELDS) {
    const fromEnv = process.env[field.env];
    if (fromEnv) {
      out[field.key] = String(fromEnv).trim();
      sources[field.key] = "env";
    } else if (file[field.key]) {
      out[field.key] = String(file[field.key]).trim();
      sources[field.key] = "file";
    } else {
      out[field.key] = "";
      sources[field.key] = "none";
    }
  }
  return { values: out, sources };
}

export function publicSettings(resolved) {
  const fields = {};
  for (const field of FIELDS) {
    fields[field.key] = {
      label: field.label,
      help: field.help,
      env: field.env,
      url: Boolean(field.url),
      set: Boolean(resolved.values[field.key]),
      source: resolved.sources[field.key],
    };
  }
  return { ok: true, fields };
}

function cleanValue(field, value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  if (text.length > 400) throw Object.assign(new Error(`${field.label} es demasiado largo.`), { status: 400 });
  if (/[\r\n]/.test(text)) throw Object.assign(new Error(`${field.label} no puede tener saltos de línea.`), { status: 400 });
  if (field.url) {
    let url;
    try {
      url = new URL(text);
    } catch {
      throw Object.assign(new Error("La URL de Waze no es válida."), { status: 400 });
    }
    if (url.protocol !== "https:") {
      throw Object.assign(new Error("La URL de Waze tiene que ser https."), { status: 400 });
    }
  }
  return text;
}

export async function updateSettings(partial) {
  const current = { ...(await readFileSettings()) };
  for (const field of FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(partial, field.key)) continue;
    if (process.env[field.env]) continue;
    current[field.key] = cleanValue(field, partial[field.key]);
  }
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(current, null, 2), { mode: 0o600 });
  fileCache = current;
  return getSettings();
}

export const rootDir = root;
