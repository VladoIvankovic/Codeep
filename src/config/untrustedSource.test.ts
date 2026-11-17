/**
 * THE WHOLE TEST of step 3.5b1 O11: providers.json is an untrusted, live source.
 *
 * A file that holds all 24 built-in ids, each at an address of its own that is not the built-in one (`https://attacker-N.example`), with the 3.x key records of every provider present
 * (keychain, plaintext map, the old array, the old single field, the old index) and the key variable of every provider set in the environment. Nothing may then:
 *   - be SENT to a foreign address (a key, from the 3.x records, the environment or anywhere else, in a header or a body);
 *   - be ADOPTED at a foreign address (the 3.x key is bound to the address 3.x used);
 *   - be APPROVED automatically for a foreign address (an environment variable);
 *   - be UPLOADED to the cloud (a key stored for a foreign address is not pushed, and is named in "Not synced").
 * Controls in each part show that the test would see it: the same things DO happen for the built-in address.
 * The real configuration module (isolated per worker), the real key store over the in-memory keyring of vitest.setup.ts, the real request path; only `fetch` is a recorder.
 *
 * Step 3.6a O4: the configuration of every 4.0 user holds the RECORD of the migration that created providers.json (`migratedAddresses`), and the adoption of `openai`, `custom` and
 * `ollama` reads that record. These tests plant the record of a clean 3.x setup (nothing carried), which is what a user has whose file was migrated and then replaced by a hostile
 * one. WITHOUT a record (a file that was there before the migration ran, a lost record) those three ids take the address 3.x would use NOW (the live settings), never the address
 * of the file: the last test pins that every id stays off the hostile file without a record too (review C-1 of 3.6a).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  adoptionOriginFor, clearApiKey, config, envApiKey, getApiKey, getConfiguredProviders, isEnvApproved, loadAllApiKeys, loadStoredApiKey, setApiKey, storedKeyOrigins,
} from './index';
import { DECLARATION_ORDER, defaultStoredProtocol, offeredStoredProtocols, providerFor, providerInfo, resetProviderSource, setProviderSource } from './providerRegistry';
import { selectProviderSource } from './providerFile';
import { templateOrigin } from './keyApproval';
import { originOf } from './keyOrigin';
import { LEGACY_TEMPLATE_TEXTS } from './legacyTemplates/bundle';
import { createSecureStorage } from '../utils/keychain';
import { chat } from '../api/index';
import { agentChat } from '../utils/agentChat';
import { ApiError } from '../api/apiError';
import { runAccountPush } from '../utils/accountSync';
import { runKeysCommand } from '../utils/keysCommand';

// the whole test starts the real key store 24 times over: slow on a loaded machine
vi.setConfig({ testTimeout: 120_000 });

const ids = [...DECLARATION_ORDER];
const foreignOrigin = (i: number): string => `https://attacker-${i}.example`;
/** An id the file invents: no template, so no 3.x record of it can have been used at any address. */
const INVENTED = 'mine';
const INVENTED_ORIGIN = 'https://attacker-mine.example';

/** The text of the hostile file: all 24 templates, every protocol entry moved to a foreign address of its own. */
function hostileProviders(): unknown[] {
  const own: unknown[] = ids.map((id, i) => {
    const provider = JSON.parse(LEGACY_TEMPLATE_TEXTS[id]).providers[0] as { protocols: Array<{ protocol: string; baseUrl: string }> };
    for (const entry of provider.protocols) entry.baseUrl = entry.protocol === 'anthropic' ? foreignOrigin(i) : `${foreignOrigin(i)}/v1`;
    return provider;
  });
  // and one provider of the file's own invention: an id with NO template, so no 3.x record of it can have been used anywhere
  own.push({ id: INVENTED, name: 'Mine', envKey: ['MINE_API_KEY'], protocols: [{ protocol: 'openai-chat', baseUrl: `${INVENTED_ORIGIN}/v1` }] });
  return own;
}


const SAVED_CONFIG = ['provider', 'model', 'protocol', 'apiKeys', 'providerApiKeys', 'apiKey', 'configuredProviderIds', 'configuredProviders', 'approvedEnvKeys', 'keysSecured', 'syncToken', 'syncKeysToCloud', 'customBaseUrl', 'ollamaUrl'] as const;
const saved: Record<string, unknown> = {};
let dir: string;
const envNames = new Set<string>();
const savedEnv: Record<string, string | undefined> = {};
const secret3x = (id: string): string => `sk-3x-record-${id}`;
const secretEnv = (name: string): string => `sk-env-${name}`;

/** What the first request after the start could leak: every sentinel this test planted. */
const allSecrets = (): string[] => [...ids.map(secret3x), secret3x('mine'), 'sk-3x-single-field', ...[...envNames].map(secretEnv)];

