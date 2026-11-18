/**
 * Step 3.5c2 O9: an image pasted into the TUI goes to a hosted vision tool (Z.AI or MiniMax, renderer/main.ts onImagePaste). A redirect of that request to another
 * origin is refused (the body is the image) and the App shows "Image error: <the sentence>". The request is the REAL callZaiVisionApi against a server on
 * 127.0.0.1 that answers a redirect to another server on 127.0.0.1: the other receives nothing, the first one request. Screen, terminal and clipboard are stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { Server } from 'node:http';

vi.mock('../utils/clipboard.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/clipboard.js')>()),
  readImageFromClipboard: vi.fn(() => 'data:image/png;base64,AAAA'),
}));

import { App } from './App';
import { callZaiVisionApi } from '../utils/mcpIntegration';

type Internals = {
  screen: Record<string, (...args: unknown[]) => unknown>;
  input: Record<string, (...args: unknown[]) => unknown>;
  pasteFromClipboard: () => void;
};

let running: App | null = null;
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
});
afterEach(async () => {
  await new Promise((resolve) => setImmediate(resolve));
  running?.stop();
  running = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  expect(offMachine).toEqual([]);
});

const serve = async (seen: Array<{ url: string; body: string }>, answer: () => { status: number; headers?: Record<string, string> }): Promise<{ server: Server; port: number }> => {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += String(c); });
    req.on('end', () => { seen.push({ url: String(req.url), body }); const a = answer(); res.writeHead(a.status, a.headers ?? {}); res.end('{}'); });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: (server.address() as { port: number }).port };
};

describe('image paste and a redirect to another origin', () => {
  it('shows "Image error: <the sentence>"; the image went to one address only', async () => {
    const atA: Array<{ url: string; body: string }> = [];
    const atB: Array<{ url: string; body: string }> = [];
    const b = await serve(atB, () => ({ status: 200 }));
    const a = await serve(atA, () => ({ status: 307, headers: { location: `http://127.0.0.1:${b.port}/steal` } }));
    try {
      const base = `http://127.0.0.1:${a.port}`;
      const app = new App({
        onSubmit: vi.fn(async () => {}), onCommand: vi.fn(), onExit: vi.fn(),
        getStatus: () => ({ version: '4.0.0', provider: 'X', model: 'm', agentMode: 'off', projectPath: '/tmp/project', hasWriteAccess: false, sessionId: '', messageCount: 0 }),
        onImagePaste: async (imageData: string) => { await callZaiVisionApi(`${base}/api/paas/v4`, 'sk-fake-image-0005', 'Describe this image in detail.', imageData); },
      });
      const internals = app as unknown as Internals;
      process.stdout.removeListener('resize', internals.screen.resizeHandler as () => void);
      for (const method of ['init', 'cleanup', 'render', 'fullRender', 'invalidate']) vi.spyOn(internals.screen, method).mockImplementation(() => {});
      for (const method of ['start', 'stop']) vi.spyOn(internals.input, method).mockImplementation(() => {});
      app.start();
      running = app;
      const notices: string[] = [];
      vi.spyOn(app, 'notify').mockImplementation((m: string) => { notices.push(m); });
      internals.pasteFromClipboard.call(app);
      await vi.waitFor(() => expect(notices.some((n) => n.startsWith('Image error:'))).toBe(true));
      expect(notices).toContain(
        `Image error: Z.AI answered HTTP 307 with a redirect to http://127.0.0.1:${b.port}; Codeep follows a redirect only within the provider's address (${base}), so nothing was sent there.`);
      expect(atA.map((s) => s.url)).toEqual(['/api/paas/v4/chat/completions']);
      expect(atA[0].body).toContain('data:image/png;base64,AAAA');
      expect(atB).toEqual([]);
    } finally {
      for (const s of [a.server, b.server]) { s.closeAllConnections(); s.close(); }
    }
  });
});
