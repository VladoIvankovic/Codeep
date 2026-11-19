import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// `codeep account purge-keys`, run the way the binary runs it (main() reads process.argv), with purgeKeys answering what the cloud functions answer. Step
// 3.5c4a: a refused redirect is a CloudRefused, a truthy object, so the frame must check it first: never " done." and never exit 0 for it. The request
// itself (DELETE /api/keys with a body, refused on a redirect to another origin) is driven against two loopback servers in cloudRequest.sites.test.ts.
// Nothing here reaches the network (purgeKeys is a mock, and fetch refuses everything) or the keychain.
vi.mock('../utils/git', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/git')>()),
  getGitStatus: vi.fn(() => ({ isRepo: false })),
}));
vi.mock('../utils/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/logger')>()),
  logAppError: vi.fn(),
}));
vi.mock('../config/index', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config/index')>()),
  getSyncToken: vi.fn(() => 'tok-fake-sync-0003'),
}));
vi.mock('../utils/codeepCloud', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/codeepCloud')>()),
  purgeKeys: vi.fn(),
  runAccountFlow: vi.fn(async () => { throw new Error('the interactive account flow must not run'); }),
}));
vi.mock('./configWatch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./configWatch')>()),
  watchConfig: vi.fn(() => ({ stop: () => {} })),
}));

import { purgeKeys } from '../utils/codeepCloud';
import { cloudRefused } from '../utils/cloudRequest';

class Exited extends Error {}

let output: string[];
const savedArgv = process.argv;
const DASH = String.fromCodePoint(0x2014);

/** Load main.ts as `codeep account purge-keys` and return the exit code. */
async function purge(): Promise<number | undefined> {
  const codes: Array<number | undefined> = [];
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    codes.push(code);
    if (codes.length === 1) throw new Exited();
  }) as never);
  process.argv = ['node', 'codeep', 'account', 'purge-keys'];
  vi.resetModules();
  const { main } = await import('./main');
  await main().catch((err) => { if (!(err instanceof Exited)) throw err; });
  await vi.waitFor(() => expect(codes.length).toBeGreaterThan(0));
  return codes[0];
}

beforeEach(() => {
  output = [];
  vi.stubGlobal('fetch', async (url: unknown) => { throw new TypeError(`this test reaches no network: ${String(url)}`); });
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { output.push(args.join(' ')); });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process.stdout, 'write').mockImplementation(((text: unknown) => { output.push(String(text)); return true; }) as never);
});

afterEach(() => {
  process.argv = savedArgv;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('codeep account purge-keys', () => {
  it('a refused redirect: " failed - <clause>.", exit 1 (not " done.", not 0)', async () => {
    vi.mocked(purgeKeys).mockResolvedValue(cloudRefused({ reason: 'foreign', status: 302, method: 'DELETE', from: 'https://codeep.dev', to: 'https://www.codeep.dev' }));
    expect(await purge()).toBe(1);
    expect(output).toContain('  Deleting all your API keys from codeep.dev...');
    expect(output).toContain(` failed ${DASH} codeep's cloud answered HTTP 302 with a redirect to https://www.codeep.dev; Codeep follows a redirect only within https://codeep.dev, so nothing was sent there.`);
    expect(output.join('\n')).not.toContain('done.');
  });

  it('a method refusal within the origin: its own clause, exit 1', async () => {
    vi.mocked(purgeKeys).mockResolvedValue(cloudRefused({ reason: 'method', status: 301, method: 'DELETE', from: 'https://codeep.dev', to: 'https://codeep.dev' }));
    expect(await purge()).toBe(1);
    expect(output).toContain(` failed ${DASH} codeep's cloud answered HTTP 301 to a DELETE; Codeep does not turn a request into another method, so it was not followed.`);
  });

  it('as before: true is " done." and exit 0, false is " failed." and exit 1', async () => {
    vi.mocked(purgeKeys).mockResolvedValue(true);
    expect(await purge()).toBe(0);
    expect(output).toContain(' done. (Local keychain keys are untouched.)');
    output = [];
    vi.mocked(purgeKeys).mockResolvedValue(false);
    expect(await purge()).toBe(1);
    expect(output).toContain(' failed.');
  });
});
