export function cellForZoom(zoom: number): number;
export function bandLimits(cell: number): { baja: number; media: number };
export function bandFor(count: number, cell: number): "baja" | "media" | "alta";
export function binGrid(
  points: { lat: number; lon: number }[],
  cell: number,
): { key: string; s: number; w: number; n: number; e: number; count: number }[];
