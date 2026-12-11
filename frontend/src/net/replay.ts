// Dev-only replay: plays a recorded [init, frame, ...] array at a fixed rate without a socket.
import { parseRecording, type ServerMessage } from './protocol';

export class ReplayPlayer {
  private msgs: ServerMessage[] = [];
  private idx = 0;
  private acc = 0;
  paused = false;

  constructor(private onMessage: (m: ServerMessage) => void, private fps = 60, private loop = true) {}

  async load(url: string): Promise<number> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`replay fetch failed: ${res.status} ${url}`);
    this.msgs = parseRecording(await res.text());
    if (!this.msgs.length) throw new Error(`replay ${url} contained no usable messages`);
    this.idx = 0;
    return this.msgs.length;
  }

  get length(): number { return this.msgs.length; }
  get index(): number { return this.idx; }

  /** Jump to an index, delivering the most recent init (if needed) and then that message. */
  seek(i: number): void {
    i = Math.max(0, Math.min(this.msgs.length - 1, i | 0));
    for (let k = i; k >= 0; k--) {
      if (this.msgs[k].type === 'init') {
        if (k !== i) this.onMessage(this.msgs[k]);
        break;
      }
    }
    this.onMessage(this.msgs[i]);
    this.idx = i + 1;
  }

  /** Call every animation frame with elapsed seconds. */
  update(dt: number): void {
    if (this.paused || !this.msgs.length) return;
    this.acc += Math.min(dt, 0.25);
    const step = 1 / this.fps;
    while (this.acc >= step) {
      this.acc -= step;
      if (this.idx >= this.msgs.length) {
        if (!this.loop) { this.paused = true; return; }
        this.idx = 0;
      }
      this.onMessage(this.msgs[this.idx++]);
    }
  }
}