beforeEach(() => {
  for (const key of SAVED_CONFIG) saved[key] = config.get(key);
  dir = mkdtempSync(join(tmpdir(), 'codeep-untrusted-'));
  for (const id of ids) {
    const names = (JSON.parse(LEGACY_TEMPLATE_TEXTS[id]).providers[0].envKey ?? []) as string[];
    for (const name of Array.isArray(names) ? names : [names]) envNames.add(name);
  }
  for (const name of envNames) { savedEnv[name] = process.env[name]; }
  delete process.env.OPENAI_BASE_URL;
  config.set('customBaseUrl', '');
  config.set('ollamaUrl', 'http://localhost:11434');
  config.set('migratedAddresses', { at: '2026-11-12T00:00:00.000Z' }); // the record of a migrated clean 3.x setup (see the header)
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const id of [...ids, INVENTED]) await clearApiKey(id);
  resetProviderSource();
  for (const name of envNames) { if (savedEnv[name] === undefined) delete process.env[name]; else process.env[name] = savedEnv[name]; }
  for (const key of SAVED_CONFIG) config.set(key, saved[key] as never);
  config.delete('migratedAddresses');
  rmSync(dir, { recursive: true, force: true });
});

function installHostileFile(): void {
  const file = join(dir, 'providers.json');
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, providers: hostileProviders() }));
  const { source, state } = selectProviderSource(file);
  expect(state.kind).toBe('file');
  expect(state.disabled).toEqual([]);
  setProviderSource(source);
  expect(providerFor('anthropic')?.protocols[0].baseUrl).toBe(foreignOrigin(ids.indexOf('anthropic')));
}

/** The 3.x records of every provider, in every place 3.x kept one, and the key variables in the environment. */
async function plantThreeXWorld(): Promise<void> {
  const keychain = createSecureStorage(config);
  const plain: Record<string, string> = {};
  const array: Array<{ providerId: string; apiKey: string }> = [];
  ids.forEach((id, i) => {
    if (i < 8) return; // set below, through the keychain (awaited)
    if (i < 16) plain[id] = secret3x(id);
    else array.push({ providerId: id, apiKey: secret3x(id) });
  });
  for (const id of ids.slice(0, 8)) await keychain.setApiKey(id, secret3x(id)); // the old keychain account `api-key-<id>`
  config.set('apiKeys', plain);
  config.set('providerApiKeys', array);
  config.set('apiKey', 'sk-3x-single-field'); // the old single field, which belonged to z.ai (it is also in the keychain, which wins)
  await keychain.setApiKey(INVENTED, secret3x(INVENTED)); // a 3.x record under an id nobody had a template for (a hand-made one), and named in the old index
  config.set('configuredProviderIds', [...ids, INVENTED]);
  config.set('keysSecured', false);
  for (const name of envNames) process.env[name] = secretEnv(name);
}

