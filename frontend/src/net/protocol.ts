// Types mirroring ../docs/PROTOCOL.md plus tolerant normalisation.
// Nothing here simulates anything; it only shapes data coming from the backend.

export type Vec2 = [number, number];

export interface Palette { base: string; accent: string; rim: string }
export interface PlanetInit {
  id: string; name: string; kind: 'earth' | 'gas' | 'rock' | 'ice' | 'destination' | string;
  pos: Vec2; radius: number; grav_radius: number; mass: number;
  atmosphere: { thickness: number; scale_height: number };
  palette: Palette; spin: number;
}
export interface BlackHoleInit {
  id: string; name: string; pos: Vec2; kill_radius: number; grav_radius: number; mass: number;
  disk_inner: number; disk_outer: number;
}
export interface StationInit {
  id: string; name: string; parent_id: string; orbit_radius: number; dock_radius: number;
  safe_rel_speed: number; refuel_frac: number;
}
export interface PhysikaFunction { name: string; signature: string; shapes: string[] }
export interface PhysikaModule { file: string; functions: PhysikaFunction[] }
export interface WorldInit {
  earth_id: string; destination_id: string;
  planets: PlanetInit[]; black_holes: BlackHoleInit[]; stations: StationInit[];
  launch: { pad_pos: Vec2; tower_offset: Vec2; tower_height: number };
  destination: {
    planet_id: string; pad_angle: number; pad_half_width: number;
    safe_vx: number; safe_vy: number; max_tilt_deg: number; approach_radius: number;
  };
  rocket: { length: number; radius: number; fuel_max: number; hull_max: number; thrust_max: number };
  meteoroid_count: number; meteoroid_radius: Vec2;
  dust: { per_hole: number };
}
export interface InitMsg {
  type: 'init'; tick_hz: number; world: WorldInit; physika: { modules: PhysikaModule[] };
}

export type Phase = 'launch' | 'space' | 'landing' | 'landed' | 'crashed' | 'swallowed' | 'destroyed';
export type Outcome = null | 'landed' | 'crashed' | 'swallowed' | 'destroyed';

export interface RocketState {
  pos: Vec2; vel: Vec2; angle: number; ang_vel: number; speed: number;
  fuel: number; fuel_frac: number; hull: number; hull_frac: number;
  thrust: number; steer: number; on_ground: boolean; ground_planet: number;
  altitude: number; nearest: { kind: 'planet' | 'black_hole'; index: number; dist: number };
}
export interface Forces {
  gravity: Vec2; gravity_mag: number; drag: Vec2; drag_mag: number;
  thrust_accel: number; burn_rate: number; rho: number;
}
export interface StationState {
  pos: Vec2; vel: Vec2; theta: number; dist: number; rel_speed: number;
  in_dock_zone: boolean; used: boolean;
}
export interface Oracle {
  state: 'idle' | 'running' | 'ready' | string; mode: string; iter: number; loss: number;
  loss_history: number[]; latency_ms: number; path: Vec2[]; goal: Vec2; fuel_cost: number;
}
export interface Landing {
  active: boolean; planet: number; altitude: number; vx: number; vy: number; tilt_deg: number;
  safe_vx: number; safe_vy: number; max_tilt_deg: number; aligned: boolean; speed_ok: boolean;
  pad: { pos: Vec2; normal_angle: number; dist: number } | null;
}
export interface FrameEvent { type: string; [k: string]: unknown }
export interface PhysikaTensor { name: string; shape: string; value: unknown }
export interface FrameMsg {
  type: 'frame'; tick: number; t: number; phase: Phase; outcome: Outcome;
  rocket: RocketState; forces: Forces;
  pull: { planets: number[]; black_holes: number[] };
  stations: StationState[];
  tether: { station: number; progress: number } | null;
  meteoroids: number[][]; dust: number[][];
  oracle: Oracle; landing: Landing;
  input: { device: string; connected: boolean; throttle: number; steer: number; l1: boolean; r1: boolean };
  demo: boolean;
  events: FrameEvent[];
  physika: {
    step_ms: number; net_force: Vec2; tensors: PhysikaTensor[];
    oracle_shape: string; oracle_loss_history: number[];
  };
}
export type ServerMessage = InitMsg | FrameMsg;

// ---------- tolerant helpers ----------
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
export function num(v: unknown, d = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}
function str(v: unknown, d = ''): string { return typeof v === 'string' ? v : d; }
function bool(v: unknown, d = false): boolean { return typeof v === 'boolean' ? v : d; }
function vec2(v: unknown, d: Vec2 = [0, 0]): Vec2 {
  return Array.isArray(v) && v.length >= 2 ? [num(v[0], d[0]), num(v[1], d[1])] : [d[0], d[1]];
}
function arr(v: unknown): unknown[] { return Array.isArray(v) ? v : []; }
function numArr(v: unknown): number[] { return arr(v).map((x) => num(x)); }
function obj(v: unknown): Obj { return isObj(v) ? v : {}; }

