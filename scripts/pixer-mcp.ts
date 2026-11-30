import fs from 'node:fs';
import path from 'node:path';
import { PixerMcpSession } from '../src/core/ai/PixerMcpProtocol.ts';
import type { PixerMcpHostHooks } from '../src/core/ai/PixerMcpCatalog.ts';
import { validateEcsProjectV2, type EcsProjectV2 } from '../src/core/ecs/EcsProjectSchema.ts';
import { ASTRAL_RIFT_PROJECT } from '../src/game/astralRift/AstralRiftProject.ts';
import { EMERALD_RUINS_PROJECT } from '../src/game/emeraldRuins/EmeraldRuinsProject.ts';
import { OBSIDIAN_CITADEL_PROJECT } from '../src/game/obsidianCitadel/ObsidianCitadelProject.ts';
import { RHYTHM_BASTION_PROJECT } from '../src/game/rhythmBastion/RhythmBastionProject.ts';
import { SUNBREEZE_HAMLET_PROJECT } from '../src/game/sunbreezeHamlet/SunbreezeHamletProject.ts';

const MAX_MCP_FRAME_BYTES = 16 * 1024 * 1024; // 16 MiB safety cap per JSON-RPC frame
const DEFAULT_BRIDGE_ORIGIN = 'http://127.0.0.1:3000';
const BRIDGE_RPC_TIMEOUT_MS = 12_000;

const BUILTIN_PROJECTS: readonly EcsProjectV2[] = [
  OBSIDIAN_CITADEL_PROJECT,
  EMERALD_RUINS_PROJECT,
  SUNBREEZE_HAMLET_PROJECT,
  RHYTHM_BASTION_PROJECT,
  ASTRAL_RIFT_PROJECT,
];

/**
 * Resolves a project JSON path strictly inside `rootDir` (rejecting path traversal,
 * absolute escapes, and non-`.json` extensions).
 */
export function resolveSafeWorkspaceJsonPath(
  rawPath: string,
  rootDir = process.cwd(),
): { ok: true; fullPath: string; relPath: string } | { ok: false; error: string } {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 512) {
    return { ok: false, error: 'Project filePath must be a non-empty path (<= 512 chars)' };
  }
  if (trimmed.includes('\0') || /(^|[\\/])\.\.([\\/]|$)/.test(trimmed)) {
    return { ok: false, error: 'Path traversal ("..") is not permitted' };
  }
  if (!trimmed.toLowerCase().endsWith('.json')) {
    return { ok: false, error: 'Project filePath must end with .json' };
  }
  const resolvedRoot = path.resolve(rootDir);
  const fullPath = path.resolve(resolvedRoot, trimmed);
  const relPath = path.relative(resolvedRoot, fullPath);
  if (!relPath || relPath.startsWith('..') || path.isAbsolute(relPath)) {
    return { ok: false, error: 'Project filePath must resolve inside workspace root' };
  }
  return { ok: true, fullPath, relPath: relPath.replace(/\\/g, '/') };
}

export function createStdioHostHooks(rootDir = process.cwd()): PixerMcpHostHooks {
  return {
    listBuiltins: () =>
      BUILTIN_PROJECTS.map((p) => ({
        id: p.meta.id,
        code: p.meta.code,
        title: p.meta.title,
        genre: p.meta.genre,
      })),
    loadBuiltin: (builtinId) => {
      const needle = builtinId.trim().toLowerCase();
      return (
        BUILTIN_PROJECTS.find(
          (p) => p.meta.id.toLowerCase() === needle || p.meta.code.toLowerCase() === needle,
        ) ?? null
      );
    },
    saveProjectFile: (filePath, project) => {
      const safe = resolveSafeWorkspaceJsonPath(filePath, rootDir);
      if (!safe.ok) return { ok: false, error: safe.error };
      const serialized = JSON.stringify(project, null, 2);
      const bytes = Buffer.byteLength(serialized, 'utf8');
      if (bytes > MAX_MCP_FRAME_BYTES) {
        return { ok: false, error: `Serialized project exceeds ${MAX_MCP_FRAME_BYTES} bytes` };
      }
      fs.mkdirSync(path.dirname(safe.fullPath), { recursive: true });
      fs.writeFileSync(safe.fullPath, serialized, 'utf8');
      return { ok: true, path: safe.relPath, bytes };
    },
    loadProjectFile: (filePath) => {
      const safe = resolveSafeWorkspaceJsonPath(filePath, rootDir);
      if (!safe.ok) return { ok: false, error: safe.error };
      if (!fs.existsSync(safe.fullPath)) {
        return { ok: false, error: `Project file not found: ${safe.relPath}` };
      }
      const stat = fs.statSync(safe.fullPath);
      if (stat.size > MAX_MCP_FRAME_BYTES) {
        return { ok: false, error: `Project file exceeds ${MAX_MCP_FRAME_BYTES} bytes` };
      }
      try {
        const parsed = JSON.parse(fs.readFileSync(safe.fullPath, 'utf8')) as unknown;
        const valid = validateEcsProjectV2(parsed);
        if (!valid.ok) {
          return { ok: false, error: `Invalid ECS project JSON: ${valid.errors.join('; ')}` };
        }
        return { ok: true, project: parsed as EcsProjectV2 };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to parse project JSON' };
      }
    },
  };
}

interface CliConfig {
  projectPath: string | null;
  bridgeOrigin: string | null;
}

function parseCliConfig(argv: readonly string[]): CliConfig {
  let projectPath: string | null = null;
  let headless = false;
  let bridgeOrigin = process.env.PIXER_BRIDGE_URL?.trim() || DEFAULT_BRIDGE_ORIGIN;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--project' && argv[i + 1]) {
      projectPath = argv[++i];
    } else if (arg === '--headless') {
      headless = true;
    } else if (arg === '--bridge' && argv[i + 1]) {
      bridgeOrigin = argv[++i];
    }
  }
  return {
    projectPath,
    bridgeOrigin: headless ? null : bridgeOrigin.replace(/\/+$/, ''),
  };
}

