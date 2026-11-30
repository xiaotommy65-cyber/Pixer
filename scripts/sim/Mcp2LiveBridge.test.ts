import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import {
  PIXER_MCP_PROMPTS,
  PIXER_MCP_PROTOCOL_VERSION,
  PIXER_MCP_RESOURCES,
  PIXER_MCP_RESOURCE_TEMPLATES,
  PIXER_MCP_TOOLS,
  type McpContentBlock,
  type PixerMcpWorkbenchBridge,
} from '../../src/core/ai/PixerMcpCatalog.ts';
import { PixerMcpSession } from '../../src/core/ai/PixerMcpProtocol.ts';
import { EcsStudioSession } from '../../src/core/ecs/EcsStudioSession.ts';
import { encodeRgbaToPng } from '../../src/core/interop/PngDecoder.ts';
import { OBSIDIAN_CITADEL_PROJECT } from '../../src/game/obsidianCitadel/ObsidianCitadelProject.ts';
import { createPixerLiveBridgeController, isLoopbackAddress } from '../pixer-live-bridge-plugin.ts';
import { createStdioHostHooks, resolveSafeWorkspaceJsonPath } from '../pixer-mcp.ts';

function makeTinyPngDataUrl(): { dataUrl: string; base64: string } {
  const rgba = new Uint8Array(8 * 8 * 4);
  for (let i = 0; i < 64; i++) {
    rgba[i * 4] = 240;
    rgba[i * 4 + 1] = 140;
    rgba[i * 4 + 2] = 60;
    rgba[i * 4 + 3] = 255;
  }
  const base64 = Buffer.from(encodeRgbaToPng(rgba, 8, 8)).toString('base64');
  return { base64, dataUrl: `data:image/png;base64,${base64}` };
}

function makeMockWorkbench(pngDataUrl: string): {
  api: PixerMcpWorkbenchBridge;
  state: { roomId: string; zLevel: number; viewMode: 'perspective' | 'ortho_top' | 'quad'; selected: string[] };
} {
  const state = {
    roomId: 'outer_bailey',
    zLevel: 0,
    viewMode: 'perspective' as 'perspective' | 'ortho_top' | 'quad',
    selected: [] as string[],
  };
  const api: PixerMcpWorkbenchBridge = {
    isMounted: () => true,
    getState: () => ({
      activeRoomId: state.roomId,
      selectedEntityIds: [...state.selected],
      activeTool: 'select',
      gizmoMode: 'move',
      editLayer: 'ground',
      activeZLevel: state.zLevel,
      sliceCutawayMode: 'all',
      snapStep: 16,
      extrudeStories: 1,
      cameraX: 120,
      cameraY: 96,
      editorZoom: 1,
      simRunning: false,
      viewMode: state.viewMode,
      quadView: state.viewMode === 'quad',
    }),
    setSelection: (ids) => {
      state.selected = [...ids];
      return state.selected;
    },
    focusSelection: () => state.selected.length > 0,
    focusEntity: (id) => {
      state.selected = [id];
      return true;
    },
    setActiveRoom: (roomId) => {
      state.roomId = roomId;
      return true;
    },
    setActiveZLevel: (z) => {
      state.zLevel = Math.max(0, Math.min(7, Math.floor(z)));
      return state.zLevel;
    },
    setSliceCutaway: (m) => m,
    setTool: (t) => t,
    setGizmoMode: (g) => g,
    setLayer: (l) => l,
    setSnapStep: (s) => s,
    setEditorCamera: () => true,
    resetEditorCamera: () => true,
    setViewMode: (v) => {
      if (v === 'perspective' || v === 'ortho_top' || v === 'quad') state.viewMode = v;
      return true;
    },
    setSimRunning: () => true,
    captureViewportPng: () => pngDataUrl,
  };
  return { api, state };
}