export function normalizeInit(raw: unknown): InitMsg | null {
  if (!isObj(raw)) return null;
  const w = obj(raw.world);
  const planets: PlanetInit[] = arr(w.planets).map((p, i) => {
    const o = obj(p); const pal = obj(o.palette); const atm = obj(o.atmosphere);
    return {
      id: str(o.id, `planet${i}`), name: str(o.name, str(o.id, `Planet ${i}`)), kind: str(o.kind, 'rock'),
      pos: vec2(o.pos), radius: num(o.radius, 100), grav_radius: num(o.grav_radius, num(o.radius, 100) * 3),
      mass: num(o.mass), atmosphere: { thickness: num(atm.thickness), scale_height: num(atm.scale_height, 30) },
      palette: { base: str(pal.base, '#556677'), accent: str(pal.accent, '#8899aa'), rim: str(pal.rim, '#aaccff') },
      spin: num(o.spin, 0.02),
    };
  });
  const holes: BlackHoleInit[] = arr(w.black_holes).map((p, i) => {
    const o = obj(p);
    const kill = num(o.kill_radius, 40);
    return {
      id: str(o.id, `hole${i}`), name: str(o.name, str(o.id, `Hole ${i}`)), pos: vec2(o.pos), kill_radius: kill,
      grav_radius: num(o.grav_radius, kill * 12), mass: num(o.mass),
      disk_inner: num(o.disk_inner, kill * 1.4), disk_outer: num(o.disk_outer, kill * 7),
    };
  });
  const stations: StationInit[] = arr(w.stations).map((p, i) => {
    const o = obj(p);
    return {
      id: str(o.id, `station${i}`), name: str(o.name, str(o.id, `Station ${i}`)), parent_id: str(o.parent_id),
      orbit_radius: num(o.orbit_radius, 200), dock_radius: num(o.dock_radius, 40),
      safe_rel_speed: num(o.safe_rel_speed, 15), refuel_frac: num(o.refuel_frac, 0.4),
    };
  });
  const l = obj(w.launch); const d = obj(w.destination); const r = obj(w.rocket); const du = obj(w.dust);
  const phys = obj(raw.physika);
  const modules: PhysikaModule[] = arr(phys.modules).map((m) => {
    const o = obj(m);
    return {
      file: str(o.file, '?'),
      functions: arr(o.functions).map((f) => {
        const fo = obj(f);
        return { name: str(fo.name, '?'), signature: str(fo.signature), shapes: arr(fo.shapes).map((s) => String(s)) };
      }),
    };
  });
  return {
    type: 'init', tick_hz: num(raw.tick_hz, 60),
    world: {
      earth_id: str(w.earth_id, 'earth'), destination_id: str(w.destination_id, 'halcyon'),
      planets, black_holes: holes, stations,
      launch: { pad_pos: vec2(l.pad_pos), tower_offset: vec2(l.tower_offset, [-26, 0]), tower_height: num(l.tower_height, 70) },
      destination: {
        planet_id: str(d.planet_id, str(w.destination_id, 'halcyon')), pad_angle: num(d.pad_angle),
        pad_half_width: num(d.pad_half_width, 26), safe_vx: num(d.safe_vx, 6), safe_vy: num(d.safe_vy, 8),
        max_tilt_deg: num(d.max_tilt_deg, 12), approach_radius: num(d.approach_radius, 700),
      },
      rocket: {
        length: num(r.length, 16), radius: num(r.radius, 5.4), fuel_max: num(r.fuel_max, 150),
        hull_max: num(r.hull_max, 100), thrust_max: num(r.thrust_max, 18),
      },
      meteoroid_count: num(w.meteoroid_count), meteoroid_radius: vec2(w.meteoroid_radius, [3, 7]),
      dust: { per_hole: num(du.per_hole, 200) },
    },
    physika: { modules },
  };
}

const PHASES = new Set(['launch', 'space', 'landing', 'landed', 'crashed', 'swallowed', 'destroyed']);

