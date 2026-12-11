import type { FrameEvent, InitMsg } from '../net/protocol';

export type ToastKind = 'info' | 'warn' | 'bad' | 'good';
export interface ToastSpec { text: string; kind: ToastKind }

const n = (v: unknown, d = 1) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : '?');

/** Map a backend one-shot event to a HUD toast (or null for silent events). Pure; unit tested. */
export function eventToast(ev: FrameEvent, init: InitMsg | null): ToastSpec | null {
  const w = init?.world;
  const bodyName = (kind: unknown, idx: unknown): string => {
    const i = typeof idx === 'number' ? idx : -1;
    if (kind === 'black_hole') return w?.black_holes[i]?.name ?? 'singularity';
    return w?.planets[i]?.name ?? 'planet';
  };
  const stName = (i: unknown) => (typeof i === 'number' ? w?.stations[i]?.name : undefined) ?? 'station';
  switch (ev.type) {
    case 'liftoff': return { text: 'LIFTOFF', kind: 'good' };
    case 'ring_enter': return { text: `GRAVITY WELL — ${bodyName(ev.kind, ev.index)}`, kind: ev.kind === 'black_hole' ? 'bad' : 'warn' };
    case 'ring_exit': return { text: `CLEAR OF ${bodyName(ev.kind, ev.index)} WELL`, kind: 'info' };
    case 'dock': return { text: `TETHER LOCKED — ${stName(ev.station)}`, kind: 'good' };
    case 'refuel': return { text: `REFUEL +${n(ev.amount, 0)}`, kind: 'good' };
    case 'dock_denied': return { text: `DOCK DENIED — REL SPEED ${n(ev.rel_speed)} TOO HIGH`, kind: 'warn' };
    case 'meteoroid_hit': return { text: `METEOROID IMPACT −${n(ev.damage, 0)} HULL`, kind: 'bad' };
    case 'touchdown': return { text: 'TOUCHDOWN — PAD CONTACT NOMINAL', kind: 'good' };
    case 'crash': return { text: 'IMPACT — VEHICLE LOST', kind: 'bad' };
    case 'swallowed': return { text: `SWALLOWED BY ${bodyName('black_hole', ev.index)}`, kind: 'bad' };
    case 'destroyed': return { text: 'HULL DESTROYED', kind: 'bad' };
    case 'low_fuel': return { text: 'FUEL LOW', kind: 'warn' };
    case 'out_of_fuel': return { text: 'OUT OF FUEL — UNPOWERED', kind: 'bad' };
    case 'oracle_ready': return { text: `NAV-ORACLE READY  loss ${n(ev.loss, 4)}`, kind: 'good' };
    default: return null; // restart etc.: silent
  }
}

export type TolClass = 'ok' | 'warn' | 'bad';
/** Landing tolerance colouring: green within 70% of the limit, amber up to the limit, red beyond. */
export function tolClass(value: number, limit: number): TolClass {
  if (limit <= 0) return 'ok';
  const r = Math.abs(value) / limit;
  return r <= 0.7 ? 'ok' : r <= 1 ? 'warn' : 'bad';
}
/** Marker position (0..100%) on a gauge whose green zone spans the central 50% (+-limit). */
export function tolMarkerPct(value: number, limit: number): number {
  if (limit <= 0) return 50;
  return 50 + Math.max(-0.5, Math.min(0.5, value / (4 * limit))) * 100;
}

export const PHASE_LABEL: Record<string, string> = {
  launch: 'PHASE 1 · EARTH LIFTOFF', space: 'PHASE 2 · DEEP SPACE NAV', landing: 'PHASE 3 · PRECISION LANDING',
  landed: 'MISSION COMPLETE', crashed: 'VEHICLE LOST', swallowed: 'SINGULARITY CAPTURE', destroyed: 'HULL BREACH',
};
