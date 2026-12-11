import { describe, expect, it } from 'vitest';
import { skyState } from '../src/scene/sky';

describe('sky mapping from rho / altitude', () => {
  it('is day blue at sea level and black space in vacuum', () => {
    const day = skyState(1, 0); const space = skyState(0, 900);
    expect(day.atmos).toBeCloseTo(1, 2); expect(day.space).toBeLessThan(0.01);
    expect(day.top[2]).toBeGreaterThan(day.top[0]); // blue dominant
    expect(space.atmos).toBe(0); expect(space.space).toBe(1);
    expect(Math.max(...space.top)).toBeLessThan(0.05);
  });
  it('passes through violet and is monotonic in rho', () => {
    let prev = 1; let sawViolet = false;
    for (let rho = 1; rho >= 0; rho -= 0.05) {
      const s = skyState(rho, 0);
      expect(s.atmos).toBeLessThanOrEqual(prev + 1e-9); prev = s.atmos;
      if (s.top[0] > s.top[1] && s.top[2] > s.top[1]) sawViolet = true;
    }
    expect(sawViolet).toBe(true);
  });
  it('altitude alone forces space even if rho is stale', () => {
    expect(skyState(0.9, 600).space).toBeGreaterThan(0.99);
  });
  it('tints toward another planet palette', () => {
    const plain = skyState(0.8, 0); const tinted = skyState(0.8, 0, { top: [1, 0.2, 0.1] });
    expect(tinted.top[0]).toBeGreaterThan(plain.top[0]);
  });
});
