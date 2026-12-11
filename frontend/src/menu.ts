// Home / pause menu: PLAY (or RESUME), SETTINGS. Pure DOM; talks to the game through callbacks.
import type { LinkStatus } from './net/socket';
import { saveSettings, type Settings } from './settings';
import './menu.css';

export interface MenuHandlers {
  onPlay: () => void;        // start a fresh mission
  onResume: () => void;      // continue a paused mission
  onOpen: () => void;        // menu opened mid-game (the backend freezes the mission)
  onSettings: (s: Settings) => void;
}

const isFullscreen = (): boolean => !!document.fullscreenElement;

type View = 'main' | 'settings';
interface Item { id: string; label: string; hint?: string; disabled?: boolean }

export class Menu {
  readonly el: HTMLElement;
  private view: View = 'main';
  private sel = 0;
  private items: Item[] = [];
  private resumable = false;
  private ready = false;
  private open_ = true;
  private body: HTMLElement; private foot: HTMLElement; private banner: HTMLElement;
  private footText = '';

  constructor(parent: HTMLElement, private settings: Settings, private h: MenuHandlers) {
    this.el = document.createElement('div'); this.el.id = 'menu';
    this.el.innerHTML = `
      <div class="m-vignette"></div><div class="m-scan"></div>
      <div class="m-col">
        <div class="m-eyebrow"><i></i>PHYSIKA · AOT PHYSICS ENGINE</div>
        <h1 class="m-title"><span class="a">ROCKET</span><span class="b">ODYSSEY</span></h1>
        <p class="m-tag">Lift off Earth. Bend your path through the gravity wells. Land on Halcyon.</p>
        <div class="m-banner" id="m-banner"></div>
        <div class="m-body" id="m-body"></div>
      </div>
      <div class="m-foot"><span id="m-status"></span><span class="m-keys"><kbd>↑</kbd><kbd>↓</kbd> SELECT <kbd>ENTER</kbd> CONFIRM <kbd>ESC</kbd> BACK · PAD: D-PAD / L STICK · ✕ · ○ · OPTIONS</span></div>`;
    parent.appendChild(this.el);
    this.body = this.el.querySelector('#m-body')!; this.foot = this.el.querySelector('#m-status')!;
    this.banner = this.el.querySelector('#m-banner')!;
    window.addEventListener('keydown', this.onKey);
    document.addEventListener('fullscreenchange', this.syncFullscreen);
    this.render();
    document.getElementById('app')?.classList.add('menu-open');
  }

  get isOpen(): boolean { return this.open_; }
  get demo(): boolean { return this.settings.demo; }

  /** Backend init received (the world exists) -> PLAY becomes available. */
  setReady(ready: boolean): void {
    if (ready === this.ready) return;
    this.ready = ready;
    if (this.view === 'main') { this.sel = 0; this.render(); }      // the primary action is first in line again
  }

  setStatus(link: LinkStatus, device: string): void {
    const t = `LINK ${link === 'open' ? '● CONNECTED' : link === 'connecting' ? '○ CONNECTING' : '○ LOST'}   ·   INPUT ${device.toUpperCase()}${this.settings.demo ? '   ·   DEMO MODE' : ''}`;
    if (t !== this.footText) { this.footText = t; this.foot.textContent = t; this.foot.className = link === 'open' ? 'ok' : 'bad'; }
  }

  open(resumable: boolean): void {
    if (this.open_) return;
    this.open_ = true; this.resumable = resumable; this.view = 'main'; this.sel = 0;
    document.getElementById('app')?.classList.add('menu-open');
    this.el.classList.remove('hide'); this.render(); this.h.onOpen();
  }

  close(): void {
    if (!this.open_) return;
    this.open_ = false;
    this.el.classList.add('hide');
    document.getElementById('app')?.classList.remove('menu-open');
  }

  dispose(): void { window.removeEventListener('keydown', this.onKey); document.removeEventListener('fullscreenchange', this.syncFullscreen); this.el.remove(); }

  // ---- model ----
  private mainItems(): Item[] {
    const play: Item = this.ready
      ? { id: this.resumable ? 'resume' : 'play', label: this.resumable ? 'RESUME' : 'PLAY', hint: this.resumable ? 'back to the mission' : 'launch from Earth' }
      : { id: 'wait', label: 'CONNECTING…', hint: 'waiting for the Physika backend', disabled: true };
    const list: Item[] = [play];
    if (this.resumable && this.ready) list.push({ id: 'play', label: 'RESTART MISSION', hint: 'new launch' });
    list.push({ id: 'settings', label: 'SETTINGS', hint: 'demo mode · controls' });
    return list;
  }

