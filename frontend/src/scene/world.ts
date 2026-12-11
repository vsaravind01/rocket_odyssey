import * as THREE from 'three';
import type { FrameMsg, FrameEvent, InitMsg } from '../net/protocol';
import { SUN_DIR, type FrameCtx } from './common';
import { skyState, type RGB, type SkyState } from './sky';
import { Backdrop, Starfield } from './space';
import { Planets } from './planets';
import { BlackHoles } from './blackholes';
import { Meteoroids } from './meteoroids';
import { Stations } from './stations';
import { RocketView } from './rocket';
import { Fx } from './fx';
import { PadScene } from './pad';
import { LandingPad } from './landing';
import { OracleView } from './oracle';

const HIDDEN_PHASES = new Set(['crashed', 'destroyed', 'swallowed']);

function hexToRgb(h: string): RGB {
  const c = new THREE.Color(h); const s = { r: 0, g: 0, b: 0 }; c.getRGB(s, THREE.SRGBColorSpace); return [s.r, s.g, s.b];
}

export class World {
  readonly scene = new THREE.Scene();
  readonly backdrop = new Backdrop();
  readonly stars = new Starfield();
  readonly planets = new Planets();
  readonly holes = new BlackHoles();
  readonly meteors = new Meteoroids();
  readonly stations = new Stations();
  readonly rocket = new RocketView();
  readonly fx = new Fx();
  readonly pad = new PadScene();
  readonly landing = new LandingPad();
  readonly oracle = new OracleView();
  sky: SkyState = skyState(1, 0);
  private init: InitMsg | null = null;
  private earthIdx = 0; private destIdx = -1;
  private sun = new THREE.DirectionalLight(0xfff2e0, 3.0);
  private fill = new THREE.HemisphereLight(0x6f8fff, 0x1a1020, 0.35);

  constructor() {
    const s = this.scene;
    s.add(this.backdrop.mesh, this.stars.group, this.planets.group, this.holes.group, this.pad.group, this.landing.group,
      this.stations.group, this.meteors.group, this.oracle.group, this.rocket.group, this.fx.group);
    this.sun.position.copy(SUN_DIR).multiplyScalar(500);
    s.add(this.sun, this.fill);
  }

  build(init: InitMsg): void {
    this.init = init;
    this.earthIdx = Math.max(0, init.world.planets.findIndex((p) => p.id === init.world.earth_id));
    this.destIdx = init.world.planets.findIndex((p) => p.id === init.world.destination_id);
    this.planets.build(init); this.holes.build(init); this.stations.build(init);
    this.pad.build(init); this.landing.build(init);
    this.meteors.reset(); this.fx.reset();
  }

  hullHit(): void { this.rocket.flash = 1; }

  handleEvent(ev: FrameEvent, f: FrameMsg): void {
    switch (ev.type) {
      case 'meteoroid_hit': this.hullHit(); break;
      case 'crash': case 'destroyed':
        this.fx.explode(f.rocket.pos[0], f.rocket.pos[1], f.rocket.vel[0], f.rocket.vel[1]); break;
      case 'touchdown': {
        const p = f.landing.pad;
        this.fx.startCelebration(p ? p.pos[0] : f.rocket.pos[0], p ? p.pos[1] : f.rocket.pos[1], p ? p.normal_angle : 0);
        break;
      }
      case 'swallowed':
        this.fx.glow.emit({ x: f.rocket.pos[0], y: f.rocket.pos[1], life: 0.8, size0: 30, size1: 2, c0: [1, 0.7, 0.3], a0: 1 });
        break;
      case 'restart': this.fx.reset(); this.meteors.reset(); break;
      default: break;
    }
  }

  /** Tint the day sky using the nearest atmosphere-bearing planet's palette when it is not Earth. */
  private skyTint(f: FrameMsg): { top?: RGB; horizon?: RGB } | undefined {
    const n = f.rocket.nearest;
    if (!this.init || n.kind !== 'planet' || n.index === this.earthIdx) return undefined;
    const p = this.init.world.planets[n.index]; if (!p) return undefined;
    return { top: hexToRgb(p.palette.base), horizon: hexToRgb(p.palette.rim) };
  }

  update(f: FrameMsg, ctx: FrameCtx, camZ: number, roll: number, dpr: number): void {
    const init = this.init; if (!init) return;
    const { time, dt, camera } = ctx;
    this.sky = skyState(f.forces.rho, f.rocket.altitude, this.skyTint(f));
    this.backdrop.update(time, this.sky, camera.position.x, camera.position.y, roll, camera.aspect, ctx.viewHeight);
    this.stars.update(time, this.sky.space, camera.position.x, camera.position.y, camZ, dpr);
    // keep Earth's terrain from sliding under the pad while still on the ground phase
    const holdSpin = f.rocket.altitude < 400;
    this.planets.update(time, dt, camera.position, f.pull.planets, holdSpin, this.earthIdx);
    this.holes.update(time, f.dust, f.pull.black_holes, dpr);
    this.meteors.update(f.meteoroids);
    this.stations.update(time, f, f.rocket.pos);
    const hidden = HIDDEN_PHASES.has(f.phase) || f.outcome === 'crashed' || f.outcome === 'destroyed' || f.outcome === 'swallowed';
    this.rocket.update(f, time, dt, hidden);
    this.fx.update(f, dt, hidden);
    this.pad.update(time, dt, f, this.sky, f.rocket.nearest.kind === 'planet' && f.rocket.nearest.index === this.earthIdx);
    this.landing.update(time, f, init);
    this.oracle.update(f.oracle, time, dt, ctx.viewHeight);
    void this.destIdx;
  }

  holeScreenData(): { x: number; y: number; r: number }[] {
    return this.holes.views.map((v) => ({ x: v.data.pos[0], y: v.data.pos[1], r: v.data.kill_radius }));
  }
}
