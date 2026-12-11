import type { FrameMsg, InitMsg } from '../net/protocol';

export function fmtVal(v: unknown): string {
  if (typeof v === 'number') return Number.isFinite(v) ? v.toFixed(Math.abs(v) >= 100 ? 1 : 3) : String(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (Array.isArray(v)) {
    if (v.length <= 4 && v.every((x) => typeof x === 'number')) return '[' + (v as number[]).map((x) => x.toFixed(2)).join(', ') + ']';
    if (v.length > 0 && Array.isArray(v[0])) return `… ${v.length}×${(v[0] as unknown[]).length}`;
    return `… (${v.length})`;
  }
  if (v == null) return '—';
  return String(v).slice(0, 24);
}

export class MathHud {
  readonly el: HTMLElement;
  private modsEl: HTMLElement; private tensEl: HTMLElement; private kvEl: HTMLElement;
  private gcv: HTMLCanvasElement; private scv: HTMLCanvasElement; private gnum: HTMLElement; private oinfo: HTMLElement;
  private shape = ''; private acc = 0;
  visible = false;

  constructor(parent: HTMLElement) {
    this.el = document.createElement('div'); this.el.id = 'p-math'; this.el.className = 'panel';
    this.el.innerHTML = `
      <h4>PHYSIKA // LIVE MATH</h4>
      <div id="m-mods"></div>
      <div class="sec gforce"><canvas id="m-garrow" width="84" height="84"></canvas><div id="m-gnum"></div></div>
      <div class="sec"><div class="kv"><span class="dim">NAV-ORACLE  ∇ grad LOSS</span><b id="m-oinfo"></b></div>
        <canvas id="m-spark" width="328" height="58"></canvas></div>
      <div class="sec"><div class="dim">TENSORS</div><div class="tens" id="m-tens"></div></div>
      <div class="sec" id="m-kv"></div>`;
    parent.appendChild(this.el);
    this.modsEl = this.el.querySelector('#m-mods')!; this.tensEl = this.el.querySelector('#m-tens')!;
    this.kvEl = this.el.querySelector('#m-kv')!; this.gcv = this.el.querySelector('#m-garrow')!;
    this.scv = this.el.querySelector('#m-spark')!; this.gnum = this.el.querySelector('#m-gnum')!;
    this.oinfo = this.el.querySelector('#m-oinfo')!;
  }

  setInit(init: InitMsg): void {
    this.modsEl.innerHTML = init.physika.modules.map((m) =>
      `<div class="mod">■ ${esc(m.file)}</div>` + m.functions.map((f) =>
        `<div class="fn">ƒ ${esc(f.name)} <span class="dim">${esc(f.signature)}</span></div>` +
        f.shapes.map((s) => `<div class="shp">${esc(s)}</div>`).join('')).join('')).join('') || '<span class="dim">no modules reported</span>';
  }

  toggle(): boolean {
    this.visible = !this.visible; this.el.classList.toggle('on', this.visible); return this.visible;
  }

  update(f: FrameMsg, dt: number): void {
    if (!this.visible) return;
    this.acc += dt;
    drawArrow(this.gcv, f.forces.gravity, f.forces.gravity_mag);
    // text refresh at ~15 Hz
    if (this.acc < 1 / 15) { drawSpark(this.scv, f.oracle.loss_history.length ? f.oracle.loss_history : f.physika.oracle_loss_history); return; }
    this.acc = 0;
    const g = f.physika.net_force;
    this.gnum.innerHTML = `<div class="dim">NET GRAVITY  Fₙₑₜ / m</div>
      <div class="num">( ${g[0].toFixed(3)}, ${g[1].toFixed(3)} )</div><div class="num">|g| = ${f.forces.gravity_mag.toFixed(3)} u/s²</div>`;
    this.tensEl.innerHTML = f.physika.tensors.slice(0, 12).map((t) =>
      `<span>${esc(t.name)}</span><span>${esc(t.shape)}</span><span class="num">${esc(fmtVal(t.value))}</span>`).join('');
    const o = f.oracle;
    this.kvEl.innerHTML = [
      ['FUEL BURN', `${f.forces.burn_rate.toFixed(3)} /s`], ['THRUST ACCEL', `${f.forces.thrust_accel.toFixed(2)} u/s²`],
      ['DRAG', `${f.forces.drag_mag.toFixed(3)} u/s²  ρ=${f.forces.rho.toFixed(2)}`],
      ['world_step', `${f.physika.step_ms.toFixed(2)} ms`], ['TICK', `${f.tick}`],
    ].map(([k, v]) => `<div class="kv"><span class="dim">${k}</span><b class="num">${v}</b></div>`).join('');
    this.oinfo.textContent = `${o.state} · ${o.mode} · it ${o.iter} · L=${o.loss.toExponential(2)} · ${o.latency_ms.toFixed(1)}ms`;
    const shape = f.physika.oracle_shape; if (shape !== this.shape) this.shape = shape;
    drawSpark(this.scv, o.loss_history.length ? o.loss_history : f.physika.oracle_loss_history, shape);
  }
}

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);