function loadInitialProject(projectPath: string | null): EcsProjectV2 {
  if (projectPath) {
    const raw = fs.readFileSync(projectPath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    const valid = validateEcsProjectV2(parsed);
    if (!valid.ok) {
      throw new Error(`Invalid ECS project JSON: ${valid.errors.join('; ')}`);
    }
    return parsed as EcsProjectV2;
  }
  return OBSIDIAN_CITADEL_PROJECT;
}

/**
 * Attempts to forward a JSON-RPC payload to a live local Vite Workstation bridge.
 * Returns `{ handled: false }` when no browser Workstation is connected so stdio
 * falls back seamlessly to the local headless `PixerMcpSession`.
 */
async function tryForwardToLiveBridge(
  bridgeOrigin: string,
  payload: unknown,
): Promise<{ handled: true; response: unknown | null } | { handled: false }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BRIDGE_RPC_TIMEOUT_MS);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    const res = await fetch(`${bridgeOrigin}/__pixer_bridge/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (res.status === 503) {
      return { handled: false };
    }
    if (res.status === 202) {
      return { handled: true, response: null };
    }
    if (res.ok) {
      const json = (await res.json()) as unknown;
      return { handled: true, response: json };
    }
    return { handled: false };
  } catch {
    return { handled: false };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Byte-accurate JSON-RPC framing parser supporting BOTH:
 * - LSP / MCP `Content-Length: <utf8-bytes>\r\n\r\n<payload>` framing (multi-byte UTF-8 safe)
 * - Newline-delimited JSON-RPC 2.0 (`\n`) framing (MCP stdio standard)
 */
export function createMcpFrameReader(onMessage: (utf8Payload: string) => void): (chunk: Buffer) => void {
  let buf: Buffer = Buffer.alloc(0);

  return (chunk: Buffer): void => {
    buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);

    while (buf.length > 0) {
      let skip = 0;
      while (skip < buf.length && (buf[skip] === 0x0d || buf[skip] === 0x0a)) {
        skip++;
      }
      if (skip > 0) {
        buf = buf.subarray(skip);
        if (buf.length === 0) break;
      }

      const headProbe = buf.subarray(0, Math.min(buf.length, 64)).toString('ascii');
      if (/^Content-Length:/i.test(headProbe)) {
        let sepIdx = buf.indexOf('\r\n\r\n');
        let sepLen = 4;
        const lfSepIdx = buf.indexOf('\n\n');
        if (lfSepIdx !== -1 && (sepIdx === -1 || lfSepIdx < sepIdx)) {
          sepIdx = lfSepIdx;
          sepLen = 2;
        }
        if (sepIdx === -1) break;

        const headerText = buf.subarray(0, sepIdx).toString('ascii');
        const match = /Content-Length:\s*(\d+)/i.exec(headerText);
        if (!match) {
          buf = buf.subarray(sepIdx + sepLen);
          continue;
        }
        const contentLength = Number(match[1]);
        if (!Number.isFinite(contentLength) || contentLength < 0 || contentLength > MAX_MCP_FRAME_BYTES) {
          throw new Error(`Invalid MCP Content-Length: ${match[1]}`);
        }
        const bodyStart = sepIdx + sepLen;
        if (buf.length < bodyStart + contentLength) break;

        const bodyText = buf.subarray(bodyStart, bodyStart + contentLength).toString('utf8');
        buf = buf.subarray(bodyStart + contentLength);
        onMessage(bodyText);
        continue;
      }

      const nlIdx = buf.indexOf(0x0a);
      if (nlIdx === -1) break;
      const lineText = buf.subarray(0, nlIdx).toString('utf8');
      buf = buf.subarray(nlIdx + 1);
      onMessage(lineText);
    }
  };
}

/**
 * Local Pixer MCP 2.0 Stdio Server (Zero external packages).
 * Auto-bridges to a live Vite Workstation at `127.0.0.1:3000/__pixer_bridge` when available,
 * and seamlessly falls back to local headless `PixerMcpSession` when offline or `--headless`.
 * Usage: npm run mcp [-- --project path/to/project.json] [-- --headless] [-- --bridge http://127.0.0.1:3000]
 */
function main(): void {
  const cli = parseCliConfig(process.argv.slice(2));
  const mcp = new PixerMcpSession(loadInitialProject(cli.projectPath), createStdioHostHooks());

  const sendResponse = (payload: unknown): void => {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
  };

  let queue: Promise<void> = Promise.resolve();

  const processPayloadText = async (text: string): Promise<void> => {
    const trimmed = text.trim();
    if (!trimmed) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      sendResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: invalid JSON payload' },
      });
      return;
    }

    if (cli.bridgeOrigin) {
      const forwarded = await tryForwardToLiveBridge(cli.bridgeOrigin, parsed);
      if (forwarded.handled) {
        if (forwarded.response !== null) sendResponse(forwarded.response);
        return;
      }
    }

    const resp = mcp.handleRequest(parsed);
    if (resp !== null) sendResponse(resp);
  };

  const feedChunk = createMcpFrameReader((payloadText) => {
    queue = queue.then(() => processPayloadText(payloadText));
  });

  process.stdin.on('data', (chunk: Buffer | string) => {
    try {
      feedChunk(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
    } catch (err) {
      sendResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: err instanceof Error ? err.message : 'Invalid MCP frame' },
      });
    }
  });
}

if (
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/pixer-mcp.ts')
) {
  main();
}