  private activate(id: string): void {
    switch (id) {
      case 'play': this.close(); this.h.onPlay(); break;
      case 'resume': this.close(); this.h.onResume(); break;
      case 'settings': this.view = 'settings'; this.sel = 0; this.render(); break;
      case 'demo': this.setDemo(!this.settings.demo); break;
      case 'fullscreen': this.setFullscreen(!isFullscreen()); break;
      case 'back': this.view = 'main'; this.sel = 0; this.render(); break;
      default: break;
    }
  }

  /** Browsers only allow fullscreen from a user gesture, so this runs from a click / key press (not from the pad). */
  private setFullscreen(on: boolean): void {
    try {
      if (on) void document.documentElement.requestFullscreen?.().catch(() => this.syncFullscreen());
      else if (isFullscreen()) void document.exitFullscreen?.().catch(() => this.syncFullscreen());
    } catch { /* unsupported */ }
    this.settings = { ...this.settings, fullscreen: on };
    saveSettings(this.settings); this.h.onSettings(this.settings); this.render();
  }

  private syncFullscreen = (): void => {       // the browser can leave fullscreen on its own (Esc / F11)
    const on = isFullscreen();
    if (on !== this.settings.fullscreen) {
      this.settings = { ...this.settings, fullscreen: on }; saveSettings(this.settings);
      if (this.view === 'settings') this.render();
    }
  };

  private setDemo(on: boolean): void {
    this.settings = { ...this.settings, demo: on };
    saveSettings(this.settings); this.h.onSettings(this.settings); this.render();
  }

  /** Controller (or any non-keyboard) input: up / down / confirm / back / menu. */
  press(action: string): void {
    if (!this.open_) { if (action === 'menu' && this.ready) this.open(this.canResume()); return; }
    switch (action) {
      case 'up': this.move(-1); break;
      case 'down': this.move(1); break;
      case 'confirm': { const it = this.items[this.sel]; if (it && !it.disabled) this.activate(it.id); break; }
      case 'back': case 'menu':
        if (this.view === 'settings') this.activate('back');
        else if (this.resumable && this.ready) this.activate('resume');
        break;
      default: break;
    }
  }

  private move(d: number): void {
    const n = this.items.length;
    for (let i = 0; i < n; i++) { this.sel = (this.sel + d + n) % n; if (!this.items[this.sel].disabled) break; }
    this.paint();
  }

  private onKey = (e: KeyboardEvent): void => {
    if (!this.open_) {
      if (e.code === 'Escape' && !e.repeat && this.ready) { e.preventDefault(); this.open(this.canResume()); }
      return;
    }
    const move = (d: number) => this.move(d);
    switch (e.code) {
      case 'ArrowDown': case 'KeyS': e.preventDefault(); move(1); break;
      case 'ArrowUp': case 'KeyW': e.preventDefault(); move(-1); break;
      case 'Enter': case 'NumpadEnter': case 'Space': {
        e.preventDefault(); const it = this.items[this.sel]; if (it && !it.disabled && !e.repeat) this.activate(it.id); break;
      }
      case 'ArrowLeft': case 'ArrowRight': case 'KeyA': case 'KeyD':
        if (this.view === 'settings') {
          const id = this.items[this.sel]?.id;
          if (id === 'demo') { e.preventDefault(); this.setDemo(!this.settings.demo); }
          else if (id === 'fullscreen') { e.preventDefault(); this.setFullscreen(!isFullscreen()); }
        }
        break;
      case 'Escape':
        e.preventDefault();
        if (this.view === 'settings') this.activate('back');
        else if (this.resumable && this.ready && !e.repeat) this.activate('resume');
        break;
      case 'Tab': e.preventDefault(); break;
      default: break;
    }
  };

  /** Set by main: whether a mission is in progress (decides RESUME vs PLAY when reopened with Esc). */
  canResume: () => boolean = () => false;

