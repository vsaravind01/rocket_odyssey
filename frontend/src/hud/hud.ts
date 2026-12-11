import type { FrameEvent, FrameMsg, InitMsg } from '../net/protocol';
import type { LinkStatus } from '../net/socket';
import { PHASE_LABEL, eventToast, tolClass, tolMarkerPct } from './events';
import { MathHud } from './mathhud';
import { Minimap } from './minimap';
import './style.css';

const $ = <T extends HTMLElement>(root: ParentNode, id: string) => root.querySelector<T>('#' + id)!;

export class Hud {
  private init: InitMsg | null = null;
  private math: MathHud;
  private map: Minimap;
  private root: HTMLElement;
  private cache = new Map<HTMLElement, string>();
  private ctrlTimer = 0; private ctrlStarted = false;
  private el: Record<string, HTMLElement> = {};
  private lastOutcome: string | null = null;
  private toastBox: HTMLElement;

  constructor(root: HTMLElement, private replay: boolean) {
    this.root = root;
    root.innerHTML = `
      <div class="panel" id="p-mission"><h4>MISSION</h4><div id="phase">—</div><div id="objective"></div><div id="clock"></div></div>
      <div class="panel" id="p-status"><div id="device"><i></i><span id="device-name">KEYBOARD</span></div><div id="status-line"></div><div id="demo-badge">DEMO · F / R1 = REFUEL</div></div>
      <div class="panel" id="p-vitals">
        <h4>VITALS</h4>
        <div class="bar" id="fuel-bar"><span class="lbl">FUEL</span><div class="track"><div class="fill" id="fuel-fill"></div><div class="ticks"></div></div><span class="val num" id="fuel-val"></span></div>
        <div class="bar" id="hull-bar"><span class="lbl">HULL</span><div class="track"><div class="fill" id="hull-fill"></div><div class="ticks"></div></div><span class="val num" id="hull-val"></span></div>
      </div>
      <div class="panel" id="p-flight">
        <div class="read"><div class="lbl">SPEED</div><div class="big num"><span id="speed">0</span><span class="unit">u/s</span></div>
          <div class="lbl" style="margin-top:6px">STEER</div><div id="steer"><div id="steer-needle"></div></div></div>
        <div class="read"><div class="lbl">ALTITUDE</div><div class="big num"><span id="alt">0</span><span class="unit">u</span></div>
          <div class="lbl" style="margin-top:6px">NEAREST</div><div class="num" id="near">—</div></div>
        <div class="read" style="min-width:34px"><div class="lbl">THR</div><div id="throttle"><div id="throttle-fill"></div></div></div>
      </div>
      <div class="panel" id="p-controls"><h4>CONTROLS</h4>
        <div class="row"><span><kbd>W</kbd><kbd>↑</kbd><kbd>SPACE</kbd></span><span class="dim">THROTTLE</span></div>
        <div class="row"><span><kbd>A</kbd><kbd>D</kbd><kbd>←</kbd><kbd>→</kbd></span><span class="dim">STEER</span></div>
        <div class="row"><span><kbd>SHIFT</kbd> hold</span><span class="dim">NAV-ORACLE</span></div>
        <div class="row"><span><kbd>M</kbd></span><span class="dim">MAP ZOOM</span></div>
        <div class="row"><span><kbd>TAB</kbd></span><span class="dim">PHYSIKA MATH</span></div>
        <div class="row"><span><kbd>R</kbd> <kbd>ESC</kbd></span><span class="dim">RESTART · MENU</span></div>
        <div class="row demo-row"><span><kbd>F</kbd> / R1</span><span class="dim">DEMO REFUEL</span></div></div>
      <div class="panel" id="p-landing"><h4>PRECISION LANDING</h4>
        <div class="grid"><div>
          <div class="tol" id="t-tilt"><span class="lbl">TILT</span><div class="gauge"><div class="zone"></div><div class="mark"></div></div><span class="v num"></span></div>
          <div class="tol" id="t-vx"><span class="lbl">VX</span><div class="gauge"><div class="zone"></div><div class="mark"></div></div><span class="v num"></span></div>
          <div class="tol" id="t-vy"><span class="lbl">VY</span><div class="gauge"><div class="zone"></div><div class="mark"></div></div><span class="v num"></span></div>
        </div><div class="num" id="l-info"></div></div>
        <div class="chips"><span class="chip" id="c-al">PAD ALIGNED</span><span class="chip" id="c-sp">SPEED OK</span></div></div>
      <div id="toasts"></div><div id="warn"></div><div id="touchdown">TOUCHDOWN</div>
      <div id="end"><div class="box"><h2 id="end-title"></h2><p id="end-sub"></p><div class="restart">PRESS R TO RESTART</div></div></div>
      <div id="link"><div class="box"><h3>LINK LOST</h3><p>waiting for Physika backend <span class="dots">…</span></p><p id="link-url" style="margin-top:8px;font-size:10px"></p></div></div>`;
    for (const id of ['phase', 'objective', 'clock', 'device', 'device-name', 'status-line', 'fuel-bar', 'fuel-fill', 'fuel-val', 'hull-bar', 'hull-fill',
      'hull-val', 'speed', 'alt', 'near', 'steer-needle', 'throttle-fill', 'p-controls', 'p-landing', 'l-info', 'c-al', 'c-sp', 'warn', 'touchdown',
      'end', 'end-title', 'end-sub', 'link', 'link-url', 't-tilt', 't-vx', 't-vy', 'demo-badge']) this.el[id] = $(root, id);
    this.toastBox = $(root, 'toasts');
    this.math = new MathHud(root);
    this.map = new Minimap(root);
    this.setLink(replay ? 'open' : 'connecting', '');
  }

