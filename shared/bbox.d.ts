export type BBox = { s: number; w: number; n: number; e: number };

export function wrapLon(lon: number): number;
export function splitBounds(south: number, west: number, north: number, east: number): BBox[];
export function bboxArea(box: BBox): number;
export function totalArea(parts: BBox[]): number;
export function centerOf(parts: BBox[]): { lat: number; lon: number };
export function clipArea(box: BBox, maxArea: number): { box: BBox; clipped: boolean };
export function intersects(a: BBox, b: BBox): boolean;
export function intersectsAny(parts: BBox[], box: BBox): boolean;
export function containsPoint(parts: BBox[], lat: number, lon: number): boolean;
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number;
export function coveringRadiusNm(box: BBox): { lat: number; lon: number; nm: number };
export function parseBBoxParam(raw: unknown): BBox[];
