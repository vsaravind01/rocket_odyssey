import { describe, expect, it } from 'vitest';
import { MAP_H, MAP_W, bearing, edgePoint, mapView, sectorBounds, toScreen } from '../src/hud/minimap';
import { DEFAULT_SETTINGS, parseSettings } from '../src/settings';
import { keyToAction } from '../src/input';
import { eventToast } from '../src/hud/events';
import { normalizeFrame, parseRecording, type InitMsg } from '../src/net/protocol';
import fixture from './fixtures/protocol_schema_fixture.json';

const init = parseRecording(fixture)[0] as InitMsg;

describe('nav map geometry', () => {
  it('sector view fits every body inside the map with a margin', () => {
    const v = mapView('sector', init, [0, 0]);
    const b = sectorBounds(init);
    for (const c of [[b.minX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY], [b.maxX, b.minY]] as [number, number][]) {
      const [x, y] = toScreen(v, c);
      expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(MAP_W);
      expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(MAP_H);
    }
    for (const p of init.world.planets) {
      const [x, y] = toScreen(v, p.pos);
      expect(x > 0 && x < MAP_W && y > 0 && y < MAP_H).toBe(true);
    }
  });
  it('local view keeps the rocket at the centre and +y pointing up', () => {
    const v = mapView('local', init, [1234, -56]);
    expect(toScreen(v, [1234, -56])).toEqual([MAP_W / 2, MAP_H / 2]);
    const up = toScreen(v, [1234, 100]);
    expect(up[1]).toBeLessThan(MAP_H / 2); expect(up[0]).toBe(MAP_W / 2);
    expect(toScreen(v, [1334, -56])[0]).toBeGreaterThan(MAP_W / 2);
  });
  it('bearing is compass-style (0 = +y, 90 = +x) with the right distance', () => {
    expect(bearing([0, 0], [0, 100]).deg).toBeCloseTo(0); expect(bearing([0, 0], [100, 0]).deg).toBeCloseTo(90);
    expect(bearing([0, 0], [-100, 0]).deg).toBeCloseTo(270); expect(bearing([10, 10], [13, 14]).dist).toBeCloseTo(5);
  });
  it('edge pointer stays inside the map', () => {
    for (const [x, y] of [[9999, 80], [-500, -500], [160, 5000], [300, 90]] as [number, number][]) {
      const [ex, ey] = edgePoint(x, y);
      expect(ex).toBeGreaterThanOrEqual(0); expect(ex).toBeLessThanOrEqual(MAP_W);
      expect(ey).toBeGreaterThanOrEqual(0); expect(ey).toBeLessThanOrEqual(MAP_H);
    }
  });
});

describe('settings, demo mode and menu plumbing', () => {
  it('parses stored settings defensively', () => {
    expect(parseSettings('{"demo":true}').demo).toBe(true);
    expect(parseSettings('not json')).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('{"fullscreen":true}')).toEqual({ demo: false, fullscreen: true });
    expect(parseSettings({ demo: 'yes' })).toEqual(DEFAULT_SETTINGS);
  });
  it('maps F to the R1 action', () => { expect(keyToAction('KeyF')).toBe('r1'); });
  it('does not toast the demo refuel event', () => { expect(eventToast({ type: 'demo_refuel' }, init)).toBeNull(); });
  it('normalises demo + r1 on frames and defaults them off', () => {
    const base = parseRecording(fixture).find((m) => m.type === 'frame') as unknown as Record<string, unknown>;
    expect(normalizeFrame({ ...base, demo: true, input: { ...(base.input as object), r1: true } })!.demo).toBe(true);
    expect(normalizeFrame({ ...base, demo: true, input: { ...(base.input as object), r1: true } })!.input.r1).toBe(true);
    expect(normalizeFrame({ ...base })!.demo).toBe(false);
  });
});
