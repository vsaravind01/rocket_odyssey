import { describe, expect, it } from 'vitest';
import fixture from './fixtures/protocol_schema_fixture.json';
import { normalizeFrame, parseRecording, parseServerMessage, type FrameMsg, type InitMsg } from '../src/net/protocol';

describe('protocol parsing (schema fixture, not simulation output)', () => {
  it('parses init and every frame of the fixture', () => {
    const msgs = parseRecording(fixture);
    expect(msgs.length).toBe((fixture as unknown[]).length);
    const init = msgs[0] as InitMsg;
    expect(init.type).toBe('init');
    expect(init.world.planets.map((p) => p.id)).toEqual(['earth', 'ember', 'verdant', 'halcyon']);
    expect(init.world.black_holes[0].kill_radius).toBe(45);
    expect(init.world.stations[0].dock_radius).toBe(42);
    expect(init.physika.modules[0].file).toBe('physics/world_step.phyk');
    const frames = msgs.slice(1) as FrameMsg[];
    expect(frames.every((f) => f.type === 'frame')).toBe(true);
    expect(frames[0].phase).toBe('launch');
    expect(frames[0].rocket.on_ground).toBe(true);
    expect(frames.some((f) => f.tether !== null)).toBe(true);
    expect(frames.some((f) => f.oracle.path.length > 0)).toBe(true);
    expect(frames.some((f) => f.landing.active)).toBe(true);
    expect(frames[frames.length - 1].outcome).toBe('crashed');
  });

  it('keeps dust as one flat array per black hole', () => {
    const f = (parseRecording(fixture) as FrameMsg[]).find((m) => m.type === 'frame' && m.dust[0]?.some((v) => v !== 0))!;
    expect(f.dust.length).toBe(1);
    expect(f.dust[0].length % 2).toBe(0);
  });

  it('fills defaults for sparse frames and rejects junk', () => {
    const f = normalizeFrame({ type: 'frame', tick: 3, rocket: { pos: [1, 2], vel: [3, 4] } })!;
    expect(f.rocket.speed).toBeCloseTo(5);
    expect(f.events).toEqual([]);
    expect(f.tether).toBeNull();
    expect(f.landing.pad).toBeNull();
    expect(parseServerMessage('not json')).toBeNull();
    expect(parseServerMessage({ type: 'nope' })).toBeNull();
    expect(parseServerMessage('{"type":"frame","tick":1}')?.type).toBe('frame');
  });

  it('replay loader accepts wrappers, NDJSON, JSON strings, and drops frames before init', () => {
    const arr = fixture as unknown[];
    const init = arr[0]; const fr = arr[1];
    expect(parseRecording({ messages: [fr, init, fr] }).map((m) => m.type)).toEqual(['init', 'frame']);
    expect(parseRecording({ init, frames: [fr, fr] }).length).toBe(3);
    expect(parseRecording([{ msg: init }, { data: fr }]).length).toBe(2);
    expect(parseRecording([JSON.stringify(init), JSON.stringify(fr)]).length).toBe(2);
    expect(parseRecording(JSON.stringify(init) + '\n' + JSON.stringify(fr) + '\n').length).toBe(2);
    expect(parseRecording('garbage')).toEqual([]);
    expect(parseRecording(null)).toEqual([]);
  });
});