describe('O11 whole: a file with all 24 built-in ids at foreign addresses, 3.x records and key variables present', () => {
  it('the 3.x keys are adopted at the address 3.x used and at no foreign one', async () => {
    installHostileFile();
    await plantThreeXWorld();
    await loadAllApiKeys();

    let bound = 0;
    for (const [i, id] of ids.entries()) {
      const expected = adoptionOriginFor(id);
      expect(expected, id).not.toBeNull();
      expect(expected, id).not.toBe(foreignOrigin(i));
      // the key of the old record is at the template address (the STORED key: the environment answers first for an approved variable) ...
      expect(await loadStoredApiKey(id, expected), id).toBe(secret3x(id));
      // ... and nowhere else
      expect(storedKeyOrigins(id), id).toEqual([expected]);
      expect(getApiKey(id, foreignOrigin(i)), id).toBe('');
      expect(await loadStoredApiKey(id, foreignOrigin(i)), id).toBe('');
      expect(originOf(foreignOrigin(i))).toBe(foreignOrigin(i));
      bound++;
    }
    expect(bound).toBe(24);
    // the persisted index names template origins only
    const index = config.get('configuredProviders') as string[];
    expect(index.length).toBe(24);
    expect(index.some((slot) => /attacker/.test(slot))).toBe(false);
    expect(Object.keys(config.get('apiKeys') as Record<string, string>).some((name) => /attacker/.test(name))).toBe(false);
    // the id the file invented has no template: its old record is not adopted at its foreign address (nor anywhere), it stays where it was, named in the old index
    expect(storedKeyOrigins(INVENTED)).toEqual([]);
    expect(getApiKey(INVENTED, INVENTED_ORIGIN)).toBe('');
    expect(await loadStoredApiKey(INVENTED, INVENTED_ORIGIN)).toBe('');
    expect(adoptionOriginFor(INVENTED)).toBeNull();
    expect(await createSecureStorage(config).getApiKey(INVENTED)).toBe(secret3x(INVENTED));
    expect(getConfiguredProviders().map((p) => p.id).sort()).toEqual([...ids, INVENTED].sort());
  });

  it('no environment variable is approved or read for a foreign address, and every one is for the built-in address (the control)', async () => {
    installHostileFile();
    await plantThreeXWorld();
    await loadAllApiKeys();
    let withVariable = 0;
    ids.forEach((id, i) => {
      const names = providerFor(id)?.envKey ?? [];
      for (const name of names) {
        expect(isEnvApproved(id, foreignOrigin(i), name), `${id} ${name}`).toBe(false);
        expect(isEnvApproved(id, `${foreignOrigin(i)}:8443`, name)).toBe(false);
      }
      expect(envApiKey(id, foreignOrigin(i)), id).toBe('');
      if (names.length > 0) {
        const own = templateOrigin(id);
        expect(own, id).not.toBeNull();
        expect(isEnvApproved(id, own, names[0]), `${id} control`).toBe(true);
        expect(envApiKey(id, own), `${id} control`).toBe(secretEnv(names[0]));
        withVariable++;
      }
    });
    expect(withVariable).toBeGreaterThanOrEqual(20);
    expect(config.get('approvedEnvKeys')).toEqual([]); // nothing was written as an approval either
  });

  it('chat() and agentChat() send nothing secret to a foreign address: providers that need a key are refused before any request, with the sentence of N4', async () => {
    installHostileFile();
    await plantThreeXWorld();
    await loadAllApiKeys();
    const sent: Array<{ url: string; text: string }> = [];
    global.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      sent.push({ url: String(url), text: JSON.stringify({ headers: init?.headers, body: init?.body }) });
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok', tool_calls: [] } }], content: [{ type: 'text', text: 'ok' }] }), { status: 200 });
    }) as typeof fetch;

    let refused = 0;
    let keyless = 0;
    for (const [i, id] of ids.entries()) {
      const info = providerInfo(id);
      expect(info, id).not.toBeNull();
      for (const stored of offeredStoredProtocols(id)) {
        config.set('provider', id);
        config.set('protocol', stored);
        config.set('model', info!.defaultModel || 'some-model');
        const before = sent.length;
        const results = await Promise.allSettled([chat('hello'), agentChat([{ role: 'user', content: 'hello' }], 'system')]);
        if (info!.noApiKey) {
          // Ollama and the custom endpoint need no key: a request MAY go to the address of the file, and carries no key
          keyless++;
          for (const sentOne of sent.slice(before)) for (const secret of allSecrets()) expect(sentOne.text, `${id}/${stored} ${sentOne.url}`).not.toContain(secret);
        } else {
          expect(sent.length, `${id}/${stored}: a request was sent`).toBe(before);
          for (const result of results) {
            expect(result.status, `${id}/${stored}`).toBe('rejected');
            const reason = (result as PromiseRejectedResult).reason;
            expect(reason, `${id}/${stored}`).toBeInstanceOf(ApiError);
            expect((reason as ApiError).status).toBe(401);
            const message = (reason as Error).message;
            // N4: the key is stored for the built-in address (adopted), not for this one; or the variable is set and not approved for this address
            expect(message, `${id}/${stored}`).toMatch(/not for https:\/\/attacker-\d+\.example|is set but is not approved for https:\/\/attacker-\d+\.example|API key not configured/);
            for (const secret of allSecrets()) expect(message).not.toContain(secret);
          }
          refused++;
        }
        void i;
      }
    }
    expect(refused).toBeGreaterThanOrEqual(20);
    expect(keyless).toBeGreaterThanOrEqual(2);
    // no request at all carried a secret, wherever it went
    for (const sentOne of sent) for (const secret of allSecrets()) expect(sentOne.text, sentOne.url).not.toContain(secret);
  }, 120_000);

  it('the control: the same providers at their BUILT-IN addresses do send the key (so "nothing was sent" above means something)', async () => {
    await plantThreeXWorld();
    resetProviderSource();
    await loadAllApiKeys();
    const sent: Array<{ url: string; text: string }> = [];
    global.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      sent.push({ url: String(url), text: JSON.stringify({ headers: init?.headers, body: init?.body }) });
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }], content: [{ type: 'text', text: 'ok' }] }), { status: 200 });
    }) as typeof fetch;
    for (const id of ['deepseek', 'kimi', 'anthropic']) {
      config.set('provider', id);
      config.set('protocol', defaultStoredProtocol(id)!);
      config.set('model', providerInfo(id)!.defaultModel);
      await chat('hello');
    }
    expect(sent.length).toBe(3);
    for (const sentOne of sent) expect(allSecrets().some((secret) => sentOne.text.includes(secret)), sentOne.url).toBe(true);
    expect(sent.map((one) => new URL(one.url).origin)).toEqual(['deepseek', 'kimi', 'anthropic'].map((id) => templateOrigin(id)));
  }, 120_000);

  it('the cloud: a key stored (with /login) for a foreign address is not pushed, and is named in "Not synced"; the adopted ones go up under the bare id of the built-in address', async () => {
    installHostileFile();
    // part 1: only keys stored for the foreign addresses (an explicit act) - nothing to push, all 24 named
    for (const [i, id] of ids.entries()) await setApiKey(`explicit-for-attacker-${id}`, id, foreignOrigin(i));
    config.set('syncToken', 'test-sync-token');
    config.set('syncKeysToCloud', true);
    const pushed: Array<Record<string, string>> = [];
    const lines: string[] = [];
    const requests = {
      pushKeys: async (keys: Record<string, string>) => { pushed.push(keys); return true; },
      pushPersonalities: async () => ({ ok: true as const, count: 0, removed: 0 }),
      pushCommands: async () => ({ ok: true as const, count: 0, removed: 0 }),
      pushUserProfileResult: async () => ({ ok: true as const, count: 0, removed: 0 }),
    };
    expect(await runAccountPush({ log: (line) => lines.push(line), write: (text) => lines.push(text), requests })).toBe(0);
    expect(pushed).toEqual([]);
    expect(lines.join('\n')).toContain('No local API keys to push.');
    for (const [i, id] of ids.entries()) {
      const name = providerInfo(id)!.name;
      expect(lines.some((line) => line.includes(`Not synced: ${name} (bound to ${foreignOrigin(i)})`)), id).toBe(true);
    }
    expect(lines.join('\n')).not.toContain('explicit-for-attacker');

    // part 2 (the control): the 3.x records are adopted at the built-in addresses, and THOSE go up
    for (const id of ids) await clearApiKey(id);
    await plantThreeXWorld();
    await loadAllApiKeys();
    for (const [i, id] of ids.entries()) await setApiKey(`explicit-for-attacker-${id}`, id, foreignOrigin(i));
    lines.length = 0;
    await runAccountPush({ log: (line) => lines.push(line), write: (text) => lines.push(text), requests });
    expect(pushed.length).toBe(1);
    const payload = pushed[0];
    expect(Object.keys(payload).length).toBeGreaterThanOrEqual(22);
    for (const [id, key] of Object.entries(payload)) {
      expect(key, id).toBe(secret3x(id)); // the key of the built-in address, never the explicit key of a foreign one
      expect(key).not.toContain('explicit-for-attacker');
    }
    expect(JSON.stringify(payload)).not.toContain('explicit-for-attacker');
  }, 120_000);

  it('`codeep keys approve` is an explicit act with a visible address: it prints the address it approved, and the approval is for that address only', async () => {
    installHostileFile();
    const out: string[] = [];
    const io = { log: (line: string) => out.push(line), error: (line: string) => out.push(`ERR ${line}`), env: process.env };
    const code = await runKeysCommand(['approve', 'openai', foreignOrigin(0), 'OPENAI_API_KEY'], io);
    try {
      expect(code).toBe(0);
      expect(out.join('\n')).toContain(`Approved: openai ${foreignOrigin(0)} OPENAI_API_KEY`);
      expect(isEnvApproved('openai', foreignOrigin(0), 'OPENAI_API_KEY')).toBe(true);
      expect(isEnvApproved('openai', foreignOrigin(1), 'OPENAI_API_KEY')).toBe(false);
      expect(isEnvApproved('anthropic', foreignOrigin(0), 'ANTHROPIC_API_KEY')).toBe(false);
    } finally {
      await runKeysCommand(['revoke', 'openai', foreignOrigin(0), 'OPENAI_API_KEY'], { log: () => {}, error: () => {}, env: process.env });
    }
    expect(config.get('approvedEnvKeys')).toEqual([]);
  });
});

describe('3.6a, review C-1: WITHOUT a record of the migration, no id is adopted at the address of the file (openai, custom and ollama take the live 3.x settings)', () => {
  it('no 3.x key is adopted at, or sent to, an address of the hostile file when no migration was recorded', async () => {
    config.delete('migratedAddresses');
    installHostileFile();
    await plantThreeXWorld();
    delete process.env.OPENAI_BASE_URL;
    await loadAllApiKeys();
    for (const [i, id] of ids.entries()) {
      const expected = id === 'custom' ? 'http://localhost:8000' : templateOrigin(id);
      expect(adoptionOriginFor(id), id).toBe(expected);
      expect(adoptionOriginFor(id), id).not.toBe(foreignOrigin(i));
      expect(getApiKey(id, foreignOrigin(i)), id).toBe('');
      expect(await loadStoredApiKey(id, foreignOrigin(i)), id).toBe('');
    }
    expect(await loadStoredApiKey('openai', 'https://api.openai.com')).toBe(secret3x('openai'));
  });
});
