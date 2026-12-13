import type http from 'http';
import WebSocket, { WebSocketServer } from 'ws';
import type {
  MarketSymbol,
  MarketWsServerMessage,
  StreamStatus,
  StreamStatusResponse,
  StreamSymbolStatus,
} from '../src/shared/types.ts';
import { SUPPORTED_MARKETS } from './config.ts';
import {
  applyLiveTickToCache,
  isTwelveDataConfigured,
  parseTwelveDataUtc,
} from './twelveData.ts';

const TWELVE_DATA_WS_URL = 'wss://ws.twelvedata.com/v1/quotes/price';

interface InternalSymbolState {
  symbol: MarketSymbol;
  twelveDataSymbol: string;
  eligible: boolean | null;
  receivingTicks: boolean;
  status: StreamStatus;
  message: string;
  lastPrice: number | null;
  lastTickTimestamp: number | null;
  lastReceivedAt: number | null;
  tickCount: number;
}

const SYMBOL_BY_TD = new Map<string, MarketSymbol>(
  SUPPORTED_MARKETS.map((m) => [m.twelveDataSymbol, m.symbol]),
);

function sanitizeUpstreamText(text: string): string {
  return text.replace(/apikey=[^&\s]+/gi, 'apikey=[REDACTED]');
}

function isPlanRestrictionMessage(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    lower.includes('plan') ||
    lower.includes('grow') ||
    lower.includes('venture') ||
    lower.includes('pro ') ||
    lower.includes('upgrade') ||
    lower.includes('not available') ||
    lower.includes('subscription') ||
    lower.includes('trial') ||
    lower.includes('websocket')
  );
}

class TwelveDataStreamHub {
  private upstreamWs: WebSocket | null = null;
  private clientWss: WebSocketServer | null = null;
  private clients = new Set<WebSocket>();

  private upstreamState: StreamStatus = 'UNAVAILABLE';
  private upstreamError: string | null = null;
  private lastHeartbeatAt: number | null = null;
  private lastActivityAt: number | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private healthTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  private symbolStates = new Map<MarketSymbol, InternalSymbolState>(
    SUPPORTED_MARKETS.map((m) => [
      m.symbol,
      {
        symbol: m.symbol,
        twelveDataSymbol: m.twelveDataSymbol,
        eligible: null,
        receivingTicks: false,
        status: 'REST_ONLY',
        message: 'Awaiting WebSocket subscription status...',
        lastPrice: null,
        lastTickTimestamp: null,
        lastReceivedAt: null,
        tickCount: 0,
      },
    ]),
  );

  private recentTicks = new Map<
    MarketSymbol,
    Array<{ price: number; tickTimestampSec: number; receivedAt: number }>
  >(SUPPORTED_MARKETS.map((m) => [m.symbol, []]));

