import { describe, expect, it } from 'vitest';
import {
  CameraRig, damp, dampAngle, distForViewHeight, followViewHeight, groundPose, landingPose, lerpAngle, lookahead,
  targetWeights, wrapAngle, TAN_HALF_FOV, type RigInput,
} from '../src/camera/rig';

const base: RigInput = {
  rocketPos: [0, 6], rocketVel: [0, 0], speed: 0, altitude: 0, onEarthPad: true,
  padPos: [0, 0], towerOffset: [-26, 0], landing: null,
};

describe('camera rig maths', () => {
  it('damp converges monotonically and is frame-rate independent', () => {
    let a = 0; for (let i = 0; i < 60; i++) a = damp(a, 10, 3, 1 / 60);
    let b = 0; for (let i = 0; i < 30; i++) b = damp(b, 10, 3, 1 / 30);
    expect(a).toBeCloseTo(b, 6);
    expect(a).toBeGreaterThan(9);
    expect(damp(0, 10, 3, 0)).toBe(0);
  });
  it('angles wrap and interpolate the short way', () => {
    expect(wrapAngle(3 * Math.PI)).toBeCloseTo(-Math.PI, 6);
    expect(lerpAngle(3.0, -3.0, 0.5)).toBeCloseTo(Math.PI, 1);
    expect(Math.abs(dampAngle(3.0, -3.0, 5, 0.1))).toBeGreaterThan(3.0);
  });
  it('view height grows with speed and is bounded', () => {
    expect(followViewHeight(0)).toBe(140);
    expect(followViewHeight(40)).toBeGreaterThan(followViewHeight(10));
    expect(followViewHeight(1e6)).toBe(620);
    expect(2 * distForViewHeight(300) * TAN_HALF_FOV).toBeCloseTo(300, 6);
  });
  it('lookahead follows velocity and is capped', () => {
    expect(lookahead([0, 0], 1, 100)).toEqual([0, 0]);
    const l = lookahead([100, 0], 1, 200, 0.3);
    expect(l[0]).toBeCloseTo(60); expect(l[1]).toBeCloseTo(0);
    expect(lookahead([10, 0], 0.5, 200)[0]).toBeCloseTo(5);
  });
  it('ground weight fades with altitude; landing weight follows landing.active', () => {
    expect(targetWeights({ ...base, altitude: 0 }).ground).toBe(1);
    expect(targetWeights({ ...base, altitude: 400 }).ground).toBe(0);
    expect(targetWeights({ ...base, onEarthPad: false }).ground).toBe(0);
    const L = { active: true, padPos: [10, 0] as [number, number], normalAngle: 1, dist: 50 };
    expect(targetWeights({ ...base, landing: L }).landing).toBe(1);
    expect(targetWeights({ ...base, landing: { ...L, active: false } }).landing).toBe(0);
  });
  it('landing pose aligns camera up with the pad normal', () => {
    const p = landingPose({ ...base, onEarthPad: false, rocketPos: [100, 100], landing: { active: true, padPos: [100, 0], normalAngle: 0.7, dist: 100 } });
    expect(p.roll).toBeCloseTo(0.7);
    expect(p.look.y).toBeGreaterThan(0); expect(p.look.y).toBeLessThan(100);
  });
  it('ground pose sits low looking up at the rocket', () => {
    const p = groundPose({ ...base, rocketPos: [0, 40] });
    expect(p.pos.y).toBeLessThan(10); expect(p.look.y).toBeGreaterThan(p.pos.y);
  });
  it('rig snaps first, then blends smoothly from ground to follow as altitude rises', () => {
    const rig = new CameraRig();
    const p0 = { ...rig.update(0.016, base).pos };
    expect(rig.wGround).toBe(1);
    const hi: RigInput = { ...base, rocketPos: [0, 600], rocketVel: [0, 20], speed: 20, altitude: 590, onEarthPad: true };
    let last = p0.z; let monotone = true;
    for (let i = 0; i < 400; i++) { const z = rig.update(1 / 60, hi).pos.z; if (z < last - 1e-9 && i < 5) monotone = false; last = z; }
    expect(rig.wGround).toBeLessThan(0.01);
    expect(last).toBeGreaterThan(p0.z * 1.5);
    expect(monotone).toBe(true);
  });
});
