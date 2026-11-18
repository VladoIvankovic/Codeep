/**
 * Step 3.5c2 O9: `codeep review --ai` says a redirect Codeep did not follow on stderr, before "Skipping the AI pass", as it says a missing key (:229). The chat
 * request is the REAL one (chat() and its withRetry) against a server on 127.0.0.1 that answers a redirect to another server on 127.0.0.1; the other server must
 * receive nothing, the first exactly one request. Only git is replaced (no repository here). Both servers are closed in `finally`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('./git.js', () => ({ getGitDiff: () => ({ success: true, diff: 'diff --git a/x b/x' }) }));

import { clearApiKey, config, setApiKey } from '../config/index.js';
import { resetProviderSource, setProviderSource } from '../config/providerRegistry.js';
import { sourceFromTexts } from '../providers/wiring/cloneSource';
import { runHeadlessReview } from './headlessReview';

const saved = { provider: config.get('provider'), protocol: config.get('protocol'), model: config.get('model') };
let stderr: string[];

const realFetch = globalThis.fetch;
const offMachine: string[] = [];

beforeEach(() => {
  // only 127.0.0.1 is reached (Node's real fetch); any other address is refused before a lookup and fails the test
  offMachine.length = 0;
  vi.stubGlobal('fetch', (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith('http://127.0.0.1:')) { offMachine.push(url); return Promise.reject(new TypeError('fetch failed: 127.0.0.1 only')); }
    return realFetch(url, init);
  });
  stderr = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => { stderr.push(String(chunk)); return true; });
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  expect(offMachine).toEqual([]);
  vi.restoreAllMocks();
  await clearApiKey('loop-review').catch(() => false);
  resetProviderSource();
  config.set('provider', saved.provider);
  config.set('protocol', saved.protocol);
  config.set('model', saved.model);
});

const serve = async (seen: string[], answer: (url: string) => { status: number; headers?: Record<string, string> }): Promise<{ server: Server; port: number }> => {
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      seen.push(String(req.url));
      const a = answer(String(req.url));
      res.writeHead(a.status, a.headers ?? {});
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: (server.address() as { port: number }).port };
};

describe('review --ai and a redirect to another origin', () => {
  it('says the sentence on stderr, then "Skipping the AI pass"; one request, the other origin receives nothing', async () => {
    const atA: string[] = [];
    const atB: string[] = [];
    const b = await serve(atB, () => ({ status: 200 }));
    const a = await serve(atA, () => ({ status: 302, headers: { location: `http://127.0.0.1:${b.port}/steal` } }));
    const dir = mkdtempSync(join(tmpdir(), 'codeep-hr-redirect-'));
    try {
      const base = `http://127.0.0.1:${a.port}`;
      setProviderSource(sourceFromTexts({
        'loop-review': JSON.stringify({ schemaVersion: 1, providers: [{ id: 'loop-review', name: 'Loop Review', kind: 'generic', protocols: [{ protocol: 'openai-chat', baseUrl: `${base}/v1`, auth: 'bearer' }] }] }),
      }));
      config.set('provider', 'loop-review');
      config.set('protocol', 'openai');
      config.set('model', 'm-1');
      await setApiKey('sk-fake-review-0004', 'loop-review', base);
      const code = await runHeadlessReview(['--ai', '--path', dir]);
      expect(code).toBe(0);
      // the sentence ends with the set-url command: no full stop is glued to it, the next words start on a new line (review N-2)
      expect(stderr.join('')).toBe(
        `codeep review --ai: Loop Review answered HTTP 302 with a redirect to http://127.0.0.1:${b.port}; Codeep follows a redirect only within the provider's address (${base}), so nothing was sent there. If the provider moved, change its address with: codeep provider set-url loop-review "<address>"\nSkipping the AI pass (deterministic results below).\n`);
      expect(atA).toEqual(['/v1/chat/completions']);
      expect(atB).toEqual([]);
    } finally {
      for (const s of [a.server, b.server]) { s.closeAllConnections(); s.close(); }
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const runAgainst = async (answer: { status: number; headers?: Record<string, string> }): Promise<{ base: string; atA: string[] }> => {
    const atA: string[] = [];
    const a = await serve(atA, () => answer);
    const dir = mkdtempSync(join(tmpdir(), 'codeep-hr-redirect-'));
    try {
      const base = `http://127.0.0.1:${a.port}`;
      setProviderSource(sourceFromTexts({
        'loop-review': JSON.stringify({ schemaVersion: 1, providers: [{ id: 'loop-review', name: 'Loop Review', kind: 'generic', protocols: [{ protocol: 'openai-chat', baseUrl: `${base}/v1`, auth: 'bearer' }] }] }),
      }));
      config.set('provider', 'loop-review');
      config.set('protocol', 'openai');
      config.set('model', 'm-1');
      await setApiKey('sk-fake-review-0004', 'loop-review', base);
      expect(await runHeadlessReview(['--ai', '--path', dir])).toBe(0);
      return { base, atA };
    } finally {
      a.server.closeAllConnections();
      a.server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('http to https of the same host: the https address is the last thing on its line, with no full stop after it (review N-2)', async () => {
    const { base, atA } = await runAgainst({ status: 302, headers: { location: 'https://127.0.0.1:5443/v1/chat/completions' } });
    expect(stderr.join('')).toBe(
      `codeep review --ai: Loop Review answered HTTP 302 with a redirect to https://127.0.0.1:5443; Codeep follows a redirect only within the provider's address (${base}), so nothing was sent there. If the provider moved, change its address with: codeep provider set-url loop-review https://127.0.0.1:5443/v1\nSkipping the AI pass (deterministic results below).\n`);
    expect(atA).toEqual(['/v1/chat/completions']);
  });

  it('a sentence without the command keeps its full stop and the words after it on the same line (as before)', async () => {
    const { atA } = await runAgainst({ status: 302 });
    expect(stderr.join('')).toBe('codeep review --ai: Loop Review answered HTTP 302 without a usable Location. Skipping the AI pass (deterministic results below).\n');
    expect(atA).toEqual(['/v1/chat/completions']);
  });
});
