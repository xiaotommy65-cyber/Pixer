/// <reference types="node" />
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { clearInterval, clearTimeout, setInterval, setTimeout } from 'node:timers';
import type { Plugin } from 'vite';

const BRIDGE_PREFIX = '/__pixer_bridge';
export const MAX_BRIDGE_BODY_BYTES = 16 * 1024 * 1024;
const DEFAULT_RPC_TIMEOUT_MS = 12_000;
const DEFAULT_HEARTBEAT_MS = 20_000;

export interface PixerLiveBridgeOptions {
  rpcTimeoutMs?: number;
  heartbeatMs?: number;
  maxBodyBytes?: number;
}

export interface PixerLiveBridgeStatus {
  ok: true;
  bridgeVersion: '1.0';
  connectedClients: number;
  activeClientId: string | null;
}

export interface PixerLiveBridgeController {
  getStatus(): PixerLiveBridgeStatus;
  handleRequest(req: IncomingMessage, res: ServerResponse, next?: () => void): boolean;
  closeAll(): void;
}

type SseClient = { id: string; res: ServerResponse; heartbeat: NodeJS.Timeout; cleanup: () => void };
type RpcFailure = { status: 503 | 504; bridgeConnected: boolean; error: string };
type PendingRpc = { clientId: string; timer: NodeJS.Timeout; resolve: (v: unknown) => void; reject: (e: RpcFailure) => void };
type BodyReadResult = { ok: true; data: unknown } | { ok: false; status: 400 | 413; error: string };

/** Returns true only for IPv4/IPv6 loopback remote addresses. */
export function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  if (!remoteAddress) return false;
  const addr = remoteAddress.trim();
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function sendJson(res: ServerResponse, status: number, payload: unknown, extraHeaders?: Record<string, string>): void {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': String(Buffer.byteLength(body, 'utf8')),
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<BodyReadResult> {
  const rawLen = req.headers['content-length'];
  const headerLen = Number(Array.isArray(rawLen) ? rawLen[0] : rawLen);
  if (Number.isFinite(headerLen) && headerLen > maxBytes) {
    return Promise.resolve({ ok: false, status: 413, error: 'Payload too large' });
  }
  return new Promise<BodyReadResult>((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;
    const finish = (result: BodyReadResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        chunks.length = 0;
        return finish({ ok: false, status: 413, error: 'Payload too large' });
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      try {
        finish({ ok: true, data: JSON.parse(Buffer.concat(chunks, totalBytes).toString('utf8')) as unknown });
      } catch {
        finish({ ok: false, status: 400, error: 'Invalid JSON body' });
      }
    });
    req.on('error', () => finish({ ok: false, status: 400, error: 'Request stream error' }));
    req.on('aborted', () => finish({ ok: false, status: 400, error: 'Request aborted' }));
  });
}

