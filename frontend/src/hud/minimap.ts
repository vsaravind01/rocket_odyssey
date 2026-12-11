// Nav map (bottom-right). Pure presentation of backend frames: world positions in, 2D canvas out.
// Two views, toggled with M: SECTOR (the whole route, static) and LOCAL (rocket-centred, shows rocks and orbits).
import type { FrameMsg, InitMsg, Vec2 } from '../net/protocol';

export const MAP_W = 336;
export const MAP_H = 168;
export type MapMode = 'sector' | 'local';

const CY = '#3de0ff', AM = '#ffb020', GN = '#35f09a', RD = '#ff4630';
const LOCAL_SCALE = 0.1;          // px per world unit in the local view (about +-1680 u across, +-840 u tall)
const TRAIL_EVERY_S = 0.5;
const TRAIL_MAX = 400;

export interface MapView { mode: MapMode; scale: number; ox: number; oy: number }

/** Bounds of everything that matters on the route (centres +- radii), used for the SECTOR view. */
export function sectorBounds(init: InitMsg): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const add = (p: Vec2, r: number) => {
    minX = Math.min(minX, p[0] - r); maxX = Math.max(maxX, p[0] + r);
    minY = Math.min(minY, p[1] - r); maxY = Math.max(maxY, p[1] + r);
  };
  for (const p of init.world.planets) add(p.pos, p.radius * 1.15);
  for (const b of init.world.black_holes) add(b.pos, b.disk_outer * 0.55);
  if (!Number.isFinite(minX)) return { minX: -500, maxX: 500, minY: -300, maxY: 300 };
  return { minX, maxX, minY, maxY };
}

/** World -> map transform for a mode. SECTOR fits the route with a margin; LOCAL centres on the rocket. */
export function mapView(mode: MapMode, init: InitMsg, rocket: Vec2, w = MAP_W, h = MAP_H, margin = 14): MapView {
  if (mode === 'local') return { mode, scale: LOCAL_SCALE, ox: rocket[0], oy: rocket[1] };
  const b = sectorBounds(init);
  const scale = Math.min((w - 2 * margin) / Math.max(1, b.maxX - b.minX), (h - 2 * margin) / Math.max(1, b.maxY - b.minY));
  return { mode, scale, ox: (b.minX + b.maxX) / 2, oy: (b.minY + b.maxY) / 2 };
}

export const toScreen = (v: MapView, p: Vec2, w = MAP_W, h = MAP_H): Vec2 =>
  [w / 2 + (p[0] - v.ox) * v.scale, h / 2 - (p[1] - v.oy) * v.scale];

