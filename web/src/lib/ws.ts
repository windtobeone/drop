export type WSState = 'connecting' | 'connected' | 'reconnecting' | 'closed';

export interface WSEnvelope {
  type: string;
  payload: unknown;
}

export interface DropWSOptions {
  room: string;
  name: string;
  deviceType: string;
  onStateChange: (state: WSState) => void;
  onEvent: (type: string, payload: unknown) => void;
}

export class DropWSClient {
  private opts: DropWSOptions;
  private ws: WebSocket | null = null;
  private closed = false;
  private retryAttempt = 0;
  private retryTimer: number | null = null;
  private pingTimer: number | null = null;

  constructor(opts: DropWSOptions) {
    this.opts = opts;
    this.connect();
  }

  private buildUrl(): string {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const params = new URLSearchParams();
    params.set('room', this.opts.room);
    if (this.opts.name) params.set('name', this.opts.name);
    if (this.opts.deviceType) params.set('deviceType', this.opts.deviceType);
    return `${proto}//${window.location.host}/api/ws?${params.toString()}`;
  }

  private connect(): void {
    if (this.closed) return;
    this.opts.onStateChange(this.retryAttempt === 0 ? 'connecting' : 'reconnecting');

    const socket = new WebSocket(this.buildUrl());
    this.ws = socket;

    socket.onopen = () => {
      if (this.closed) {
        socket.close();
        return;
      }
      this.retryAttempt = 0;
      this.opts.onStateChange('connected');
      this.startHeartbeat();
    };

    socket.onmessage = (ev) => {
      try {
        const frame = JSON.parse(String(ev.data)) as WSEnvelope;
        if (frame && typeof frame.type === 'string') {
          this.opts.onEvent(frame.type, frame.payload);
        }
      } catch {
        // ignore malformed frames
      }
    };

    socket.onclose = () => {
      this.stopHeartbeat();
      if (this.closed) {
        this.opts.onStateChange('closed');
        return;
      }
      this.scheduleReconnect();
    };

    socket.onerror = () => {
      // onclose will follow and trigger backoff reconnect
    };
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.pingTimer = window.setInterval(() => {
      this.send('ping', {});
    }, 25_000);
  }

  private stopHeartbeat(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private scheduleReconnect(): void {
    this.opts.onStateChange('reconnecting');
    const delay = Math.min(1000 * Math.pow(1.6, this.retryAttempt), 10_000);
    this.retryAttempt += 1;
    this.retryTimer = window.setTimeout(() => {
      this.connect();
    }, delay);
  }

  public send(type: string, payload: unknown): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type, payload }));
    }
  }

  public rename(displayName: string): void {
    this.opts.name = displayName;
    this.send('rename', { displayName });
  }

  public close(): void {
    this.closed = true;
    this.stopHeartbeat();
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}