export function normalizeFrame(raw: unknown): FrameMsg | null {
  if (!isObj(raw)) return null;
  const r = obj(raw.rocket); const f = obj(raw.forces); const pull = obj(raw.pull);
  const orc = obj(raw.oracle); const ld = obj(raw.landing); const inp = obj(raw.input);
  const ph = obj(raw.physika); const near = obj(r.nearest);
  const padRaw = ld.pad;
  const pad = isObj(padRaw)
    ? { pos: vec2(padRaw.pos), normal_angle: num(padRaw.normal_angle), dist: num(padRaw.dist) }
    : null;
  const tr = raw.tether;
  const phase = PHASES.has(str(raw.phase)) ? (raw.phase as Phase) : 'space';
  const oc = raw.outcome;
  const fuelFrac = num(r.fuel_frac, 1); const hullFrac = num(r.hull_frac, 1);
  return {
    type: 'frame', tick: num(raw.tick), t: num(raw.t), phase,
    outcome: oc === 'landed' || oc === 'crashed' || oc === 'swallowed' || oc === 'destroyed' ? oc : null,
    rocket: {
      pos: vec2(r.pos), vel: vec2(r.vel), angle: num(r.angle), ang_vel: num(r.ang_vel),
      speed: num(r.speed, Math.hypot(...vec2(r.vel))), fuel: num(r.fuel, fuelFrac * 100), fuel_frac: fuelFrac,
      hull: num(r.hull, hullFrac * 100), hull_frac: hullFrac, thrust: num(r.thrust), steer: num(r.steer),
      on_ground: bool(r.on_ground), ground_planet: num(r.ground_planet, -1), altitude: num(r.altitude),
      nearest: {
        kind: near.kind === 'black_hole' ? 'black_hole' : 'planet', index: num(near.index), dist: num(near.dist),
      },
    },
    forces: {
      gravity: vec2(f.gravity), gravity_mag: num(f.gravity_mag, Math.hypot(...vec2(f.gravity))),
      drag: vec2(f.drag), drag_mag: num(f.drag_mag), thrust_accel: num(f.thrust_accel),
      burn_rate: num(f.burn_rate), rho: num(f.rho),
    },
    pull: { planets: numArr(pull.planets), black_holes: numArr(pull.black_holes) },
    stations: arr(raw.stations).map((s) => {
      const o = obj(s);
      return {
        pos: vec2(o.pos), vel: vec2(o.vel), theta: num(o.theta), dist: num(o.dist), rel_speed: num(o.rel_speed),
        in_dock_zone: bool(o.in_dock_zone), used: bool(o.used),
      };
    }),
    tether: isObj(tr) ? { station: num(tr.station), progress: num(tr.progress) } : null,
    meteoroids: arr(raw.meteoroids).map(numArr),
    dust: arr(raw.dust).map(numArr),
    oracle: {
      state: str(orc.state, 'idle'), mode: str(orc.mode, 'escape'), iter: num(orc.iter), loss: num(orc.loss),
      loss_history: numArr(orc.loss_history), latency_ms: num(orc.latency_ms),
      path: arr(orc.path).map((p) => vec2(p)), goal: vec2(orc.goal), fuel_cost: num(orc.fuel_cost),
    },
    landing: {
      active: bool(ld.active), planet: num(ld.planet, -1), altitude: num(ld.altitude), vx: num(ld.vx), vy: num(ld.vy),
      tilt_deg: num(ld.tilt_deg), safe_vx: num(ld.safe_vx, 6), safe_vy: num(ld.safe_vy, 8),
      max_tilt_deg: num(ld.max_tilt_deg, 12), aligned: bool(ld.aligned), speed_ok: bool(ld.speed_ok), pad,
    },
    input: {
      device: str(inp.device, 'keyboard'), connected: bool(inp.connected), throttle: num(inp.throttle),
      steer: num(inp.steer), l1: bool(inp.l1), r1: bool(inp.r1),
    },
    demo: bool(raw.demo),
    events: arr(raw.events).filter(isObj).map((e) => e as FrameEvent).filter((e) => typeof e.type === 'string'),
    physika: {
      step_ms: num(ph.step_ms), net_force: vec2(ph.net_force, vec2(f.gravity)),
      tensors: arr(ph.tensors).map((t) => {
        const o = obj(t);
        return { name: str(o.name, '?'), shape: str(o.shape), value: o.value };
      }),
      oracle_shape: str(ph.oracle_shape), oracle_loss_history: numArr(ph.oracle_loss_history),
    },
  };
}

/** Parse one JSON text message or an already-decoded object. Returns null for unknown/invalid input. */
export function parseServerMessage(raw: unknown): ServerMessage | null {
  let v = raw;
  if (typeof raw === 'string') {
    try { v = JSON.parse(raw); } catch { return null; }
  }
  if (!isObj(v)) return null;
  if (v.type === 'init') return normalizeInit(v);
  if (v.type === 'frame') return normalizeFrame(v);
  return null;
}

/**
 * Robust recording loader. Accepts: a JSON array of messages (objects or JSON strings),
 * an object { messages | frames | records | data: [...] } (optionally with an `init`),
 * entries wrapped as { msg | message | data | payload: ... }, or NDJSON text.
 * Frames before the first init are dropped; unknown entries are skipped.
 */
export function parseRecording(input: unknown): ServerMessage[] {
  let v: unknown = input;
  if (typeof v === 'string') {
    const text = v.trim();
    try { v = JSON.parse(text); } catch {
      v = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
        try { return JSON.parse(l); } catch { return null; }
      });
    }
  }
  let list: unknown[] = [];
  if (Array.isArray(v)) list = v;
  else if (isObj(v)) {
    for (const k of ['messages', 'frames', 'records', 'data']) {
      if (Array.isArray(v[k])) { list = v[k] as unknown[]; break; }
    }
    if (isObj(v.init) && !list.some((m) => isObj(m) && m.type === 'init')) list = [v.init, ...list];
  }
  const out: ServerMessage[] = [];
  let haveInit = false;
  for (const entry of list) {
    let e = entry;
    if (isObj(e) && e.type === undefined) {
      for (const k of ['msg', 'message', 'data', 'payload']) {
        if (e[k] !== undefined) { e = e[k]; break; }
      }
    }
    const m = parseServerMessage(e);
    if (!m) continue;
    if (m.type === 'init') haveInit = true;
    else if (!haveInit) continue;
    out.push(m);
  }
  return out;
}
