import { PixerMcpSession } from '../core/ai/PixerMcpProtocol.ts';
import type { PixerMcpWorkbenchBridge } from '../core/ai/PixerMcpCatalog.ts';
import type { EcsProjectV2 } from '../core/ecs/EcsProjectSchema.ts';
import type { EcsStudioSession } from '../core/ecs/EcsStudioSession.ts';
import { BUILTIN_ECS_PROJECTS } from './EcsWorkbenchCatalog.ts';

export interface PixerLiveBridgeClientOptions {
  ecsSession: EcsStudioSession;
  getWorkbenchApi: () => PixerMcpWorkbenchBridge | null;
  onProjectMutated?: (proj: EcsProjectV2) => void;
  bridgeBaseUrl?: string;
}

interface BridgeRpcEnvelope {
  reqId?: unknown;
  payload?: unknown;
}

/**
 * Dev-only browser client that connects Workstation 2.0 to Vite's local
 * `/__pixer_bridge` SSE/POST middleware so external MCP agents share live
 * GPU rendering, Undo/Redo history, camera/selection state, and viewport PNG capture.
 */
export class PixerLiveBridgeClient {
  private readonly ac = new AbortController();
  private readonly mcp: PixerMcpSession;
  private readonly baseUrl: string;
  private eventSource: EventSource | null = null;
  private destroyed = false;

  constructor(options: PixerLiveBridgeClientOptions) {
    this.baseUrl = (options.bridgeBaseUrl ?? '/__pixer_bridge').replace(/\/+$/, '');
    this.mcp = new PixerMcpSession(options.ecsSession, {
      workbench: options.getWorkbenchApi,
      listBuiltins: () =>
        BUILTIN_ECS_PROJECTS.map((item) => ({
          id: item.project.meta.id,
          code: item.project.meta.code,
          title: item.project.meta.title,
          genre: item.project.meta.genre,
        })),
      loadBuiltin: (builtinId) => {
        const needle = builtinId.trim().toLowerCase();
        const found = BUILTIN_ECS_PROJECTS.find(
          (item) =>
            item.id.toLowerCase() === needle ||
            item.project.meta.id.toLowerCase() === needle ||
            item.project.meta.code.toLowerCase() === needle,
        );
        return found ? found.project : null;
      },
      onProjectMutated: options.onProjectMutated,
    });

    this.connect();
  }

  private connect(): void {
    if (this.destroyed || typeof EventSource === 'undefined') return;
    try {
      const es = new EventSource(`${this.baseUrl}/events`);
      this.eventSource = es;
      es.addEventListener(
        'rpc',
        (evt: MessageEvent<string>) => {
          if (this.destroyed) return;
          void this.handleRpcEvent(evt.data);
        },
        { signal: this.ac.signal },
      );
      es.addEventListener(
        'error',
        () => {
          // EventSource auto-reconnects silently while Vite dev server is running
        },
        { signal: this.ac.signal },
      );
    } catch {
      // Ignore in restricted environments where EventSource is unavailable
    }
  }

  private async handleRpcEvent(rawData: string): Promise<void> {
    let envelope: BridgeRpcEnvelope;
    try {
      envelope = JSON.parse(rawData) as BridgeRpcEnvelope;
    } catch {
      return;
    }
    if (typeof envelope.reqId !== 'string' || !envelope.reqId) return;

    let response: unknown;
    try {
      response = this.mcp.handleRequest(envelope.payload);
    } catch (err) {
      response = {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : 'Live bridge execution error',
        },
      };
    }

    try {
      await fetch(`${this.baseUrl}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reqId: envelope.reqId, response }),
        signal: this.ac.signal,
      });
    } catch {
      // Ignore aborted/offline reply failures during teardown
    }
  }

  public destroy(): void {
    this.destroyed = true;
    this.ac.abort();
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
  }
}
