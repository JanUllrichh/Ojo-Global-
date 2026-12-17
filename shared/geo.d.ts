export const DENSITY_PER_KM: { baja: number; media: number };

export function pointInRing(lon: number, lat: number, ring: number[][]): boolean;

export function pointInGeometry(
  lon: number,
  lat: number,
  geometry: { type: string; coordinates: unknown },
): boolean;

export function geometryAreaKm2(geometry: { type: string; coordinates: unknown }): number;

export function countPoints(
  points: { lat: number; lon: number }[],
  geometry: { type: string; coordinates: unknown },
  bbox: [number, number, number, number],
): number;

export function densityBand(count: number, areaKm2: number): "baja" | "media" | "alta";
