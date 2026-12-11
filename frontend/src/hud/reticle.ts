// Screen-space vector reticles drawn over the WebGL canvas (rocket brackets, velocity + gravity vectors, labels).
import * as THREE from 'three';
import type { FrameMsg, InitMsg } from '../net/protocol';

const CY = '#3de0ff', AM = '#ffb020', GN = '#35f09a';

export class Reticle {
  private cv: HTMLCanvasElement; private g: CanvasRenderingContext2D;
  private v = new THREE.Vector3();
  w = 1; h = 1; dpr = 1;

  constructor(cv: HTMLCanvasElement) { this.cv = cv; this.g = cv.getContext('2d')!; }

  resize(w: number, h: number, dpr: number): void {
    this.w = w; this.h = h; this.dpr = dpr;
    this.cv.width = Math.round(w * dpr); this.cv.height = Math.round(h * dpr);
  }

  private proj(x: number, y: number, cam: THREE.PerspectiveCamera): [number, number, boolean] {
    this.v.set(x, y, 0).project(cam);
    return [(this.v.x * 0.5 + 0.5) * this.w, (1 - (this.v.y * 0.5 + 0.5)) * this.h, this.v.z < 1];
  }

  draw(cam: THREE.PerspectiveCamera, f: FrameMsg, init: InitMsg, time: number, showGravityNum: boolean): void {
    const g = this.g; g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); g.clearRect(0, 0, this.w, this.h);
    const r = f.rocket; const dead = f.outcome === 'crashed' || f.outcome === 'destroyed' || f.outcome === 'swallowed';
    const pxPerU = this.h / (2 * Math.max(1, cam.position.z) * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)));
    g.font = '10px ui-monospace, Menlo, Consolas, monospace'; g.textBaseline = 'middle';

    // ---- world body labels ----
    const label = (x: number, y: number, name: string, sub: string, rad: number, col: string) => {
      const [sx, sy, ok] = this.proj(x, y, cam);
      if (!ok || sx < -50 || sx > this.w + 50 || sy < -50 || sy > this.h + 50) return;
      const rp = rad * pxPerU; if (rp > this.h * 0.9) return;
      g.fillStyle = col; g.globalAlpha = 0.85; g.textAlign = 'center';
      g.fillText(name.toUpperCase(), sx, sy - Math.min(rp, this.h) - 16); g.globalAlpha = 0.5; g.fillText(sub, sx, sy - Math.min(rp, this.h) - 4);
      g.globalAlpha = 1;
    };
    init.world.planets.forEach((p, i) => {
      if (p.id === init.world.earth_id && r.altitude < 250) return;
      const d = Math.hypot(r.pos[0] - p.pos[0], r.pos[1] - p.pos[1]);
      label(p.pos[0], p.pos[1], p.name + (p.id === init.world.destination_id ? ' ◆ DEST' : ''), `${Math.max(0, d - p.radius).toFixed(0)} u`, p.radius, f.pull.planets[i] > 0 ? AM : CY);
    });
    init.world.black_holes.forEach((b, i) => {
      const d = Math.hypot(r.pos[0] - b.pos[0], r.pos[1] - b.pos[1]);
      label(b.pos[0], b.pos[1], b.name + ' ⚠', `${Math.max(0, d - b.kill_radius).toFixed(0)} u`, b.disk_outer * 0.6, f.pull.black_holes[i] > 0 ? '#ff6a4a' : AM);
    });
    f.stations.forEach((s, i) => {
      const st = init.world.stations[i]; if (!st) return;
      const [sx, sy, ok] = this.proj(s.pos[0], s.pos[1], cam); if (!ok) return;
      const R = st.dock_radius * pxPerU;
      g.strokeStyle = s.used ? 'rgba(100,130,150,.5)' : CY; g.globalAlpha = 0.8; g.lineWidth = 1;
      bracket(g, sx, sy, Math.max(10, R * 0.28), 0);
      g.fillStyle = s.used ? 'rgba(130,150,160,.8)' : CY; g.textAlign = 'left';
      g.fillText(`${st.name.toUpperCase()}${s.used ? ' [USED]' : ''}`, sx + Math.max(14, R * 0.3), sy - 4);
      g.globalAlpha = 0.55; g.fillText(`d ${s.dist.toFixed(0)}  rel ${s.rel_speed.toFixed(1)}/${st.safe_rel_speed}`, sx + Math.max(14, R * 0.3), sy + 8);
      g.globalAlpha = 1;
    });
    // destination pointer when off-screen
    const destIdx = init.world.planets.findIndex((p) => p.id === init.world.destination_id);
    const dp = init.world.planets[destIdx];
    if (dp && !dead) {
      const [sx, sy, ok] = this.proj(dp.pos[0], dp.pos[1], cam);
      const off = !ok || sx < 20 || sx > this.w - 20 || sy < 20 || sy > this.h - 20;
      if (off && f.phase === 'space') edgeArrow(g, this.w, this.h, sx, sy, ok, dp.name.toUpperCase(), AM);
    }
    // landing pad marker
    const lp = f.landing.pad;
    if (lp && f.landing.active) {
      const [sx, sy] = this.proj(lp.pos[0], lp.pos[1], cam);
      g.strokeStyle = f.landing.aligned && f.landing.speed_ok ? GN : AM; g.lineWidth = 1.2;
      bracket(g, sx, sy - 6, 18, time * 0.5);
      g.fillStyle = g.strokeStyle; g.textAlign = 'center'; g.fillText(`PAD  ${lp.dist.toFixed(0)} u`, sx, sy - 34);
    }

    if (dead) return;
    // ---- rocket reticle ----
    const [rx, ry, rok] = this.proj(r.pos[0], r.pos[1], cam);
    if (!rok) return;
    const vp = this.proj(r.pos[0] + 1, r.pos[1], cam); const upx = Math.hypot(vp[0] - rx, vp[1] - ry); // px per world unit at the rocket
    const sz = Math.max(26, 8 * upx);
    g.strokeStyle = CY; g.lineWidth = 1; g.globalAlpha = 0.75;
    bracket(g, rx, ry, sz, 0);
    // velocity vector (cyan, dashed) -- direction from backend vel, length ~ speed
    const sp = Math.hypot(r.vel[0], r.vel[1]);
    if (sp > 0.5) {
      const ahead = this.proj(r.pos[0] + (r.vel[0] / sp), r.pos[1] + (r.vel[1] / sp), cam);
      let dx = ahead[0] - rx, dy = ahead[1] - ry; const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
      const L = Math.min(150, 26 + sp * 3.2);
      g.setLineDash([5, 4]); g.strokeStyle = CY; g.beginPath(); g.moveTo(rx + dx * sz, ry + dy * sz); g.lineTo(rx + dx * (sz + L), ry + dy * (sz + L)); g.stroke();
      g.setLineDash([]); arrowHead(g, rx + dx * (sz + L), ry + dy * (sz + L), dx, dy, 7, CY);
      g.fillStyle = CY; g.textAlign = 'left'; g.fillText(`V ${sp.toFixed(1)}`, rx + dx * (sz + L) + 8, ry + dy * (sz + L));
    }
    // gravity vector (amber) -- from forces.gravity
    const gm = f.forces.gravity_mag;
    if (gm > 1e-4) {
      const gx = f.forces.gravity[0] / gm, gy = f.forces.gravity[1] / gm;
      const ahead = this.proj(r.pos[0] + gx, r.pos[1] + gy, cam);
      let dx = ahead[0] - rx, dy = ahead[1] - ry; const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
      const L = Math.min(120, 22 + Math.log10(1 + gm * 12) * 30);
      g.strokeStyle = AM; g.lineWidth = 2; g.globalAlpha = 0.95;
      g.beginPath(); g.moveTo(rx + dx * sz * 0.6, ry + dy * sz * 0.6); g.lineTo(rx + dx * (sz * 0.6 + L), ry + dy * (sz * 0.6 + L)); g.stroke();
      arrowHead(g, rx + dx * (sz * 0.6 + L), ry + dy * (sz * 0.6 + L), dx, dy, 8, AM);
      g.fillStyle = AM; g.textAlign = 'left';
      g.fillText(showGravityNum ? `g (${f.forces.gravity[0].toFixed(2)}, ${f.forces.gravity[1].toFixed(2)})` : `g ${gm.toFixed(2)}`, rx + dx * (sz * 0.6 + L) + 8, ry + dy * (sz * 0.6 + L) + 10);
    }
    g.globalAlpha = 1;
  }
}