  start(httpServer: http.Server): void {
    this.stopped = false;
    this.clientWss = new WebSocketServer({ noServer: true });

    httpServer.on('upgrade', (request, socket, head) => {
      try {
        const reqUrl = new URL(request.url ?? '/', 'http://localhost');
        if (reqUrl.pathname !== '/ws/market') {
          return;
        }
        this.clientWss?.handleUpgrade(request, socket, head, (ws) => {
          this.handleClientConnection(ws);
        });
      } catch {
        socket.destroy();
      }
    });

    this.healthTimer = setInterval(() => {
      this.evaluateHealth();
    }, 5_000);
    this.healthTimer.unref();

    if (isTwelveDataConfigured()) {
      this.connectUpstream();
    } else {
      this.upstreamState = 'UNAVAILABLE';
      this.upstreamError = 'TWELVE_DATA_API_KEY is not configured.';
      for (const s of this.symbolStates.values()) {
        s.eligible = false;
        s.status = 'UNAVAILABLE';
        s.message = 'API key not configured.';
      }
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
    try {
      this.upstreamWs?.close();
    } catch {
      // ignore
    }
    this.upstreamWs = null;
    for (const client of this.clients) {
      try {
        client.close();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    try {
      this.clientWss?.close();
    } catch {
      // ignore
    }
  }

  private handleClientConnection(ws: WebSocket): void {
    this.clients.add(ws);
    this.sendToClient(ws, {
      type: 'stream_status',
      payload: this.getStatusSnapshot(),
    });

    ws.on('close', () => {
      this.clients.delete(ws);
    });
    ws.on('error', () => {
      this.clients.delete(ws);
    });
  }

  private sendToClient(ws: WebSocket, msg: MarketWsServerMessage): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // ignore closed socket
    }
  }

  private broadcast(msg: MarketWsServerMessage): void {
    if (this.clients.size === 0) return;
    const raw = JSON.stringify(msg);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(raw);
        } catch {
          // ignore
        }
      }
    }
  }

  private broadcastStatus(): void {
    this.broadcast({
      type: 'stream_status',
      payload: this.getStatusSnapshot(),
    });
  }

  private connectUpstream(): void {
    if (this.stopped) return;
    const apiKey = process.env.TWELVE_DATA_API_KEY?.trim();
    if (!apiKey || apiKey === 'MY_TWELVE_DATA_API_KEY') {
      this.upstreamState = 'UNAVAILABLE';
      this.upstreamError = 'TWELVE_DATA_API_KEY missing.';
      this.broadcastStatus();
      return;
    }

    if (this.upstreamWs) {
      try {
        this.upstreamWs.removeAllListeners();
        this.upstreamWs.terminate();
      } catch {
        // ignore
      }
      this.upstreamWs = null;
    }

    const wsUrl = `${TWELVE_DATA_WS_URL}?apikey=${encodeURIComponent(apiKey)}`;
    const ws = new WebSocket(wsUrl);
    this.upstreamWs = ws;

    let planRejected = false;

    ws.on('open', () => {
      this.reconnectAttempts = 0;
      this.upstreamError = null;
      this.lastActivityAt = Date.now();
      this.lastHeartbeatAt = Date.now();

      const symbolsCsv = SUPPORTED_MARKETS.map((m) => m.twelveDataSymbol).join(',');
      ws.send(
        JSON.stringify({
          action: 'subscribe',
          params: { symbols: symbolsCsv },
        }),
      );

      if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify({ action: 'heartbeat' }));
          } catch {
            // ignore
          }
        }
      }, 10_000);
      this.heartbeatTimer.unref();

      this.broadcastStatus();
    });

    ws.on('message', (data) => {
      this.lastActivityAt = Date.now();
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      const event = typeof msg.event === 'string' ? msg.event : '';
      const status = typeof msg.status === 'string' ? msg.status : '';

      if (event === 'heartbeat') {
        this.lastHeartbeatAt = Date.now();
        return;
      }

      if (status === 'error' && !event) {
        const rawErr =
          typeof msg.message === 'string'
            ? sanitizeUpstreamText(msg.message)
            : 'Twelve Data WebSocket rejected connection.';
        this.upstreamError = rawErr;
        if (isPlanRestrictionMessage(rawErr)) {
          planRejected = true;
          this.upstreamState = 'REST_ONLY';
          for (const s of this.symbolStates.values()) {
            s.eligible = false;
            s.receivingTicks = false;
            s.status = 'REST_ONLY';
            s.message = rawErr;
          }
        } else {
          this.upstreamState = 'UNAVAILABLE';
        }
        this.broadcastStatus();
        return;
      }

      if (event === 'subscribe-status') {
        this.handleSubscribeStatus(msg);
        return;
      }

      if (event === 'price') {
        this.handlePriceTick(msg);
      }
    });

    ws.on('error', (err) => {
      const clean = sanitizeUpstreamText(err.message || 'WebSocket connection error');
      this.upstreamError = clean;
      if (clean.includes('403') || clean.includes('401') || isPlanRestrictionMessage(clean)) {
        planRejected = true;
        this.upstreamState = 'REST_ONLY';
      } else {
        this.upstreamState = 'RECONNECTING';
      }
      this.broadcastStatus();
    });

    ws.on('close', (code, reason) => {
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      const reasonStr = sanitizeUpstreamText(reason ? reason.toString() : '');
      if (reasonStr && isPlanRestrictionMessage(reasonStr)) {
        planRejected = true;
        this.upstreamError = reasonStr;
        this.upstreamState = 'REST_ONLY';
      } else if (code === 1008 || code === 4001 || code === 4003) {
        planRejected = true;
        this.upstreamError =
          reasonStr || 'Twelve Data WebSocket closed due to plan or authentication restriction.';
        this.upstreamState = 'REST_ONLY';
      } else if (!planRejected) {
        this.upstreamState = 'RECONNECTING';
        if (reasonStr) {
          this.upstreamError = `Stream disconnected (${code}): ${reasonStr}`;
        }
      }

      for (const s of this.symbolStates.values()) {
        if (s.eligible !== false) {
          s.receivingTicks = false;
          s.status = planRejected ? 'REST_ONLY' : 'RECONNECTING';
        }
      }
      this.broadcastStatus();
      this.scheduleReconnect(planRejected);
    });
  }

  private handleSubscribeStatus(msg: Record<string, unknown>): void {
    const successList = Array.isArray(msg.success)
      ? (msg.success as Array<Record<string, unknown>>)
      : [];
    const failList = Array.isArray(msg.fails)
      ? (msg.fails as Array<Record<string, unknown>>)
      : [];

    for (const item of successList) {
      const tdSym = typeof item.symbol === 'string' ? item.symbol : '';
      const sym = SYMBOL_BY_TD.get(tdSym);
      if (!sym) continue;
      const state = this.symbolStates.get(sym)!;
      state.eligible = true;
      state.status = state.receivingTicks ? 'LIVE_STREAMING' : 'REST_ONLY';
      state.message = state.receivingTicks
        ? 'Receiving real-time WebSocket ticks'
        : 'Subscribed — waiting for first real-time tick';
    }

    for (const item of failList) {
      const tdSym = typeof item.symbol === 'string' ? item.symbol : '';
      const sym = SYMBOL_BY_TD.get(tdSym);
      if (!sym) continue;
      const state = this.symbolStates.get(sym)!;
      const reason =
        typeof item.message === 'string'
          ? sanitizeUpstreamText(item.message)
          : 'Not supported by current Twelve Data WebSocket plan.';
      state.eligible = false;
      state.receivingTicks = false;
      state.status = 'REST_ONLY';
      state.message = reason;
    }

    if (successList.length > 0) {
      this.upstreamState = 'REST_ONLY'; // Transitions to LIVE_STREAMING when actual ticks arrive
    } else if (failList.length > 0) {
      this.upstreamState = 'REST_ONLY';
      const firstFail = failList[0];
      if (typeof firstFail?.message === 'string') {
        this.upstreamError = sanitizeUpstreamText(firstFail.message);
      }
    }

    this.broadcastStatus();
  }

  private handlePriceTick(msg: Record<string, unknown>): void {
    const tdSym = typeof msg.symbol === 'string' ? msg.symbol : '';
    const sym = SYMBOL_BY_TD.get(tdSym);
    if (!sym) return;

    const price = Number(msg.price);
    if (!Number.isFinite(price) || price <= 0) return;

    const tickSec = parseTwelveDataUtc(msg.timestamp) ?? Math.floor(Date.now() / 1000);
    const state = this.symbolStates.get(sym)!;

    // Reject out-of-order or exact duplicate ticks
    if (state.lastTickTimestamp !== null) {
      if (tickSec < state.lastTickTimestamp) return;
      if (tickSec === state.lastTickTimestamp && state.lastPrice === price) return;
    }

    const receivedAt = Date.now();
    state.eligible = true;
    state.receivingTicks = true;
    state.status = 'LIVE_STREAMING';
    state.message = 'Live WebSocket ticks active';
    state.lastPrice = price;
    state.lastTickTimestamp = tickSec;
    state.lastReceivedAt = receivedAt;
    state.tickCount += 1;

    this.upstreamState = 'LIVE_STREAMING';
    this.lastActivityAt = receivedAt;

    // Update backend cached forming bars (M1–D1) without touching completed historical bars
    applyLiveTickToCache(sym, price, tickSec, receivedAt);

    const tickBuf = this.recentTicks.get(sym);
    if (tickBuf) {
      tickBuf.push({ price, tickTimestampSec: tickSec, receivedAt });
      if (tickBuf.length > 600) {
        tickBuf.splice(0, tickBuf.length - 600);
      }
    }

    this.broadcast({
      type: 'tick',
      payload: {
        symbol: sym,
        price,
        tickTimestampSec: tickSec,
        receivedAt,
        tickCount: state.tickCount,
      },
    });
  }

  private scheduleReconnect(planRejected: boolean): void {
    if (this.stopped || this.reconnectTimer) return;
    const delayMs = planRejected
      ? 300_000 // Check again in 5 min if Twelve Data returned a plan restriction
      : Math.min(60_000, 2_000 * Math.pow(2, this.reconnectAttempts));
    this.reconnectAttempts = Math.min(this.reconnectAttempts + 1, 6);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectUpstream();
    }, delayMs);
    this.reconnectTimer.unref();
  }

  private evaluateHealth(): void {
    if (!isTwelveDataConfigured()) return;
    const now = Date.now();
    let statusChanged = false;

    for (const s of this.symbolStates.values()) {
      if (s.eligible !== true || !s.lastReceivedAt) continue;
      const ageMs = now - s.lastReceivedAt;
      let nextStatus: StreamStatus = s.status;
      if (ageMs > 60_000) {
        nextStatus = 'STALE';
        s.receivingTicks = false;
        s.message = 'No WebSocket ticks received for >60s (market closed or feed paused).';
      } else if (ageMs > 20_000) {
        nextStatus = 'DELAYED';
        s.message = 'WebSocket tick interval delayed (>20s since last tick).';
      }
      if (nextStatus !== s.status) {
        s.status = nextStatus;
        statusChanged = true;
      }
    }

    if (
      this.upstreamWs?.readyState === WebSocket.OPEN &&
      this.lastActivityAt &&
      now - this.lastActivityAt > 45_000 &&
      this.upstreamState === 'LIVE_STREAMING'
    ) {
      this.upstreamState = 'DELAYED';
      statusChanged = true;
    }

    if (statusChanged) {
      this.broadcastStatus();
    }
  }

  getStatusSnapshot(): StreamStatusResponse {
    const symbols: StreamSymbolStatus[] = Array.from(this.symbolStates.values()).map(
      (s) => ({ ...s }),
    );
    return {
      configured: isTwelveDataConfigured(),
      upstreamState: this.upstreamState,
      lastHeartbeatAt: this.lastHeartbeatAt,
      reconnectAttempts: this.reconnectAttempts,
      upstreamError: this.upstreamError,
      symbols,
    };
  }

  getSymbolDiagnostics(symbol: MarketSymbol): {
    streamStatus: StreamStatus;
    streamSupported: boolean;
    streamMessage: string;
    lastTickAt: number | null;
    tickCount: number;
  } {
    const s = this.symbolStates.get(symbol);
    if (!s) {
      return {
        streamStatus: 'UNAVAILABLE',
        streamSupported: false,
        streamMessage: 'Unsupported symbol.',
        lastTickAt: null,
        tickCount: 0,
      };
    }
    return {
      streamStatus: s.status,
      streamSupported: s.eligible === true,
      streamMessage: s.message,
      lastTickAt: s.lastReceivedAt,
      tickCount: s.tickCount,
    };
  }

  getLatestLiveTick(symbol: MarketSymbol): {
    price: number;
    tickTimestampSec: number;
    receivedAt: number;
    status: StreamStatus;
  } | null {
    const s = this.symbolStates.get(symbol);
    if (
      !s ||
      !s.receivingTicks ||
      s.lastPrice === null ||
      s.lastTickTimestamp === null ||
      s.lastReceivedAt === null
    ) {
      return null;
    }
    return {
      price: s.lastPrice,
      tickTimestampSec: s.lastTickTimestamp,
      receivedAt: s.lastReceivedAt,
      status: s.status,
    };
  }

  getRecentTicksSince(
    symbol: MarketSymbol,
    minTickSec: number,
  ): Array<{ price: number; tickTimestampSec: number; receivedAt: number }> {
    const buf = this.recentTicks.get(symbol);
    if (!buf || buf.length === 0) return [];
    return buf.filter((t) => t.tickTimestampSec >= minTickSec);
  }
}

export const twelveDataStreamHub = new TwelveDataStreamHub();
