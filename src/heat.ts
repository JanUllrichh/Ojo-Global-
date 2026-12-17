import L from "leaflet";
import { countPoints, densityBand, geometryAreaKm2 } from "../shared/geo.js";
import { bandFor, bandLimits, binGrid, cellForZoom } from "../shared/grid.js";

export type ShadeMode = "heat" | "grid" | "hex";
export type ZoneBand = "baja" | "media" | "alta";
export type ZonePick = { count: number; band: ZoneBand; name: string; state?: string };
export type DistrictShape = {
  id: string;
  name: string;
  kind: string;
  state?: string;
  bbox: [number, number, number, number];
  geometry: { type: string; coordinates: number[][][] | number[][][][] };
};
type Palette = "watch" | "crime";

const RGB: Record<Palette, Record<ZoneBand, [number, number, number]>> = {
  watch: { baja: [62, 224, 160], media: [255, 176, 32], alta: [255, 61, 138] },
  crime: { baja: [255, 196, 120], media: [255, 122, 46], alta: [214, 48, 78] },
};

const ZONE_RGB: Record<ZoneBand, [number, number, number]> = {
  baja: [62, 224, 160],
  media: [255, 184, 32],
  alta: [232, 48, 168],
};

export function legendStops(zoom: number) {
  const cell = cellForZoom(zoom);
  const limits = bandLimits(cell);
  return { cell, ...limits };
}

export class DensityOverlay extends L.Layer {
  private canvas: HTMLCanvasElement | null = null;
  private mapRef: L.Map | null = null;
  private points: { lat: number; lon: number }[] = [];
  private mode: ShadeMode = "heat";
  private zoom = 11;
  private onView = () => this.redraw();

  constructor(private palette: Palette) {
    super();
  }

  setData(points: { lat: number; lon: number }[], mode: ShadeMode, zoom: number) {
    this.points = points;
    this.mode = mode;
    this.zoom = zoom;
    this.redraw();
  }

  override onAdd(map: L.Map) {
    this.mapRef = map;
    const canvas = document.createElement("canvas");
    canvas.className = "heat-canvas";
    map.getPane("overlayPane")?.appendChild(canvas);
    this.canvas = canvas;
    map.on("moveend zoomend viewreset resize", this.onView);
    this.redraw();
    return this;
  }

  override onRemove(map: L.Map) {
    map.off("moveend zoomend viewreset resize", this.onView);
    this.canvas?.remove();
    this.canvas = null;
    this.mapRef = null;
    return this;
  }