function bracket(g: CanvasRenderingContext2D, x: number, y: number, s: number, rot: number): void {
  g.save(); g.translate(x, y); g.rotate(rot);
  const a = s * 0.45;
  g.beginPath();
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    g.moveTo(sx * s, sy * (s - a)); g.lineTo(sx * s, sy * s); g.lineTo(sx * (s - a), sy * s);
  }
  g.stroke(); g.restore();
}
function arrowHead(g: CanvasRenderingContext2D, x: number, y: number, dx: number, dy: number, s: number, col: string): void {
  g.fillStyle = col; g.beginPath(); g.moveTo(x + dx * s * 0.6, y + dy * s * 0.6);
  g.lineTo(x - dx * s * 0.6 - dy * s * 0.6, y - dy * s * 0.6 + dx * s * 0.6); g.lineTo(x - dx * s * 0.6 + dy * s * 0.6, y - dy * s * 0.6 - dx * s * 0.6); g.closePath(); g.fill();
}
function edgeArrow(g: CanvasRenderingContext2D, W: number, H: number, sx: number, sy: number, ok: boolean, name: string, col: string): void {
  let dx = sx - W / 2, dy = sy - H / 2; if (!ok) { dx = -dx; dy = -dy; }
  const a = Math.atan2(dy, dx); const m = 46;
  const t = Math.min((W / 2 - m) / Math.abs(Math.cos(a) || 1e-6), (H / 2 - m) / Math.abs(Math.sin(a) || 1e-6));
  const x = W / 2 + Math.cos(a) * t, y = H / 2 + Math.sin(a) * t;
  g.globalAlpha = 0.9; arrowHead(g, x, y, Math.cos(a), Math.sin(a), 12, col);
  g.fillStyle = col; g.textAlign = 'center'; g.fillText(name, x - Math.cos(a) * 30, y - Math.sin(a) * 30); g.globalAlpha = 1;
}