function drawArrow(cv: HTMLCanvasElement, g: [number, number], mag: number): void {
  const x = cv.getContext('2d')!; const W = cv.width, H = cv.height, cx = W / 2, cy = H / 2;
  x.clearRect(0, 0, W, H);
  x.strokeStyle = 'rgba(61,224,255,.35)'; x.lineWidth = 1;
  x.beginPath(); x.arc(cx, cy, 36, 0, Math.PI * 2); x.stroke();
  x.beginPath(); x.moveTo(cx - 40, cy); x.lineTo(cx + 40, cy); x.moveTo(cx, cy - 40); x.lineTo(cx, cy + 40); x.stroke();
  const len = mag > 1e-6 ? Math.min(38, 8 + Math.log10(1 + mag * 10) * 18) : 0;
  if (len <= 0) return;
  const ux = g[0] / Math.hypot(g[0], g[1]), uy = -g[1] / Math.hypot(g[0], g[1]);
  const ex = cx + ux * len, ey = cy + uy * len;
  x.strokeStyle = '#ffb020'; x.fillStyle = '#ffb020'; x.lineWidth = 2;
  x.beginPath(); x.moveTo(cx, cy); x.lineTo(ex, ey); x.stroke();
  const a = Math.atan2(ey - cy, ex - cx);
  x.beginPath(); x.moveTo(ex, ey); x.lineTo(ex - Math.cos(a - 0.4) * 9, ey - Math.sin(a - 0.4) * 9);
  x.lineTo(ex - Math.cos(a + 0.4) * 9, ey - Math.sin(a + 0.4) * 9); x.closePath(); x.fill();
}

function drawSpark(cv: HTMLCanvasElement, hist: number[], shape = ''): void {
  const x = cv.getContext('2d')!; const W = cv.width, H = cv.height;
  x.clearRect(0, 0, W, H);
  x.strokeStyle = 'rgba(61,224,255,.2)'; x.lineWidth = 1; x.strokeRect(0.5, 0.5, W - 1, H - 1);
  x.fillStyle = 'rgba(111,148,166,.9)'; x.font = '9px ui-monospace, Menlo, monospace';
  if (hist.length < 2) { x.fillText('awaiting oracle … (hold SHIFT)', 8, H / 2 + 3); return; }
  const lg = hist.map((v) => Math.log10(Math.max(v, 1e-12)));
  let lo = Math.min(...lg), hi = Math.max(...lg); if (hi - lo < 0.3) { hi += 0.15; lo -= 0.15; }
  x.strokeStyle = '#3de0ff'; x.lineWidth = 1.6; x.beginPath();
  lg.forEach((v, i) => { const px = 4 + (i / (lg.length - 1)) * (W - 8); const py = H - 6 - ((v - lo) / (hi - lo)) * (H - 14); i ? x.lineTo(px, py) : x.moveTo(px, py); });
  x.stroke();
  const lastY = H - 6 - ((lg[lg.length - 1] - lo) / (hi - lo)) * (H - 14);
  x.fillStyle = '#35f09a'; x.beginPath(); x.arc(W - 4, lastY, 2.5, 0, Math.PI * 2); x.fill();
  x.fillStyle = 'rgba(111,148,166,.9)'; x.fillText(`log₁₀ loss  ${shape}`, 6, 10);
}
