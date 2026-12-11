// Player settings, persisted in localStorage (best effort: private windows / blocked storage just fall back to defaults).
export interface Settings { demo: boolean; fullscreen: boolean }
export const DEFAULT_SETTINGS: Settings = { demo: false, fullscreen: false };
const KEY = 'rocketOdyssey.settings.v1';

export function parseSettings(raw: unknown): Settings {
  let v: unknown = raw;
  if (typeof raw === 'string') { try { v = JSON.parse(raw); } catch { return { ...DEFAULT_SETTINGS }; } }
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  return {
    demo: typeof o.demo === 'boolean' ? o.demo : DEFAULT_SETTINGS.demo,
    fullscreen: typeof o.fullscreen === 'boolean' ? o.fullscreen : DEFAULT_SETTINGS.fullscreen,
  };
}

export function loadSettings(): Settings {
  try { return parseSettings(window.localStorage.getItem(KEY)); } catch { return { ...DEFAULT_SETTINGS }; }
}

export function saveSettings(s: Settings): void {
  try { window.localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage unavailable: keep in memory only */ }
}