  private set(el: HTMLElement, text: string): void {
    if (this.cache.get(el) !== text) { this.cache.set(el, text); el.textContent = text; }
  }
  private setCls(el: HTMLElement, cls: string, on: boolean): void {
    if (el.classList.contains(cls) !== on) el.classList.toggle(cls, on);
  }

  setInit(init: InitMsg): void {
    this.init = init;
    const dest = init.world.planets.find((p) => p.id === init.world.destination_id);
    this.set(this.el.objective, `Reach ${dest?.name ?? 'the destination'} and land on the beacon pad`);
    this.math.setInit(init); this.map.setInit(init);
    this.lastOutcome = null;
    this.setCls(this.el.end, 'on', false); this.setCls(this.el.touchdown, 'on', false);
    this.toastBox.innerHTML = '';
  }

  setLink(s: LinkStatus, url: string): void {
    this.setCls(this.el.link, 'on', s !== 'open');
    this.set(this.el['link-url'], url);
    const h4 = this.el.link.querySelector('h3')!;
    h4.textContent = s === 'connecting' ? 'CONNECTING' : 'LINK LOST';
  }

  get mathVisible(): boolean { return this.math.visible; }
  toggleMath(): boolean {
    const on = this.math.toggle();
    this.root.classList.toggle('math-on', on);      // the tall Physika panel takes the map's corner
    return on;
  }
  toggleMap(): string { return this.map.toggle(); }

  toast(text: string, kind: string = 'info'): void {
    const t = document.createElement('div'); t.className = `toast ${kind}`; t.textContent = text;
    this.toastBox.appendChild(t);
    while (this.toastBox.children.length > 5) this.toastBox.firstElementChild!.remove();
    window.setTimeout(() => t.classList.add('out'), 3200);
    window.setTimeout(() => t.remove(), 3800);
  }

  onEvent(ev: FrameEvent): void {
    const t = eventToast(ev, this.init);
    if (t) this.toast(t.text, t.kind);
    if (ev.type === 'touchdown') { this.el.touchdown.classList.remove('on'); void this.el.touchdown.offsetWidth; this.el.touchdown.classList.add('on'); }
    if (ev.type === 'restart') {
      this.setCls(this.el.end, 'on', false); this.lastOutcome = null; this.map.reset();
      this.el['p-controls'].classList.remove('fade'); window.clearTimeout(this.ctrlTimer); this.ctrlStarted = false;
    }
  }

