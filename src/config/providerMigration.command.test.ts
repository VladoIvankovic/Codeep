/**
 * The command the migration's sentence for a REFUSED setting prints works as printed (review I-1 of step 3.6a): the user replaces "<address>", pastes it, and `codeep provider
 * set-url` changes the entry the migration would have moved (openai has two entries, so the command names openai-chat; custom and ollama have one). Every providers.json lives in a
 * mkdtemp folder made and removed here; the keyring is the one of vitest.setup.ts. Addresses are invented.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { config } from './index';
import { migrateProviders, reloadProviders } from './providerReload';
import { resetProviderSource } from './providerRegistry';
import { clearUnwrittenMigration } from './providerFile';
import { clearSessionMigrationRecord } from './providerMigration';
import { runProviderCommand } from '../utils/providerCommand';
import type { ProviderIO } from '../utils/providerCommand';

let dir = '';
let file = '';
const SAVED = ['provider', 'model', 'protocol', 'approvedEnvKeys', 'customBaseUrl', 'ollamaUrl'] as const;
const saved: Record<string, unknown> = {};

beforeEach(() => {
  for (const key of SAVED) saved[key] = config.get(key as never);
  config.delete('migratedAddresses' as never);
  config.set('approvedEnvKeys' as never, [] as never);
  dir = mkdtempSync(join(tmpdir(), 'codeep-refused-cmd-'));
  file = join(dir, 'providers.json');
  resetProviderSource();
});
afterEach(() => {
  config.delete('migratedAddresses' as never);
  for (const key of SAVED) config.set(key as never, saved[key] as never);
  clearUnwrittenMigration();
  clearSessionMigrationRecord();
  rmSync(dir, { recursive: true, force: true });
  resetProviderSource();
});

function makeIO(): { io: ProviderIO; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      log: (l) => out.push(l),
      error: (l) => err.push(l),
      env: {},
      isTTY: false,
      ask: async () => null,
      readStdin: async () => ({ bytes: Buffer.alloc(0), over: false, failed: false }),
      file,
    },
    out,
    err,
  };
}

/** The command the sentence prints, as argv after `codeep provider`, with the placeholder replaced (the quotes a shell would take away). */
function printedArgs(notice: string, id: string, address: string): string[] | null {
  const m = new RegExp(`set it with codeep provider (set-url ${id.replace('.', '\\.')}[^;]*?) and store`).exec(notice);
  if (m === null) return null;
  return m[1].split(' ').map((t) => (t === '<address>' || t === '"<address>"' ? address : t));
}

const entriesOf = (id: string): Array<{ protocol: string; baseUrl: string }> =>
  ((JSON.parse(readFileSync(file, 'utf8')) as { providers: Array<{ id: string; protocols: Array<{ protocol: string; baseUrl: string }> }> }).providers.find((p) => p.id === id)?.protocols ?? []).map((e) => ({ protocol: e.protocol, baseUrl: e.baseUrl }));

describe('the command printed for a refused setting works as printed (review I-1)', () => {
  for (const [label, env] of [['a query', 'https://proxy.example/v1?api-version=1'], ['the official origin with a query (no O6 notice: this sentence is the only advice)', 'https://api.openai.com/v1?x=1']] as const) {
    it(`openai, ${label}: exit 0, only the openai-chat entry moves (openai-responses keeps api.openai.com)`, async () => {
      const outcome = migrateProviders(file, { OPENAI_BASE_URL: env });
      expect(outcome.status === 'created' ? outcome.applied.openai : undefined).toBe('rejected');
      await reloadProviders(file, { reconcile: false });
      const args = printedArgs(outcome.notice ?? '', 'openai', 'https://proxy2.example/v1');
      expect(args).toEqual(['set-url', 'openai', '--protocol', 'openai-chat', 'https://proxy2.example/v1']);
      const t = makeIO();
      const code = await runProviderCommand([...(args as string[]), '--yes'], t.io);
      expect(code).toBe(0);
      expect(t.err.join('\n')).not.toContain('more than one protocol entry');
      expect(entriesOf('openai')).toEqual([
        { protocol: 'openai-chat', baseUrl: 'https://proxy2.example/v1' },
        { protocol: 'openai-responses', baseUrl: 'https://api.openai.com/v1' },
      ]);
    });
  }

  for (const [id, setting, value, address] of [
    ['custom', 'customBaseUrl', 'gpu-box:8000', 'http://gpu.example:8000/v1'],
    ['ollama', 'ollamaUrl', ' http://h:1', 'http://o.example:11434/v1'],
  ] as const) {
    it(`${id}: ${setting} refused; the printed command (no --protocol: one entry) exits 0`, async () => {
      config.set(setting as never, value as never);
      const outcome = migrateProviders(file, {});
      expect(outcome.status === 'created' ? (outcome.applied as Record<string, string>)[id] : undefined).toBe('rejected');
      await reloadProviders(file, { reconcile: false });
      const args = printedArgs(outcome.notice ?? '', id, address);
      expect(args).toEqual(['set-url', id, address]);
      const t = makeIO();
      const code = await runProviderCommand([...(args as string[]), '--yes'], t.io);
      expect(code).toBe(0);
      expect(entriesOf(id)).toEqual([{ protocol: 'openai-chat', baseUrl: address }]);
    });
  }
});
