export type Aircraft = {
  id: string;
  callsign: string;
  country: string;
  registration: string;
  type: string;
  operator: string;
  lat: number;
  lon: number;
  altFt: number | null;
  speedKt: number | null;
  heading: number | null;
  vertFpm: number | null;
  onGround: boolean;
  squawk: string;
};

export type Ship = {
  id: string;
  mmsi: string;
  name: string;
  lat: number;
  lon: number;
  speed: number | null;
  course: number | null;
  heading: number | null;
  destination: string;
  typeLabel: string;
  navLabel: string;
  source: string;
};

export type Camera = {
  id: string;
  provider: string;
  providerName: string;
  name: string;
  area: string;
  lat: number;
  lon: number;
  imageUrl: string;
  online: boolean;
};

export type OsmPoint = {
  id: string;
  lat: number;
  lon: number;
  name?: string;
  type?: string;
  kind?: string;
  sign?: string;
  tag?: string;
  km?: number;
};

export type Satellite = {
  norad: number;
  name: string;
  group: string;
  lat: number;
  lon: number;
  altKm: number;
  speedKmS: number | null;
  epoch: string;
};

export type Transit = {
  id: string;
  agency: string;
  route: string;
  lat: number;
  lon: number;
  bearing: number | null;
  approximate: boolean;
  stopName: string;
  destination?: string;
  note: string;
};

export type CrimePoint = {
  id: string;
  kind: string;
  date: string;
  time: string;
  offense: string;
  law: string;
  borough: string;
  place: string;
  lat: number;
  lon: number;
};

export type Incident = {
  id: string;
  kind: string;
  title: string;
  purpose: string;
  borough: string;
  start: string;
  end: string;
  lat: number | null;
  lon: number | null;
  paths: number[][][];
};

export type AirPoint = {
  id: string;
  lat: number;
  lon: number;
  name: string;
  aqi: number | null;
  pm25: number | null;
  pm10: number | null;
  no2: number | null;
  o3: number | null;
  time: string;
  source: string;
};

export type Hotspot = {
  lat: number;
  lon: number;
  date: string;
  time: string;
  satellite: string;
  confidence: string;
  frp: string;
  daynight: string;
};

export type Quake = {
  id: string;
  mag: number | null;
  place: string;
  time: number | null;
  url: string;
  tsunami: boolean;
  lat: number;
  lon: number;
  depthKm: number | null;
};

export type GibsLayer = {
  id: string;
  title: string;
  template: string;
  maxZoom: number;
  when: string;
  attribution: string;
};

export type GeocodeHit = { label: string; lat: number; lon: number; bbox: number[] | null };

export type SettingField = {
  label: string;
  help: string;
  env: string;
  url: boolean;
  set: boolean;
  source: string;
};

async function read(path: string, init?: RequestInit) {
  const response = await fetch(path, { ...init, headers: { Accept: "application/json", ...(init?.headers || {}) } });
  let data: { ok?: boolean; message?: string } = {};
  try {
    data = await response.json();
  } catch {
    throw new Error(response.ok ? "Respuesta vacía del servidor." : `Error ${response.status}`);
  }
  if (!response.ok || data.ok === false) throw new Error(data.message || `Error ${response.status}`);
  return data;
}

export function apiGet<T>(path: string) {
  return read(path) as Promise<T>;
}

export function apiPost<T>(path: string, body: unknown) {
  return read(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) as Promise<T>;
}