  update(f: FrameMsg, dt: number, link: LinkStatus): void {
    const r = f.rocket; const e = this.el;
    if (!this.ctrlStarted) {
      this.ctrlStarted = true;
      this.ctrlTimer = window.setTimeout(() => e['p-controls'].classList.add('fade'), 9000);
    }
    this.setCls(this.root, 'demo', f.demo);
    this.set(e.phase, PHASE_LABEL[f.phase] ?? f.phase.toUpperCase());
    const m = Math.floor(f.t / 60), s = Math.floor(f.t % 60);
    this.set(e.clock, `T+ ${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}  ·  TICK ${f.tick}`);
    const dualsense = f.input.device === 'dualsense';
    this.set(e['device-name'], dualsense ? 'DUALSENSE' : 'KEYBOARD');
    this.setCls(e.device, 'on', dualsense ? f.input.connected : true);
    this.set(e['status-line'], this.replay ? 'REPLAY MODE' : link === 'open' ? `PHYSIKA ${f.physika.step_ms.toFixed(2)} ms/step` : 'NO LINK');

    const fuel = Math.max(0, r.fuel_frac);
    e['fuel-fill'].style.width = `${(fuel * 100).toFixed(1)}%`;
    this.set(e['fuel-val'], `${(fuel * 100).toFixed(0)}%`);
    this.setCls(e['fuel-bar'], 'low', fuel < 0.20);
    const hull = Math.max(0, r.hull_frac);
    e['hull-fill'].style.width = `${(hull * 100).toFixed(1)}%`;
    this.set(e['hull-val'], `${(hull * 100).toFixed(0)}%`);
    this.setCls(e['hull-bar'], 'warn', hull < 0.5); this.setCls(e['hull-bar'], 'crit', hull < 0.25);

    this.set(e.speed, r.speed.toFixed(1)); this.set(e.alt, Math.max(0, r.altitude).toFixed(0));
    const nb = r.nearest.kind === 'black_hole' ? this.init?.world.black_holes[r.nearest.index]?.name : this.init?.world.planets[r.nearest.index]?.name;
    this.set(e.near, `${(nb ?? '?').toUpperCase()} ${r.nearest.dist.toFixed(0)}`);
    e['steer-needle'].style.left = `${50 + Math.max(-1, Math.min(1, r.steer)) * 50}%`;
    e['throttle-fill'].style.height = `${Math.max(0, Math.min(1, r.thrust)) * 100}%`;

    const playing = f.outcome === null && f.phase !== 'landed' && f.phase !== 'crashed' && f.phase !== 'swallowed' && f.phase !== 'destroyed';
    const noFuel = playing && r.fuel <= 0.001 && !r.on_ground;
    this.setCls(e.warn, 'on', noFuel); this.set(e.warn, noFuel ? 'NO FUEL — UNPOWERED FALL' : '');

    // landing panel
    const l = f.landing;
    const show = l.active && playing;
    this.setCls(e['p-landing'], 'on', show);
    if (show) {
      this.tol(e['t-tilt'], l.tilt_deg, l.max_tilt_deg, `${l.tilt_deg.toFixed(1)}° / ${l.max_tilt_deg.toFixed(0)}°`);
      this.tol(e['t-vx'], l.vx, l.safe_vx, `${l.vx.toFixed(1)} / ${l.safe_vx.toFixed(0)}`);
      this.tol(e['t-vy'], l.vy, l.safe_vy, `${l.vy.toFixed(1)} / ${l.safe_vy.toFixed(0)}`);
      this.set(e['l-info'], `ALT ${l.altitude.toFixed(1)} u\nPAD ${l.pad ? l.pad.dist.toFixed(0) : '?'} u\nFUEL ${(fuel * 100).toFixed(0)}%`);
      e['l-info'].style.whiteSpace = 'pre';
      this.setCls(e['c-al'], 'on', l.aligned); this.setCls(e['c-sp'], 'on', l.speed_ok);
    }

    // end overlay
    if (f.outcome && f.outcome !== this.lastOutcome) {
      this.lastOutcome = f.outcome;
      const good = f.outcome === 'landed';
      e.end.className = 'on ' + (good ? 'good' : 'bad');
      const bh = f.rocket.nearest.kind === 'black_hole' ? this.init?.world.black_holes[f.rocket.nearest.index]?.name : undefined;
      const title: Record<string, [string, string]> = {
        landed: ['TOUCHDOWN — MISSION SUCCESS', 'precision landing achieved'],
        crashed: ['IMPACT — VEHICLE LOST', 'landing envelope exceeded'],
        swallowed: ['EVENT HORIZON', `swallowed by ${bh ?? 'the singularity'}`],
        destroyed: ['HULL DESTROYED', 'meteoroid damage exceeded limits'],
      };
      this.set(e['end-title'], title[f.outcome][0]); this.set(e['end-sub'], title[f.outcome][1]);
    } else if (!f.outcome && this.lastOutcome) { this.lastOutcome = null; this.setCls(e.end, 'on', false); }
    this.math.update(f, dt);
    this.map.update(f, dt);
  }

  private tol(row: HTMLElement, v: number, limit: number, label: string): void {
    row.className = `tol ${tolClass(v, limit)}`;
    (row.querySelector('.mark') as HTMLElement).style.left = `${tolMarkerPct(v, limit)}%`;
    this.set(row.querySelector('.v') as HTMLElement, label);
  }

  dispose(): void { window.clearTimeout(this.ctrlTimer); }
}
