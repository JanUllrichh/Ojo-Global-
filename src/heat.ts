import L from "leaflet";
import { bandFor, bandLimits, binGrid, cellForZoom } from "../shared/grid.js";

export type ShadeMode = "heat" | "grid" | "hex";
export type ZoneBand = "baja" | "media" | "alta";
export type ZonePick = { count: number; band: ZoneBand; lat: number; lon: number };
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

type ZoneBin = {
  key: string;
  s: number;
  w: number;
  n: number;
  e: number;
  count: number;
  band: ZoneBand;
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

/** Crisp surveillance zones: colored blocks, not a blurred heat blob. */
export class ZoneOverlay extends L.Layer {
  private fill: HTMLCanvasElement | null = null;
  private lines: HTMLCanvasElement | null = null;
  private mapRef: L.Map | null = null;
  private bins: ZoneBin[] = [];
  private selected: string | null = null;
  private pick: ((zone: ZonePick) => void) | null = null;
  private onView = () => this.redraw();
  private onClick = (event: L.LeafletMouseEvent) => {
    const bin = this.zoneAt(event.latlng.lat, event.latlng.lng);
    if (!bin || !this.pick) return;
    this.selected = bin.key;
    this.redraw();
    this.pick({
      count: bin.count,
      band: bin.band,
      lat: (bin.s + bin.n) / 2,
      lon: (bin.w + bin.e) / 2,
    });
  };
  private onHover = (event: L.LeafletMouseEvent) => {
    const hit = this.zoneAt(event.latlng.lat, event.latlng.lng);
    this.mapRef?.getContainer().classList.toggle("zone-hot", Boolean(hit));
  };

  setOnPick(fn: (zone: ZonePick) => void) {
    this.pick = fn;
  }

  setData(points: { lat: number; lon: number }[], zoom: number) {
    const cell = cellForZoom(zoom);
    this.bins = binGrid(points, cell).map((bin) => ({
      ...bin,
      band: bandFor(bin.count, cell),
    }));
    if (this.selected && !this.bins.some((bin) => bin.key === this.selected)) this.selected = null;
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

  private zoneAt(lat: number, lon: number) {
    const match = (lng: number) => this.bins.find((bin) => lat >= bin.s && lat < bin.n && lng >= bin.w && lng < bin.e);
    return match(lon) || match(lon - 360) || match(lon + 360);
  }

  private redraw() {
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
    const snap = (value: number) => Math.round(value * dpr) / dpr;
    for (const bin of this.bins) {
      const nw = map.latLngToContainerPoint([bin.n, bin.w]);
      const se = map.latLngToContainerPoint([bin.s, bin.e]);
      const x = snap(Math.min(nw.x, se.x));
      const y = snap(Math.min(nw.y, se.y));
      const w = Math.max(1, snap(Math.abs(se.x - nw.x)));
      const h = Math.max(1, snap(Math.abs(se.y - nw.y)));
      const [r, g, b] = ZONE_RGB[bin.band];
      fillCtx.fillStyle = `rgba(${r},${g},${b},0.92)`;
      fillCtx.fillRect(x, y, w, h);
      const selected = bin.key === this.selected;
      lineCtx.strokeStyle = selected ? "rgba(255,255,255,0.95)" : `rgba(${r},${g},${b},0.95)`;
      lineCtx.lineWidth = selected ? 2 : 1;
      lineCtx.strokeRect(x + 0.5, y + 0.5, Math.max(0, w - 1), Math.max(0, h - 1));
    }
  }
}