  // ---- view ----
  private render(): void {
    this.banner.textContent = this.view === 'main' && this.resumable ? 'MISSION PAUSED' : '';
    this.banner.classList.toggle('on', this.view === 'main' && this.resumable);
    this.body.innerHTML = '';
    this.body.className = `m-body ${this.view}`;
    this.el.classList.toggle('in-settings', this.view === 'settings');
    if (this.view === 'main') {
      this.items = this.mainItems();
      this.items.forEach((it, i) => this.body.appendChild(this.button(it, i)));
    } else {
      this.items = [{ id: 'demo', label: 'DEMO MODE' }, { id: 'fullscreen', label: 'FULL SCREEN' }, { id: 'back', label: 'BACK' }];
      this.body.appendChild(this.settingsView());
    }
    if (this.items[this.sel]?.disabled) this.sel = Math.max(0, this.items.findIndex((x) => !x.disabled));
    this.paint();
  }

  private button(it: Item, i: number): HTMLElement {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'mbtn'; b.dataset.i = String(i);
    b.style.setProperty('--d', `${0.25 + i * 0.09}s`);
    b.disabled = !!it.disabled;
    b.innerHTML = `<span class="idx">${String(i + 1).padStart(2, '0')}</span><span class="lbl">${it.label}</span><span class="hint">${it.hint ?? ''}</span><span class="arr">▸</span>`;
    b.addEventListener('mouseenter', () => { if (!it.disabled) { this.sel = i; this.paint(); } });
    b.addEventListener('click', () => { if (!it.disabled) this.activate(it.id); });
    return b;
  }

  private settingsView(): HTMLElement {
    const wrap = document.createElement('div'); wrap.className = 'set';
    const demoOn = this.settings.demo; const fsOn = isFullscreen();
    wrap.innerHTML = `
      <h2>SETTINGS</h2>
      <button type="button" class="mbtn row" data-i="0">
        <span class="lbl">DEMO MODE</span>
        <span class="desc">Hold <kbd>R1</kbd> (keyboard <kbd>F</kbd>) to refuel instantly, anywhere. Intended for demos and testing.</span>
        <span class="sw ${demoOn ? 'on' : ''}" role="switch" aria-checked="${demoOn}"><i></i><b>${demoOn ? 'ON' : 'OFF'}</b></span>
      </button>
      <button type="button" class="mbtn row" data-i="1">
        <span class="lbl">FULL SCREEN</span>
        <span class="desc">Fill the whole display for presenting. <kbd>ESC</kbd> or <kbd>F11</kbd> also leaves it.</span>
        <span class="sw ${fsOn ? 'on' : ''}" role="switch" aria-checked="${fsOn}"><i></i><b>${fsOn ? 'ON' : 'OFF'}</b></span>
      </button>
      <div class="ref">
        <div class="ref-h">CONTROLS</div>
        <div class="ref-g">
          <span>THROTTLE</span><span><kbd>W</kbd><kbd>↑</kbd><kbd>SPACE</kbd> · R2</span>
          <span>STEER</span><span><kbd>A</kbd><kbd>D</kbd><kbd>←</kbd><kbd>→</kbd> · L STICK</span>
          <span>NAV-ORACLE</span><span><kbd>SHIFT</kbd> hold · L1</span>
          <span>NAV MAP</span><span><kbd>M</kbd></span>
          <span>PHYSIKA MATH</span><span><kbd>TAB</kbd></span>
          <span>RESTART · MENU</span><span><kbd>R</kbd> · <kbd>ESC</kbd></span>
        </div>
      </div>
      <button type="button" class="mbtn" data-i="2"><span class="idx">◂</span><span class="lbl">BACK</span><span class="hint"></span><span class="arr"></span></button>`;
    const rows = wrap.querySelectorAll<HTMLElement>('.mbtn');
    rows[0].addEventListener('mouseenter', () => { this.sel = 0; this.paint(); });
    rows[0].addEventListener('click', () => this.activate('demo'));
    rows[1].addEventListener('mouseenter', () => { this.sel = 1; this.paint(); });
    rows[1].addEventListener('click', () => this.activate('fullscreen'));
    rows[2].addEventListener('mouseenter', () => { this.sel = 2; this.paint(); });
    rows[2].addEventListener('click', () => this.activate('back'));
    return wrap;
  }

  private paint(): void {
    this.body.querySelectorAll<HTMLElement>('.mbtn').forEach((b) => {
      const i = Number(b.dataset.i); b.classList.toggle('sel', i === this.sel);
    });
  }
}