  private redraw() {
    const map = this.mapRef;
    const canvas = this.canvas;
    if (!map || !canvas) return;
    const size = map.getSize();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(size.x * dpr));
    canvas.height = Math.max(1, Math.floor(size.y * dpr));
    canvas.style.width = `${size.x}px`;
    canvas.style.height = `${size.y}px`;
    L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.x, size.y);
    if (!this.points.length) return;
    const cell = cellForZoom(this.zoom);
    const bins = binGrid(this.points, cell);
    for (const bin of bins) {
      const band = bandFor(bin.count, cell);
      const [r, g, b] = RGB[this.palette][band];
      const center = map.latLngToContainerPoint([(bin.s + bin.n) / 2, (bin.w + bin.e) / 2]);
      const corner = map.latLngToContainerPoint([bin.n, bin.e]);
      if (this.mode === "grid") {
        const origin = map.latLngToContainerPoint([bin.n, bin.w]);
        ctx.fillStyle = `rgba(${r},${g},${b},0.38)`;
        ctx.strokeStyle = `rgba(${r},${g},${b},0.9)`;
        ctx.lineWidth = 1;
        ctx.fillRect(origin.x, origin.y, corner.x - origin.x, corner.y - origin.y);
        ctx.strokeRect(origin.x, origin.y, corner.x - origin.x, corner.y - origin.y);
        continue;
      }
      const radius = Math.max(8, Math.hypot(corner.x - center.x, corner.y - center.y));
      if (this.mode === "hex") {
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const angle = (Math.PI / 180) * (60 * i - 30);
          const px = center.x + radius * 0.82 * Math.cos(angle);
          const py = center.y + radius * 0.82 * Math.sin(angle);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = `rgba(${r},${g},${b},0.4)`;
        ctx.fill();
        ctx.strokeStyle = `rgba(${r},${g},${b},0.95)`;
        ctx.stroke();
        continue;
      }
      const gradient = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, radius);
      gradient.addColorStop(0, `rgba(${r},${g},${b},0.72)`);
      gradient.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(center.x, center.y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

type PaintedDistrict = DistrictShape & { count: number; band: ZoneBand; area: number };

function polygonRings(geometry: DistrictShape["geometry"]): number[][][][] {
  if (geometry.type === "Polygon") return [geometry.coordinates as number[][][]];
  return geometry.coordinates as number[][][][];
}

function trace(ctx: CanvasRenderingContext2D, map: L.Map, geometry: DistrictShape["geometry"]) {
  ctx.beginPath();
  for (const poly of polygonRings(geometry)) {
    for (const ring of poly) {
      ring.forEach((coord, index) => {
        const point = map.latLngToContainerPoint([coord[1], coord[0]]);
        if (index === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      });
      ctx.closePath();
    }
  }
}

/** Real district and county outlines, tinted by surveillance density. */
export class ZoneOverlay extends L.Layer {
  private fill: HTMLCanvasElement | null = null;
  private lines: HTMLCanvasElement | null = null;
  private mapRef: L.Map | null = null;
  private zones: PaintedDistrict[] = [];
  private selected: string | null = null;
  private pick: ((zone: ZonePick) => void) | null = null;
  private onView = () => this.redraw();
  private onClick = (event: L.LeafletMouseEvent) => {
    const zone = this.zoneAt(event.latlng.lat, event.latlng.lng);
    if (!zone || !this.pick) return;
    this.selected = zone.id;
    this.redraw();
    this.pick({ count: zone.count, band: zone.band, name: zone.name, state: zone.state });
  };
  private onHover = (event: L.LeafletMouseEvent) => {
    const hit = this.zoneAt(event.latlng.lat, event.latlng.lng);
    this.mapRef?.getContainer().classList.toggle("zone-hot", Boolean(hit));
  };

  setOnPick(fn: (zone: ZonePick) => void) {
    this.pick = fn;
  }

  setData(points: { lat: number; lon: number }[], districts: DistrictShape[]) {
    const painted: PaintedDistrict[] = [];
    for (const district of districts) {
      const count = countPoints(points, district.geometry, district.bbox);
      if (count <= 0) continue;
      const area = geometryAreaKm2(district.geometry);
      painted.push({ ...district, count, area, band: densityBand(count, area) });
    }
    painted.sort((a, b) => b.area - a.area);
    this.zones = painted;
    if (this.selected && !painted.some((zone) => zone.id === this.selected)) this.selected = null;
    this.redraw();
  }

  override onAdd(map: L.Map) {
    this.mapRef = map;
    if (!map.getPane("zones")) {
      const pane = map.createPane("zones");
      pane.style.zIndex = "250";
      pane.style.pointerEvents = "none";
    }
    if (!map.getPane("zone-lines")) {
      const pane = map.createPane("zone-lines");
      pane.style.zIndex = "260";
      pane.style.pointerEvents = "none";
    }
    const fill = document.createElement("canvas");
    fill.className = "zone-fill";
    const lines = document.createElement("canvas");
    lines.className = "zone-line";
    map.getPane("zones")?.append(fill);
    map.getPane("zone-lines")?.append(lines);
    this.fill = fill;
    this.lines = lines;
    map.on("moveend zoomend viewreset resize", this.onView);
    map.on("click", this.onClick);
    map.on("mousemove", this.onHover);
    this.redraw();
    return this;
  }

  override onRemove(map: L.Map) {
    map.off("moveend zoomend viewreset resize", this.onView);
    map.off("click", this.onClick);
    map.off("mousemove", this.onHover);
    map.getContainer().classList.remove("zone-hot");
    this.fill?.remove();
    this.lines?.remove();
    this.fill = null;
    this.lines = null;
    this.mapRef = null;
    return this;
  }

  redraw() {
    const map = this.mapRef;
    const fill = this.fill;
    const lines = this.lines;
    if (!map || !fill || !lines) return;
    const size = map.getSize();
    const dpr = window.devicePixelRatio || 1;
    for (const canvas of [fill, lines]) {
      canvas.width = Math.max(1, Math.floor(size.x * dpr));
      canvas.height = Math.max(1, Math.floor(size.y * dpr));
      canvas.style.width = `${size.x}px`;
      canvas.style.height = `${size.y}px`;
      L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
    }
    const fillCtx = fill.getContext("2d");
    const lineCtx = lines.getContext("2d");
    if (!fillCtx || !lineCtx) return;
    fillCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    lineCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fillCtx.clearRect(0, 0, size.x, size.y);
    lineCtx.clearRect(0, 0, size.x, size.y);
    lineCtx.lineJoin = "round";
    lineCtx.lineCap = "round";
    for (const zone of this.zones) {
      const [r, g, b] = ZONE_RGB[zone.band];
      trace(fillCtx, map, zone.geometry);
      fillCtx.fillStyle = `rgba(${r},${g},${b},0.92)`;
      fillCtx.fill("evenodd");
      const selected = zone.id === this.selected;
      trace(lineCtx, map, zone.geometry);
      lineCtx.strokeStyle = selected ? "rgba(255,255,255,0.95)" : `rgba(${r},${g},${b},0.9)`;
      lineCtx.lineWidth = selected ? 2.5 : 1.25;
      lineCtx.stroke();
    }
  }

  private zoneAt(lat: number, lon: number) {
    const match = (lng: number) => {
      let found: PaintedDistrict | null = null;
      for (const zone of this.zones) {
        const [s, w, n, e] = zone.bbox;
        if (lat < s || lat > n || lng < w || lng > e) continue;
        if (!countPoints([{ lat, lon: lng }], zone.geometry, zone.bbox)) continue;
        if (!found || zone.area < found.area) found = zone;
      }
      return found;
    };
    return match(lon) || match(lon - 360) || match(lon + 360);
  }
}
