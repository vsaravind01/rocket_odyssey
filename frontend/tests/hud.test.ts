import { describe, expect, it } from 'vitest';
import { eventToast, tolClass, tolMarkerPct } from '../src/hud/events';
import { fmtVal } from '../src/hud/mathhud';
import { keyToAction } from '../src/input';
import { parseRecording, type InitMsg } from '../src/net/protocol';
import fixture from './fixtures/protocol_schema_fixture.json';

const init = parseRecording(fixture)[0] as InitMsg;

describe('HUD helpers', () => {
  it('maps backend events to toasts', () => {
    expect(eventToast({ type: 'meteoroid_hit', damage: 12, index: 0 }, init)?.kind).toBe('bad');
    expect(eventToast({ type: 'ring_enter', kind: 'black_hole', index: 0 }, init)?.text).toContain('Maw');
    expect(eventToast({ type: 'dock', station: 0 }, init)?.text).toContain('Alpha Station');
    expect(eventToast({ type: 'out_of_fuel' }, init)?.text).toContain('OUT OF FUEL');
    expect(eventToast({ type: 'restart' }, init)).toBeNull();
  });
  it('colours landing tolerances green/amber/red', () => {
    expect(tolClass(1, 6)).toBe('ok'); expect(tolClass(5, 6)).toBe('warn'); expect(tolClass(-7, 6)).toBe('bad');
    expect(tolMarkerPct(0, 6)).toBe(50); expect(tolMarkerPct(1e9, 6)).toBe(100); expect(tolMarkerPct(-6, 6)).toBe(25);
  });
  it('formats tensor values', () => {
    expect(fmtVal([1, 2])).toBe('[1.00, 2.00]'); expect(fmtVal(3.14159)).toBe('3.142');
    expect(fmtVal([[0, 0], [1, 1], [2, 2]])).toContain('3');
  });
  it('maps keys to raw actions', () => {
    expect(keyToAction('KeyW')).toBe('throttle'); expect(keyToAction('Space')).toBe('throttle');
    expect(keyToAction('ArrowLeft')).toBe('left'); expect(keyToAction('KeyD')).toBe('right');
    expect(keyToAction('ShiftLeft')).toBe('l1'); expect(keyToAction('KeyQ')).toBeNull();
  });
});