/** Compass bearing (deg, 0 = +y "north", clockwise) and distance from `a` to `b`. */
export function bearing(a: Vec2, b: Vec2): { deg: number; dist: number } {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  return { deg: (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360, dist: Math.hypot(dx, dy) };
}

/** Point where the ray from the map centre towards (sx, sy) leaves the rectangle inset by `m`. */
export function edgePoint(sx: number, sy: number, w = MAP_W, h = MAP_H, m = 12): Vec2 {
  const dx = sx - w / 2, dy = sy - h / 2;
  const t = Math.min((w / 2 - m) / Math.max(1e-6, Math.abs(dx)), (h / 2 - m) / Math.max(1e-6, Math.abs(dy)), 1);
  return [w / 2 + dx * t, h / 2 + dy * t];
}

export class Minimap {
  readonly el: HTMLElement;
  mode: MapMode = 'sector';
  private cv: HTMLCanvasElement; private g: CanvasRenderingContext2D;
  private modeEl: HTMLElement; private footEl: HTMLElement;
  private init: InitMsg | null = null;
  private trail: Vec2[] = []; private trailT = 0; private lastTick = -1;
  private foot = '';

  constructor(parent: HTMLElement) {
    this.el = document.createElement('div'); this.el.id = 'p-map'; this.el.className = 'panel';
    this.el.innerHTML = `<h4><span>NAV MAP</span><span class="dim" id="map-mode">SECTOR · [M]</span></h4>
      <canvas id="map-cv"></canvas><div id="map-foot" class="num"></div>`;
    parent.appendChild(this.el);
    this.cv = this.el.querySelector('#map-cv')!; this.modeEl = this.el.querySelector('#map-mode')!;
    this.footEl = this.el.querySelector('#map-foot')!;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.cv.width = MAP_W * dpr; this.cv.height = MAP_H * dpr;
    this.cv.style.width = `${MAP_W}px`; this.cv.style.height = `${MAP_H}px`;
    this.g = this.cv.getContext('2d')!; this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  setInit(init: InitMsg): void { this.init = init; this.reset(); }
  reset(): void { this.trail = []; this.trailT = 0; this.lastTick = -1; }
  toggle(): MapMode {
    this.mode = this.mode === 'sector' ? 'local' : 'sector';
    this.modeEl.textContent = `${this.mode.toUpperCase()} · [M]`;
    return this.mode;
  }

  update(f: FrameMsg, dt: number): void {
    const init = this.init; if (!init) return;
    if (f.tick < this.lastTick) this.reset();
    this.lastTick = f.tick;
    const rp = f.rocket.pos;
    this.trailT += dt;
    if (this.trailT >= TRAIL_EVERY_S) {
      this.trailT = 0; this.trail.push([rp[0], rp[1]]);
      if (this.trail.length > TRAIL_MAX) this.trail.shift();
    }
    const g = this.g, v = mapView(this.mode, init, rp);
    g.clearRect(0, 0, MAP_W, MAP_H);
    this.drawBackdrop(g, v);
    this.drawBodies(g, v, f, init);
    this.drawRoute(g, v, f, init);
    this.drawRocket(g, v, f);
    const dest = init.world.planets.find((p) => p.id === init.world.destination_id);
    if (dest) {
      const b = bearing(rp, dest.pos);
      const txt = `${dest.name.toUpperCase()} ${Math.max(0, b.dist - dest.radius).toFixed(0)} u · BRG ${b.deg.toFixed(0).padStart(3, '0')}°`;
      if (txt !== this.foot) { this.foot = txt; this.footEl.textContent = txt; }
    }
  }

  private drawBackdrop(g: CanvasRenderingContext2D, v: MapView): void {
    const grd = g.createRadialGradient(MAP_W / 2, MAP_H / 2, 10, MAP_W / 2, MAP_H / 2, MAP_W * 0.62);
    grd.addColorStop(0, 'rgba(8, 24, 36, 0.92)'); grd.addColorStop(1, 'rgba(2, 6, 10, 0.96)');
    g.fillStyle = grd; g.fillRect(0, 0, MAP_W, MAP_H);
    const step = v.mode === 'sector' ? 1000 : 250;
    g.strokeStyle = 'rgba(61, 224, 255, 0.07)'; g.lineWidth = 1; g.beginPath();
    const x0 = Math.floor((v.ox - MAP_W / 2 / v.scale) / step) * step, x1 = v.ox + MAP_W / 2 / v.scale;
    for (let x = x0; x <= x1; x += step) { const sx = Math.round(MAP_W / 2 + (x - v.ox) * v.scale) + 0.5; g.moveTo(sx, 0); g.lineTo(sx, MAP_H); }
    const y0 = Math.floor((v.oy - MAP_H / 2 / v.scale) / step) * step, y1 = v.oy + MAP_H / 2 / v.scale;
    for (let y = y0; y <= y1; y += step) { const sy = Math.round(MAP_H / 2 - (y - v.oy) * v.scale) + 0.5; g.moveTo(0, sy); g.lineTo(MAP_W, sy); }
    g.stroke();
    if (v.mode === 'local') { // range rings around the rocket
      g.strokeStyle = 'rgba(61, 224, 255, 0.12)'; g.setLineDash([2, 4]);
      for (const r of [500, 1000]) { g.beginPath(); g.arc(MAP_W / 2, MAP_H / 2, r * v.scale, 0, Math.PI * 2); g.stroke(); }
      g.setLineDash([]);
    }
  }

  private drawBodies(g: CanvasRenderingContext2D, v: MapView, f: FrameMsg, init: InitMsg): void {
    const w = init.world;
    g.font = '8px ui-monospace, Menlo, Consolas, monospace'; g.textBaseline = 'middle'; g.textAlign = 'center';
    // gravity wells first (underneath)
    w.planets.forEach((p, i) => {
      const [sx, sy] = toScreen(v, p.pos); const inside = f.pull.planets[i] > 0;
      g.beginPath(); g.arc(sx, sy, p.grav_radius * v.scale, 0, Math.PI * 2);
      g.fillStyle = inside ? 'rgba(255, 176, 32, 0.10)' : 'rgba(61, 224, 255, 0.035)'; g.fill();
      g.strokeStyle = inside ? 'rgba(255, 176, 32, 0.6)' : 'rgba(61, 224, 255, 0.22)'; g.lineWidth = 1; g.setLineDash([3, 3]); g.stroke(); g.setLineDash([]);
    });
    w.black_holes.forEach((b, i) => {
      const [sx, sy] = toScreen(v, b.pos); const inside = f.pull.black_holes[i] > 0;
      g.beginPath(); g.arc(sx, sy, b.grav_radius * v.scale, 0, Math.PI * 2);
      g.fillStyle = inside ? 'rgba(255, 70, 48, 0.14)' : 'rgba(255, 70, 48, 0.045)'; g.fill();
      g.strokeStyle = inside ? 'rgba(255, 70, 48, 0.85)' : 'rgba(255, 70, 48, 0.35)'; g.setLineDash([3, 3]); g.stroke(); g.setLineDash([]);
    });
    // planets
    w.planets.forEach((p) => {
      const [sx, sy] = toScreen(v, p.pos); const r = Math.max(3, p.radius * v.scale);
      const grd = g.createRadialGradient(sx - r * 0.35, sy - r * 0.35, r * 0.1, sx, sy, r);
      grd.addColorStop(0, p.palette.accent); grd.addColorStop(1, p.palette.base);
      g.beginPath(); g.arc(sx, sy, r, 0, Math.PI * 2); g.fillStyle = grd; g.fill();
      g.strokeStyle = p.palette.rim; g.lineWidth = 1; g.globalAlpha = 0.9; g.stroke(); g.globalAlpha = 1;
      const isDest = p.id === w.destination_id;
      if (isDest) { // landing beacon: diamond bracket
        g.strokeStyle = GN; g.lineWidth = 1.2; const d = r + 5;
        g.beginPath(); g.moveTo(sx, sy - d); g.lineTo(sx + d, sy); g.lineTo(sx, sy + d); g.lineTo(sx - d, sy); g.closePath(); g.stroke();
      }
      if (v.mode === 'sector' || r > 10) {
        g.fillStyle = isDest ? GN : 'rgba(212, 243, 255, 0.8)';
        g.fillText(p.name.toUpperCase(), sx, sy + r + (isDest ? 11 : 8));
      }
    });
    w.black_holes.forEach((b) => {
      const [sx, sy] = toScreen(v, b.pos);
      const ring = Math.max(5, b.disk_outer * 0.5 * v.scale);
      g.beginPath(); g.arc(sx, sy, ring, 0, Math.PI * 2);
      g.strokeStyle = 'rgba(255, 150, 70, 0.75)'; g.lineWidth = Math.max(1.5, ring * 0.22); g.globalAlpha = 0.55; g.stroke(); g.globalAlpha = 1;
      g.beginPath(); g.arc(sx, sy, Math.max(2.5, b.kill_radius * v.scale), 0, Math.PI * 2); g.fillStyle = '#000'; g.fill();
      g.strokeStyle = '#ff8a4a'; g.lineWidth = 1; g.stroke();
      g.fillStyle = RD; g.fillText(b.name.toUpperCase() + ' ⚠', sx, sy + ring + 8);
    });
    // stations
    f.stations.forEach((s, i) => {
      const st = w.stations[i]; if (!st) return;
      const parent = w.planets.find((p) => p.id === st.parent_id);
      if (parent && v.mode === 'local') {
        const [px, py] = toScreen(v, parent.pos);
        g.strokeStyle = 'rgba(61, 224, 255, 0.25)'; g.setLineDash([1, 3]); g.beginPath(); g.arc(px, py, st.orbit_radius * v.scale, 0, Math.PI * 2); g.stroke(); g.setLineDash([]);
      }
      const [sx, sy] = toScreen(v, s.pos); const d = v.mode === 'sector' ? 3 : 4;
      g.fillStyle = s.used ? 'rgba(130, 150, 160, 0.85)' : CY; g.strokeStyle = s.used ? 'rgba(130, 150, 160, 0.85)' : CY; g.lineWidth = 1;
      g.beginPath(); g.moveTo(sx, sy - d); g.lineTo(sx + d, sy); g.lineTo(sx, sy + d); g.lineTo(sx - d, sy); g.closePath(); g.fill();
      if (s.in_dock_zone) { g.beginPath(); g.arc(sx, sy, d + 4, 0, Math.PI * 2); g.strokeStyle = GN; g.stroke(); }
      if (v.mode === 'local') { g.fillStyle = s.used ? 'rgba(130,150,160,.9)' : CY; g.fillText(st.name.split(' ')[0].toUpperCase(), sx, sy - d - 6); }
    });
    // meteoroids (local only: they are only worth knowing about when close)
    if (v.mode === 'local') {
      g.fillStyle = 'rgba(255, 110, 70, 0.9)';
      for (const m of f.meteoroids) {
        const [sx, sy] = toScreen(v, [m[0], m[1]]);
        if (sx < -4 || sx > MAP_W + 4 || sy < -4 || sy > MAP_H + 4) continue;
        g.fillRect(Math.round(sx) - 1, Math.round(sy) - 1, 3, 3);
      }
    }
  }

  private drawRoute(g: CanvasRenderingContext2D, v: MapView, f: FrameMsg, init: InitMsg): void {
    // flown trail (sector view)
    if (v.mode === 'sector' && this.trail.length > 1) {
      g.strokeStyle = 'rgba(53, 240, 154, 0.55)'; g.lineWidth = 1.2; g.beginPath();
      this.trail.forEach((p, i) => { const [sx, sy] = toScreen(v, p); if (i) g.lineTo(sx, sy); else g.moveTo(sx, sy); });
      const [rx, ry] = toScreen(v, f.rocket.pos); g.lineTo(rx, ry); g.stroke();
    }
    // Nav-Oracle plan
    const o = f.oracle;
    if (o.path.length > 1 && (o.state === 'ready' || o.state === 'running')) {
      g.strokeStyle = AM; g.lineWidth = 1.5; g.setLineDash([4, 3]); g.beginPath();
      o.path.forEach((p, i) => { const [sx, sy] = toScreen(v, p); if (i) g.lineTo(sx, sy); else g.moveTo(sx, sy); });
      g.stroke(); g.setLineDash([]);
      const [gx, gy] = toScreen(v, o.goal);
      g.strokeStyle = AM; g.beginPath(); g.arc(gx, gy, 4, 0, Math.PI * 2); g.stroke();
    }
    // pointer to the destination
    const dest = init.world.planets.find((p) => p.id === init.world.destination_id);
    if (!dest) return;
    const [dx, dy] = toScreen(v, dest.pos);
    const [rx, ry] = toScreen(v, f.rocket.pos);
    if (v.mode === 'sector') {
      g.strokeStyle = 'rgba(53, 240, 154, 0.35)'; g.lineWidth = 1; g.setLineDash([2, 5]);
      g.beginPath(); g.moveTo(rx, ry); g.lineTo(dx, dy); g.stroke(); g.setLineDash([]);
    } else if (dx < 8 || dx > MAP_W - 8 || dy < 8 || dy > MAP_H - 8) {
      const [ex, ey] = edgePoint(dx, dy);
      const a = Math.atan2(dy - MAP_H / 2, dx - MAP_W / 2);
      g.save(); g.translate(ex, ey); g.rotate(a); g.fillStyle = GN;
      g.beginPath(); g.moveTo(6, 0); g.lineTo(-4, 4.5); g.lineTo(-4, -4.5); g.closePath(); g.fill(); g.restore();
    }
  }

  private drawRocket(g: CanvasRenderingContext2D, v: MapView, f: FrameMsg): void {
    const r = f.rocket; const [sx, sy] = toScreen(v, r.pos);
    const sp = Math.hypot(r.vel[0], r.vel[1]);
    if (sp > 1) { // velocity vector: ~4 s of travel at the current speed, capped
      const len = Math.min(60, sp * 4 * v.scale + 8);
      g.strokeStyle = CY; g.lineWidth = 1.2; g.beginPath(); g.moveTo(sx, sy);
      g.lineTo(sx + (r.vel[0] / sp) * len, sy - (r.vel[1] / sp) * len); g.stroke();
    }
    g.save(); g.translate(sx, sy); g.rotate(-r.angle);
    g.fillStyle = r.fuel_frac < 0.2 ? RD : '#ffffff'; g.strokeStyle = '#04141c'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, -7); g.lineTo(4.5, 5); g.lineTo(0, 2.5); g.lineTo(-4.5, 5); g.closePath(); g.fill(); g.stroke();
    g.restore();
    const pulse = 8 + 3 * Math.sin(performance.now() / 250);
    g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 1; g.beginPath(); g.arc(sx, sy, pulse, 0, Math.PI * 2); g.stroke();
  }
}
