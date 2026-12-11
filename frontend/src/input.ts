// Keyboard -> raw `keys` booleans. No analog ramping or any physics here (backend does that).
export interface Keys { throttle: boolean; left: boolean; right: boolean; l1: boolean; r1: boolean }

export function keyToAction(code: string): keyof Keys | null {
  switch (code) {
    case 'KeyW': case 'ArrowUp': case 'Space': return 'throttle';
    case 'KeyA': case 'ArrowLeft': return 'left';
    case 'KeyD': case 'ArrowRight': return 'right';
    case 'ShiftLeft': case 'ShiftRight': return 'l1';
    case 'KeyF': return 'r1';        // keyboard stand-in for the DualSense R1 (demo-mode refuel)
    default: return null;
  }
}

export class KeyboardInput {
  readonly keys: Keys = { throttle: false, left: false, right: false, l1: false, r1: false };
  private down = new Set<string>();
  private timer = 0;

  constructor(
    private send: (m: unknown) => void,
    private onTab: () => void,
    private extra: { onMap?: () => void; blocked?: () => boolean } = {},
  ) {
    window.addEventListener('keydown', this.kd);
    window.addEventListener('keyup', this.ku);
    window.addEventListener('blur', this.blur);
    this.timer = window.setInterval(() => this.push(), 250);
  }

  private snapshot(): Keys {
    const k: Keys = { throttle: false, left: false, right: false, l1: false, r1: false };
    for (const c of this.down) { const a = keyToAction(c); if (a) k[a] = true; }
    return k;
  }

  private push(): void { this.send({ type: 'keys', keys: { ...this.keys } }); }

  private refresh(): void {
    const n = this.snapshot();
    const changed = (Object.keys(n) as (keyof Keys)[]).some((a) => n[a] !== this.keys[a]);
    Object.assign(this.keys, n);
    if (changed) this.push();
  }

  private kd = (e: KeyboardEvent): void => {
    if (this.extra.blocked?.()) return;      // a menu owns the keyboard
    if (e.code === 'Tab') { e.preventDefault(); if (!e.repeat) this.onTab(); return; }
    if (e.code === 'KeyM') { if (!e.repeat) this.extra.onMap?.(); return; }
    if (e.code === 'KeyR') { if (!e.repeat) this.send({ type: 'restart' }); return; }
    if (keyToAction(e.code)) { e.preventDefault(); this.down.add(e.code); this.refresh(); }
  };
  private ku = (e: KeyboardEvent): void => {
    if (this.extra.blocked?.()) return;
    if (keyToAction(e.code)) { e.preventDefault(); this.down.delete(e.code); this.refresh(); }
  };
  private blur = (): void => { this.down.clear(); this.refresh(); };

  /** Drop every held key (menu opened, window blurred...). */
  releaseAll(): void { this.down.clear(); this.refresh(); }

  dispose(): void {
    window.removeEventListener('keydown', this.kd); window.removeEventListener('keyup', this.ku);
    window.removeEventListener('blur', this.blur); window.clearInterval(this.timer);
  }
}