test('MCP 2.0 (2025-11-25) exposes exactly 16 curated tools with Annotations & outputSchema, Resources, and Prompts', () => {
  const mcp = new PixerMcpSession(OBSIDIAN_CITADEL_PROJECT, createStdioHostHooks());

  const init = mcp.handleRequest({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-11-25' },
  });
  const initRes = init?.result as {
    protocolVersion: string;
    capabilities: { tools?: unknown; resources?: unknown; prompts?: unknown };
    serverInfo: { version: string };
  };
  assert.equal(initRes.protocolVersion, PIXER_MCP_PROTOCOL_VERSION);
  assert.ok(initRes.capabilities.tools);
  assert.ok(initRes.capabilities.resources);
  assert.ok(initRes.capabilities.prompts);
  assert.equal(initRes.serverInfo.version, '10.0.0');

  // Version negotiation fallback for 2024-11-05 clients
  const initLegacy = mcp.handleRequest({
    jsonrpc: '2.0',
    id: 2,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05' },
  });
  assert.equal((initLegacy?.result as { protocolVersion: string }).protocolVersion, '2024-11-05');

  const toolsResp = mcp.handleRequest({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
  const tools = (toolsResp?.result as { tools: typeof PIXER_MCP_TOOLS }).tools;
  assert.equal(tools.length, 16, `Expected exactly 16 curated 2026 MCP tools, got ${tools.length}`);
  for (const t of tools) {
    assert.ok(t.annotations && typeof t.annotations.readOnlyHint === 'boolean', `${t.name} must define annotations.readOnlyHint`);
    assert.ok(t.inputSchema && typeof t.inputSchema === 'object', `${t.name} must define inputSchema`);
    assert.ok(t.outputSchema && typeof t.outputSchema === 'object', `${t.name} must define outputSchema`);
  }

  // Resources + templates + read
  const resList = mcp.handleRequest({ jsonrpc: '2.0', id: 4, method: 'resources/list' });
  assert.equal((resList?.result as { resources: unknown[] }).resources.length, PIXER_MCP_RESOURCES.length);
  const tplList = mcp.handleRequest({ jsonrpc: '2.0', id: 5, method: 'resources/templates/list' });
  assert.equal((tplList?.result as { resourceTemplates: unknown[] }).resourceTemplates.length, PIXER_MCP_RESOURCE_TEMPLATES.length);

  const readGrammar = mcp.handleRequest({
    jsonrpc: '2.0',
    id: 6,
    method: 'resources/read',
    params: { uri: 'pixer://grammar' },
  });
  const grammarText = ((readGrammar?.result as { contents: Array<{ text: string }> }).contents[0]!).text;
  assert.equal(JSON.parse(grammarText).commands.length, 57);

  const readSlice = mcp.handleRequest({
    jsonrpc: '2.0',
    id: 7,
    method: 'resources/read',
    params: { uri: `pixer://room/${OBSIDIAN_CITADEL_PROJECT.worldMap!.startRoomId}/slice/0` },
  });
  assert.ok(((readSlice?.result as { contents: Array<{ text: string }> }).contents[0]!).text.length > 10);

  const readMissing = mcp.handleRequest({
    jsonrpc: '2.0',
    id: 8,
    method: 'resources/read',
    params: { uri: 'pixer://unknown/uri' },
  });
  assert.equal(readMissing?.error?.code, -32002);

  // Prompts
  const promptList = mcp.handleRequest({ jsonrpc: '2.0', id: 9, method: 'prompts/list' });
  assert.equal((promptList?.result as { prompts: unknown[] }).prompts.length, PIXER_MCP_PROMPTS.length);
  const promptGet = mcp.handleRequest({
    jsonrpc: '2.0',
    id: 10,
    method: 'prompts/get',
    params: { name: 'build_hd2d_room', arguments: { roomId: 'moon_belfry', theme: 'gothic' } },
  });
  const promptMsgs = (promptGet?.result as { messages: Array<{ content: { text: string } }> }).messages;
  assert.ok(promptMsgs[0]!.content.text.includes('moon_belfry'));
});

test('MCP 2.0 live workbench hooks return standard image content block, control_workbench, audit_assets, and safe workspace file guards', () => {
  const { dataUrl, base64 } = makeTinyPngDataUrl();
  const mock = makeMockWorkbench(dataUrl);
  const sharedSession = new EcsStudioSession(OBSIDIAN_CITADEL_PROJECT);
  const mcp = new PixerMcpSession(sharedSession, {
    ...createStdioHostHooks(),
    workbench: () => mock.api,
  });

  // control_workbench + capture_viewport
  const ctrl = mcp.invokeTool('control_workbench', { action: 'set_z_level', zLevel: 2 });
  assert.equal(ctrl.isError, false);
  assert.equal(mock.state.zLevel, 2);

  const cap = mcp.invokeTool('capture_viewport', { viewMode: 'ortho_top', roomId: 'grand_hall' });
  assert.equal(cap.isError, false);
  const imgBlock = cap.content.find((b: McpContentBlock) => b.type === 'image');
  assert.ok(imgBlock && imgBlock.type === 'image', 'capture_viewport must return MCP image content block');
  assert.equal(imgBlock.mimeType, 'image/png');
  assert.equal(imgBlock.data, base64);
  assert.equal(mock.state.roomId, 'grand_hall');
  assert.equal(mock.state.viewMode, 'ortho_top');

  // audit_assets + manage_project list_builtins
  const audit = mcp.invokeTool('audit_assets', {});
  assert.equal(audit.isError, false);
  const auditData = audit.structuredContent as { ok: boolean; audioCoverage: { sfx: { total: number } } };
  assert.equal(auditData.ok, true);
  assert.equal(auditData.audioCoverage.sfx.total, 13);

  const builtins = mcp.invokeTool('manage_project', { action: 'list_builtins' });
  assert.equal(builtins.isError, false);
  assert.ok((builtins.structuredContent as { builtins: unknown[] }).builtins.length >= 4);

  // Path traversal guard for stdio file hooks
  assert.equal(resolveSafeWorkspaceJsonPath('../escape.json').ok, false);
  assert.equal(resolveSafeWorkspaceJsonPath('foo.txt').ok, false);
  assert.equal(resolveSafeWorkspaceJsonPath('tmp/valid_proj.json').ok, true);

  // Headless capture_viewport gracefully reports live: false
  const headlessMcp = new PixerMcpSession(OBSIDIAN_CITADEL_PROJECT);
  const headlessCap = headlessMcp.invokeTool('capture_viewport', {});
  assert.equal(headlessCap.isError, false);
  assert.equal((headlessCap.structuredContent as { live: boolean }).live, false);
});

test('PixerLiveBridgeController routes loopback HTTP/SSE MCP RPC end-to-end and enforces 403/503 guards', async () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('192.168.1.42'), false);
  assert.equal(isLoopbackAddress(undefined), false);

  const controller = createPixerLiveBridgeController({ rpcTimeoutMs: 3000, heartbeatMs: 60_000 });
  const server = http.createServer((req, res) => {
    if (!controller.handleRequest(req, res)) {
      res.writeHead(404);
      res.end('not found');
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Disconnected status + 503 fallback on RPC
    const status0 = (await (await fetch(`${baseUrl}/__pixer_bridge/status`)).json()) as {
      connectedClients: number;
    };
    assert.equal(status0.connectedClients, 0);

    const rpcDisconnected = await fetch(`${baseUrl}/__pixer_bridge/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(rpcDisconnected.status, 503);

    // 2. Connect mock browser SSE client backed by live PixerMcpSession
    const { dataUrl, base64 } = makeTinyPngDataUrl();
    const mock = makeMockWorkbench(dataUrl);
    const liveMcp = new PixerMcpSession(OBSIDIAN_CITADEL_PROJECT, { workbench: () => mock.api });

    const sseAbort = new AbortController();
    const sseRes = await fetch(`${baseUrl}/__pixer_bridge/events`, { signal: sseAbort.signal });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuf = '';

    const waitReady = new Promise<void>((resolve) => {
      const pump = async (): Promise<void> => {
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            sseBuf += decoder.decode(value, { stream: true });
            const blocks = sseBuf.split('\n\n');
            sseBuf = blocks.pop() ?? '';
            for (const block of blocks) {
              if (block.includes('event: ready')) {
                resolve();
              } else if (block.includes('event: rpc')) {
                const dataLine = block.split('\n').find((l) => l.startsWith('data: '));
                if (!dataLine) continue;
                const env = JSON.parse(dataLine.slice(6)) as { reqId: string; payload: unknown };
                const response = liveMcp.handleRequest(env.payload);
                await fetch(`${baseUrl}/__pixer_bridge/reply`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ reqId: env.reqId, response }),
                });
              }
            }
          }
        } catch {
          // Expected when sseAbort cancels reader
        }
      };
      void pump();
    });

    await waitReady;

    // 3. Fire real MCP capture_viewport RPC over the bridge and verify PNG image block returns
    const rpcRes = await fetch(`${baseUrl}/__pixer_bridge/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 77,
        method: 'tools/call',
        params: { name: 'capture_viewport', arguments: { viewMode: 'quad' } },
      }),
    });
    assert.equal(rpcRes.status, 200);
    const rpcJson = (await rpcRes.json()) as {
      id: number;
      result: { content: McpContentBlock[]; isError: boolean };
    };
    assert.equal(rpcJson.id, 77);
    assert.equal(rpcJson.result.isError, false);
    const img = rpcJson.result.content.find((c) => c.type === 'image');
    assert.ok(img && img.type === 'image' && img.data === base64);
    assert.equal(mock.state.viewMode, 'quad');

    sseAbort.abort();
  } finally {
    controller.closeAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
