export type WSState = 'connecting' | 'connected' | 'reconnecting' | 'closed';

export interface WSEnvelope {
  type: string;
  payload: unknown;
}

export interface DropWSOptions {
  room: string;
  name: string;
  deviceType: string;
  peerId?: string;
  peerToken?: string;
  onStateChange: (state: WSState) => void;
  onEvent: (type: string, payload: unknown) => void;
}

export class DropWSClient {
  private opts: DropWSOptions;
  private ws: WebSocket | null = null;
  private closed = false;
  private welcomed = false;
  private retryAttempt = 0;
  private retryTimer: number | null = null;
  private pingTimer: number | null = null;
  private readyWaiters: Array<(ok: boolean) => void> = [];

  constructor(opts: DropWSOptions) {
    this.opts = opts;
    document.addEventListener('visibilitychange', this.handleForeground);
    window.addEventListener('online', this.handleForeground);
    this.connect();
  }

  private buildUrl(): string {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const params = new URLSearchParams();
    params.set('room', this.opts.room);
    if (this.opts.name) params.set('name', this.opts.name);
    if (this.opts.deviceType) params.set('deviceType', this.opts.deviceType);
    if (this.opts.peerId) params.set('peerId', this.opts.peerId);
    if (this.opts.peerToken) params.set('peerToken', this.opts.peerToken);
    return `${proto}//${window.location.host}/api/ws?${params.toString()}`;
  }

  private handleForeground = (): void => {
    if (this.closed || document.hidden) return;
    if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
      this.clearRetryTimer();
      this.retryAttempt = 0;
      this.connect();
      return;
    }
    if (this.ws.readyState === WebSocket.OPEN) {
      // Probe silently suspended mobile sockets immediately on return from file picker
      this.send('ping', {});
    }
  };

  private connect(): void {
    if (this.closed) return;
    this.clearRetryTimer();
    this.welcomed = false;
    this.opts.onStateChange(this.retryAttempt === 0 ? 'connecting' : 'reconnecting');

    const socket = new WebSocket(this.buildUrl());
    this.ws = socket;

    socket.onopen = () => {
      if (this.closed || this.ws !== socket) {
        socket.close();
        return;
      }
      this.retryAttempt = 0;
      this.opts.onStateChange('connected');
      this.startHeartbeat();
    };

    socket.onmessage = (ev) => {
      if (this.ws !== socket) return;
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
      if (this.ws !== socket) return;
      this.welcomed = false;
      this.stopHeartbeat();
      if (this.closed) {
        this.resolveReadyWaiters(false);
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

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private scheduleReconnect(): void {
    this.opts.onStateChange('reconnecting');
    const delay = Math.min(800 * Math.pow(1.6, this.retryAttempt), 8_000);
    this.retryAttempt += 1;
    this.clearRetryTimer();
    this.retryTimer = window.setTimeout(() => {
      this.connect();
    }, delay);
  }

  private resolveReadyWaiters(ok: boolean): void {
    if (this.readyWaiters.length === 0) return;
    const list = this.readyWaiters.splice(0, this.readyWaiters.length);
    for (const fn of list) fn(ok);
  }

  public setPeerIdentity(peerId: string, peerToken?: string): void {
    this.opts.peerId = peerId;
    if (peerToken) {
      this.opts.peerToken = peerToken;
    }
  }

  public markWelcomeReceived(): void {
    this.welcomed = true;
    this.resolveReadyWaiters(true);
  }

  public isReady(): boolean {
    return Boolean(!this.closed && this.ws && this.ws.readyState === WebSocket.OPEN && this.welcomed);
  }

  /**
   * Ensures the WebSocket connection has reconnected and received welcome
   * (especially important right after Android returns from its native file picker).
   */
  public waitForReady(timeoutMs = 4000): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    if (this.isReady()) return Promise.resolve(true);

    if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
      this.clearRetryTimer();
      this.retryAttempt = 0;
      this.connect();
    }

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(ok);
      };
      const timer = window.setTimeout(() => {
        this.readyWaiters = this.readyWaiters.filter((fn) => fn !== done);
        done(this.isReady());
      }, timeoutMs);
      this.readyWaiters.push(done);
    });
  }

  /**
   * Forces a fresh WebSocket handshake (used when an OS-suspended mobile socket
   * appears open locally while the server already timed it out).
   */
  public forceReconnect(): void {
    if (this.closed) return;
    this.clearRetryTimer();
    this.stopHeartbeat();
    this.welcomed = false;
    const prev = this.ws;
    this.ws = null;
    if (prev) {
      try {
        prev.close();
      } catch {
        // ignore close error
      }
    }
    this.retryAttempt = 0;
    this.connect();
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
    this.welcomed = false;
    document.removeEventListener('visibilitychange', this.handleForeground);
    window.removeEventListener('online', this.handleForeground);
    this.stopHeartbeat();
    this.clearRetryTimer();
    this.resolveReadyWaiters(false);
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
