// Pure sky-colour mapping: daytime blue -> violet -> deep space, from backend rho + altitude.
export type RGB = [number, number, number]; // sRGB 0..1

export interface SkyState {
  atmos: number;      // 1 = full day sky, 0 = vacuum
  top: RGB;           // zenith colour (sRGB)
  horizon: RGB;       // horizon colour (sRGB)
  space: number;      // 0..1 star / nebula visibility
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const mix3 = (a: RGB, b: RGB, t: number): RGB => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
export const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

const hex = (h: number): RGB => [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];

// stops from atmos=1 (day) down to atmos=0 (space)
const TOP: [number, RGB][] = [
  [1.0, hex(0x2f78d6)], [0.65, hex(0x3a4fb8)], [0.35, hex(0x4a2a8c)], [0.12, hex(0x1a1040)], [0.0, hex(0x010208)],
];
const HOR: [number, RGB][] = [
  [1.0, hex(0xbfe4ff)], [0.65, hex(0x9fb4f0)], [0.35, hex(0xc27ad0)], [0.12, hex(0x44286e)], [0.0, hex(0x03040c)],
];

function ramp(stops: [number, RGB][], a: number): RGB {
  for (let i = 0; i < stops.length - 1; i++) {
    const [a0, c0] = stops[i]; const [a1, c1] = stops[i + 1];
    if (a <= a0 && a >= a1) return mix3(c1, c0, (a - a1) / (a0 - a1));
  }
  return a >= 1 ? stops[0][1] : stops[stops.length - 1][1];
}

export function skyState(rho: number, altitude: number, tint?: { top?: RGB; horizon?: RGB }): SkyState {
  const r = clamp01(rho);
  const altCap = 1 - smoothstep(180, 420, Math.max(0, altitude));
  const atmos = clamp01(Math.pow(r, 0.55) * altCap);
  let top = ramp(TOP, atmos); let horizon = ramp(HOR, atmos);
  if (tint?.top) top = mix3(top, tint.top, 0.55 * smoothstep(0, 0.3, atmos));
  if (tint?.horizon) horizon = mix3(horizon, tint.horizon, 0.55 * smoothstep(0, 0.3, atmos));
  return { atmos, top, horizon, space: 1 - smoothstep(0.05, 0.7, atmos) };
}
