// Camera rig: ground-observer -> velocity-lookahead follow -> landing view. Pure maths + a small stateful rig.
import { smoothstep } from '../scene/sky';

export type V2 = [number, number];
export interface V3 { x: number; y: number; z: number }

export const FOV_DEG = 50;
export const TAN_HALF_FOV = Math.tan((FOV_DEG * Math.PI) / 360);

const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Frame-rate independent exponential smoothing: returns the new value moving a -> b. */
export function damp(a: number, b: number, lambda: number, dt: number): number {
  return lerp(a, b, 1 - Math.exp(-lambda * dt));
}

export function wrapAngle(a: number): number {
  a = (a + Math.PI) % (2 * Math.PI);
  if (a < 0) a += 2 * Math.PI;
  return a - Math.PI;
}
export function lerpAngle(a: number, b: number, t: number): number {
  return a + wrapAngle(b - a) * t;
}
export function dampAngle(a: number, b: number, lambda: number, dt: number): number {
  return lerpAngle(a, b, 1 - Math.exp(-lambda * dt));
}

/** World-units visible vertically at the focus plane while following, grows with speed (kept tighter than before so the
 *  rocket stays readable at cruise speed; the nav map covers the big picture). */
export function followViewHeight(speed: number): number {
  return clamp(140 + speed * 4.5, 140, 620);
}

/** Camera distance (z) that shows `viewHeight` world units vertically at z = 0. */
export function distForViewHeight(viewHeight: number): number {
  return viewHeight / 2 / TAN_HALF_FOV;
}

/** Look-ahead offset along velocity, capped to a fraction of the view height. */
export function lookahead(vel: V2, seconds: number, viewHeight: number, maxFrac = 0.3): V2 {
  const len = Math.hypot(vel[0], vel[1]);
  if (len < 1e-6) return [0, 0];
  const want = len * seconds;
  const cap = viewHeight * maxFrac;
  const k = Math.min(want, cap) / len;
  return [vel[0] * k, vel[1] * k];
}

export interface RigInput {
  rocketPos: V2; rocketVel: V2; speed: number; altitude: number;
  onEarthPad: boolean;            // nearest planet is earth and rocket is near the launch pad
  padPos: V2; towerOffset: V2;    // launch pad
  landing: { active: boolean; padPos: V2; normalAngle: number; dist: number } | null;
}

export interface Pose { pos: V3; look: V3; roll: number; viewHeight: number }

/** Target blend weights (before smoothing). ground in [0,1], landing in [0,1]. */
export function targetWeights(inp: RigInput): { ground: number; landing: number } {
  const ground = inp.onEarthPad ? 1 - smoothstep(22, 170, inp.altitude) : 0;
  const landing = inp.landing && inp.landing.active ? 1 : 0;
  return { ground, landing };
}

export function followPose(inp: RigInput): Pose {
  const vh = followViewHeight(inp.speed);
  const la = lookahead(inp.rocketVel, 0.9, vh);
  const lx = inp.rocketPos[0] + la[0]; const ly = inp.rocketPos[1] + la[1];
  return { pos: { x: lx, y: ly, z: distForViewHeight(vh) }, look: { x: lx, y: ly, z: 0 }, roll: 0, viewHeight: vh };
}

export function landingPose(inp: RigInput): Pose {
  const l = inp.landing!;
  const dist = Math.max(l.dist, 0);
  const vh = clamp(dist * 1.5 + 50, 70, 600);
  const t = 0.4;
  const lx = lerp(inp.rocketPos[0], l.padPos[0], t); const ly = lerp(inp.rocketPos[1], l.padPos[1], t);
  return {
    pos: { x: lx, y: ly, z: distForViewHeight(vh) }, look: { x: lx, y: ly, z: 0 },
    roll: l.normalAngle, viewHeight: vh,
  };
}

/** Ground observer: a person standing near the pad, eyes ~2u above ground, looking up at the rocket. */
export function groundPose(inp: RigInput): Pose {
  const rx = inp.rocketPos[0]; const ry = inp.rocketPos[1];
  const baseY = inp.padPos[1];
  const lookY = baseY + Math.max(16, (ry - baseY) * 0.65 + 14);
  const camX = inp.padPos[0] + 30 + (rx - inp.padPos[0]) * 0.2;
  const camY = baseY + 2.5 + Math.max(0, ry - baseY) * 0.12;
  return {
    pos: { x: camX, y: camY, z: 70 }, look: { x: inp.padPos[0] + inp.towerOffset[0] * 0.35 + (rx - inp.padPos[0]) * 0.6, y: lookY, z: 0 },
    roll: 0, viewHeight: 2 * 70 * TAN_HALF_FOV,
  };
}

export function blendPose(a: Pose, b: Pose, t: number): Pose {
  return {
    pos: { x: lerp(a.pos.x, b.pos.x, t), y: lerp(a.pos.y, b.pos.y, t), z: lerp(a.pos.z, b.pos.z, t) },
    look: { x: lerp(a.look.x, b.look.x, t), y: lerp(a.look.y, b.look.y, t), z: lerp(a.look.z, b.look.z, t) },
    roll: lerpAngle(a.roll, b.roll, t), viewHeight: lerp(a.viewHeight, b.viewHeight, t),
  };
}

export class CameraRig {
  wGround = 1; wLanding = 0;
  pose: Pose = { pos: { x: 34, y: 2.5, z: 70 }, look: { x: -9, y: 20, z: 0 }, roll: 0, viewHeight: 90 };
  private ready = false;

  /** Jump straight to the target (used on init / restart). */
  snap(): void { this.ready = false; }

  update(dt: number, inp: RigInput): Pose {
    dt = clamp(dt, 0, 0.1);
    const tw = targetWeights(inp);
    if (!this.ready) { this.wGround = tw.ground; this.wLanding = tw.landing; }
    const follow = followPose(inp);
    const target = (() => {
      let p = follow;
      if (inp.landing && inp.landing.active) p = blendPose(p, landingPose(inp), this.wLanding);
      return blendPose(p, groundPose(inp), this.wGround);
    })();
    if (!this.ready) {
      this.pose = blendPose(target, target, 0); this.ready = true;
      return this.pose;
    }
    this.wGround = damp(this.wGround, tw.ground, 1.6, dt);
    this.wLanding = damp(this.wLanding, tw.landing, 1.2, dt);
    // Smooth the pose itself (lookahead already inside target); ground view tracks tighter.
    const lam = lerp(3.2, 6, this.wGround);
    const p = this.pose;
    p.pos.x = damp(p.pos.x, target.pos.x, lam, dt);
    p.pos.y = damp(p.pos.y, target.pos.y, lam, dt);
    p.pos.z = damp(p.pos.z, target.pos.z, 2.2, dt);
    p.look.x = damp(p.look.x, target.look.x, lam, dt);
    p.look.y = damp(p.look.y, target.look.y, lam, dt);
    p.roll = dampAngle(p.roll, target.roll, 2.0, dt);
    p.viewHeight = damp(p.viewHeight, target.viewHeight, 2.2, dt);
    return p;
  }
}