/** Creates a zero-dependency local SSE/HTTP RPC bridge controller for Vite dev middleware. */
export function createPixerLiveBridgeController(options: PixerLiveBridgeOptions = {}): PixerLiveBridgeController {
  const rpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BRIDGE_BODY_BYTES;
  const clients = new Map<string, SseClient>();
  const pending = new Map<string, PendingRpc>();
  let activeClientId: string | null = null;

  const cancelPending = (matchClientId: string | null, error: string): void => {
    for (const [reqId, entry] of pending) {
      if (matchClientId !== null && entry.clientId !== matchClientId) continue;
      pending.delete(reqId);
      clearTimeout(entry.timer);
      entry.reject({ status: 503, bridgeConnected: false, error });
    }
  };

  const getStatus = (): PixerLiveBridgeStatus => ({
    ok: true,
    bridgeVersion: '1.0',
    connectedClients: clients.size,
    activeClientId,
  });

  const handleEvents = (req: IncomingMessage, res: ServerResponse): void => {
    const clientId = randomUUID();
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders?.();
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeat);
      clients.delete(clientId);
      if (activeClientId === clientId) {
        activeClientId = null;
        for (const id of clients.keys()) activeClientId = id;
      }
      cancelPending(clientId, 'Workstation browser client disconnected');
    };
    const heartbeat = setInterval(() => {
      if (res.writableEnded || res.destroyed) return cleanup();
      try { res.write(': ping\n\n'); } catch { cleanup(); }
    }, heartbeatMs);
    heartbeat.unref();
    clients.set(clientId, { id: clientId, res, heartbeat, cleanup });
    activeClientId = clientId;
    req.on('close', cleanup);
    res.on('close', cleanup);
    try { res.write(`event: ready\ndata: ${JSON.stringify({ clientId })}\n\n`); } catch { cleanup(); }
  };

  const handleReply = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJsonBody(req, maxBodyBytes);
    if (!body.ok) return sendJson(res, body.status, { ok: false, error: body.error });
    const record = typeof body.data === 'object' && body.data !== null && !Array.isArray(body.data)
      ? (body.data as Record<string, unknown>) : null;
    if (!record || typeof record.reqId !== 'string' || !record.reqId) {
      return sendJson(res, 400, { ok: false, error: 'Missing reqId' });
    }
    const entry = pending.get(record.reqId);
    if (!entry) return sendJson(res, 404, { ok: false, error: 'Unknown or expired reqId' });
    pending.delete(record.reqId);
    clearTimeout(entry.timer);
    entry.resolve('response' in record ? record.response : null);
    sendJson(res, 200, { ok: true });
  };

  const handleRpc = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJsonBody(req, maxBodyBytes);
    if (!body.ok) return sendJson(res, body.status, { ok: false, error: body.error });
    const client = activeClientId ? clients.get(activeClientId) : undefined;
    if (!client || client.res.writableEnded || client.res.destroyed) {
      client?.cleanup();
      return sendJson(res, 503, { ok: false, bridgeConnected: false, error: 'No live Workstation browser client connected' });
    }
    const reqId = randomUUID();
    const rpcPromise = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!pending.delete(reqId)) return;
        reject({ status: 504, bridgeConnected: true, error: 'Live Workstation bridge RPC timed out' } satisfies RpcFailure);
      }, rpcTimeoutMs);
      timer.unref();
      pending.set(reqId, { clientId: client.id, timer, resolve, reject });
    });
    const dropPending = (): void => {
      const entry = pending.get(reqId);
      if (entry) { pending.delete(reqId); clearTimeout(entry.timer); }
    };
    const onCallerClose = (): void => { if (!res.writableFinished) dropPending(); };
    res.once('close', onCallerClose);
    try {
      client.res.write(`event: rpc\ndata: ${JSON.stringify({ reqId, payload: body.data })}\n\n`);
    } catch {
      res.off('close', onCallerClose);
      dropPending();
      client.cleanup();
      return sendJson(res, 503, { ok: false, bridgeConnected: false, error: 'Failed to dispatch RPC to Workstation client' });
    }
    try {
      const response = await rpcPromise;
      res.off('close', onCallerClose);
      if (response === null) {
        if (!res.writableEnded && !res.destroyed) { res.writeHead(202, { 'Cache-Control': 'no-store' }); res.end(); }
        return;
      }
      sendJson(res, 200, response);
    } catch (err) {
      res.off('close', onCallerClose);
      const f = err as RpcFailure;
      sendJson(res, f.status ?? 503, { ok: false, bridgeConnected: f.bridgeConnected ?? false, error: f.error ?? 'Bridge RPC failed' });
    }
  };

  const handleRequest = (req: IncomingMessage, res: ServerResponse, next?: () => void): boolean => {
    const rawUrl = req.url ?? '';
    const qIdx = rawUrl.indexOf('?');
    const pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
    if (pathname !== BRIDGE_PREFIX && !pathname.startsWith(`${BRIDGE_PREFIX}/`)) {
      next?.();
      return false;
    }
    if (!isLoopbackAddress(req.socket?.remoteAddress)) {
      sendJson(res, 403, { error: 'Forbidden: loopback only' });
      return true;
    }
    const method = (req.method ?? 'GET').toUpperCase();
    const subPath = pathname.slice(BRIDGE_PREFIX.length);
    const deny = (allow: string): void => sendJson(res, 405, { error: 'Method not allowed' }, { Allow: allow });
    if (subPath === '/status') method === 'GET' ? sendJson(res, 200, getStatus()) : deny('GET');
    else if (subPath === '/events') method === 'GET' ? handleEvents(req, res) : deny('GET');
    else if (subPath === '/reply') method === 'POST' ? void handleReply(req, res) : deny('POST');
    else if (subPath === '/rpc' || subPath === '/mcp') method === 'POST' ? void handleRpc(req, res) : deny('POST');
    else sendJson(res, 404, { error: 'Not found' });
    return true;
  };

  const closeAll = (): void => {
    cancelPending(null, 'Live Workstation bridge shutting down');
    for (const client of [...clients.values()]) {
      clearInterval(client.heartbeat);
      clients.delete(client.id);
      if (!client.res.writableEnded && !client.res.destroyed) client.res.end();
    }
    activeClientId = null;
  };

  return { getStatus, handleRequest, closeAll };
}

/** Vite dev-server-only middleware plugin exposing `/__pixer_bridge/*` over loopback. */
export function pixerLiveBridgePlugin(options?: PixerLiveBridgeOptions): Plugin {
  return {
    name: 'pixer-live-bridge',
    apply: 'serve',
    configureServer(server) {
      const controller = createPixerLiveBridgeController(options);
      server.middlewares.use((req, res, next) => { controller.handleRequest(req, res, next); });
      server.httpServer?.once('close', () => controller.closeAll());
    },
  };
}
