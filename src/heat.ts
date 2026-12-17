import L from "leaflet";
import { bandFor, bandLimits, binGrid, cellForZoom } from "../shared/grid.js";

export type ShadeMode = "heat" | "grid" | "hex";
type Palette = "watch" | "crime";

const RGB: Record<Palette, Record<"baja" | "media" | "alta", [number, number, number]>> = {
  watch: { baja: [62, 224, 160], media: [255, 176, 32], alta: [255, 77, 106] },
  crime: { baja: [255, 196, 120], media: [255, 122, 46], alta: [214, 48, 78] },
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
