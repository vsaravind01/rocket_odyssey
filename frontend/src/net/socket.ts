// WebSocket link to the Physika backend with auto-reconnect.
import { parseServerMessage, type ServerMessage } from './protocol';

export type LinkStatus = 'connecting' | 'open' | 'lost';

export interface LinkHandlers {
  onMessage: (m: ServerMessage) => void;
  onStatus: (s: LinkStatus) => void;
  onPad?: (action: string) => void;     // DualSense menu actions relayed by the backend
}

export class BackendLink {
  private ws: WebSocket | null = null;
  private timer = 0;
  private helloTimer = 0;
  private attempt = 0;
  private closed = false;
  status: LinkStatus = 'connecting';
  private gotInit = false;

  constructor(private url: string, private h: LinkHandlers) {}

  start(): void { this.closed = false; this.connect(); }

  stop(): void {
    this.closed = true;
    window.clearTimeout(this.timer);
    window.clearTimeout(this.helloTimer);
    this.ws?.close();
  }

  private setStatus(s: LinkStatus): void {
    if (this.status !== s) { this.status = s; this.h.onStatus(s); }
  }

  private connect(): void {
    this.setStatus(this.attempt === 0 ? 'connecting' : 'lost');
    let ws: WebSocket;
    try { ws = new WebSocket(this.url); } catch { this.scheduleReconnect(); return; }
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.gotInit = false;
      this.setStatus('open');
      // Backend sends init on connect; ask once if it does not arrive (protocol: hello -> init).
      this.helloTimer = window.setTimeout(() => { if (!this.gotInit) this.send({ type: 'hello' }); }, 1500);
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      if (ev.data.startsWith('{"type":"pad"')) {
        try { this.h.onPad?.(String(JSON.parse(ev.data).action)); } catch { /* ignore */ }
        return;
      }
      const m = parseServerMessage(ev.data);
      if (!m) return;
      if (m.type === 'init') this.gotInit = true;
      this.h.onMessage(m);
    };
    ws.onclose = () => {
      window.clearTimeout(this.helloTimer);
      if (this.ws === ws) this.ws = null;
      this.setStatus('lost');
      this.scheduleReconnect();
    };
    ws.onerror = () => { /* close follows */ };
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    this.attempt++;
    const delay = Math.min(2000, 300 + this.attempt * 250);
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.connect(), delay);
  }

  send(obj: unknown): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }
}
