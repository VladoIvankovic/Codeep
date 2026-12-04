/**
 * `codeep provider list` and `show` (step 3.5b2 V4, O5, O12, O10 d/e/i): what the file and the registry know, without one value of a key or a variable, without a raw byte of the file,
 * and without touching the keychain. The keychain of this file is an in-memory fake that COUNTS every call (it replaces the one of vitest.setup.ts): list and show make none, not even
 * the probe of utils/keychain.ts, with ONE named exception (step 3.5c3b Q11, review F-1): the bare 3.x account of an id the old index names that has no slot is READ, without the
 * probe and without a write (the tests of "a key of Codeep 3" pin which accounts and that nothing is written). Keys and variable values are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rmSync, writeFileSync } from 'fs';

const keyring = vi.hoisted(() => ({ calls: 0, store: new Map<string, string>(), reads: [] as string[], writes: [] as string[], failReads: new Set<string>() }));
vi.mock('@napi-rs/keyring', () => {
  const key = (service: string, account: string): string => `${service}::${account}`;
  class AsyncEntry {
    constructor(private service: string, private account: string) { keyring.calls++; }
    async getPassword() {
      keyring.calls++;
      keyring.reads.push(this.account);
      if (keyring.failReads.has(this.account)) throw new Error('access to the item was refused'); // a locked keychain, a refused prompt
      return keyring.store.get(key(this.service, this.account)) ?? null;
    }
    async setPassword(value: string) { keyring.calls++; keyring.writes.push(`set ${this.account}`); keyring.store.set(key(this.service, this.account), value); }
    async deletePassword() { keyring.calls++; keyring.writes.push(`delete ${this.account}`); return keyring.store.delete(key(this.service, this.account)); }
    async deleteCredential() { keyring.calls++; keyring.writes.push(`delete ${this.account}`); return keyring.store.delete(key(this.service, this.account)); }
  }
  class Entry {
    constructor(private service: string, private account: string) { keyring.calls++; }
    getPassword() { keyring.calls++; keyring.reads.push(this.account); return keyring.store.get(key(this.service, this.account)) ?? null; }
    setPassword(value: string) { keyring.calls++; keyring.store.set(key(this.service, this.account), value); }
    deletePassword() { keyring.calls++; return keyring.store.delete(key(this.service, this.account)); }
    deleteCredential() { keyring.calls++; return keyring.store.delete(key(this.service, this.account)); }
  }
  return { AsyncEntry, Entry };
});

import { config, setApiKey } from '../config/index';
import { defaultProvidersPath } from '../config/providerFile';
import { reloadProviders } from '../config/providerReload';
import { DISPLAY_ORDER, resetProviderSource } from '../config/providerRegistry';
import { allTemplateElements } from '../config/providerSeed';
import { isYes, PROVIDER_USAGE, runProviderCommand } from './providerCommand';
import type { ProviderIO } from './providerCommand';
import { logger } from './logger';

const KEY = 'sk-FAKE-providerRead-key-0123456789';
const ENV_VALUE = 'sk-FAKE-providerRead-env-9876543210';
/** Every character that must never reach a terminal from a file: C0 and C1 controls, line separators, bidi controls, zero-width, the BOM. */
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
const HOSTILE = `\u001b]52;c;QUFB\u0007\u001b[2J\u001b]8;;http://evil.example\u001b\\x\u001b]8;;\u001b\\\u202e\u2028\u200b\u0085`;

const file = (): string => defaultProvidersPath();
function io(env: Record<string, string> = {}): { io: ProviderIO; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      log: (line) => out.push(line),
      error: (line) => err.push(line),
      env,
      isTTY: false,
      ask: async () => null,
      readStdin: async () => ({ bytes: Buffer.alloc(0), over: false, failed: false }),
    },
    out,
    err,
  };
}
const entry = (protocol: string, address: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ protocol, baseUrl: address, ...extra });
const provider = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id, name: id.toUpperCase(), protocols: [entry('openai-chat', `https://${id}.example/v1`)], ...extra });
async function withFile(...providers: unknown[]): Promise<void> {
  writeFileSync(file(), JSON.stringify({ schemaVersion: 1, providers }, null, 2));
  await reloadProviders(file(), { reconcile: false }); // what main() does for this launch kind
}
async function run(args: string[], env: Record<string, string> = {}): Promise<{ code: number; out: string[]; err: string[] }> {
  const t = io(env);
  const code = await runProviderCommand(args, t.io);
  return { code, out: t.out, err: t.err };
}

const SAVED = ['provider', 'model', 'protocol', 'approvedEnvKeys', 'configuredProviders', 'configuredProviderIds', 'customBaseUrl'] as const;
const saved: Record<string, unknown> = {};
beforeEach(() => {
  for (const key of SAVED) saved[key] = config.get(key as never);
  config.set('approvedEnvKeys', []);
  config.set('configuredProviders', []);
  config.set('configuredProviderIds', []);
  rmSync(file(), { force: true });
  resetProviderSource();
  keyring.calls = 0;
  keyring.reads.length = 0;
  keyring.writes.length = 0;
  keyring.failReads.clear();
});
afterEach(() => {
  for (const key of SAVED) config.set(key as never, saved[key] as never);
  rmSync(file(), { force: true });
  resetProviderSource();
});

describe('list', () => {
  it('a file: one row per element with its raw position, the active marker, the status, the addresses, the stored key and the variables (names only)', async () => {
    await withFile(
      provider('acme', { envKey: ['ACME_API_KEY', 'ACME_OTHER'] }),
      provider('beta'),
      { id: 'broken', name: 'B', protocols: [entry('quantum', 'https://q.example')] },
      provider('acme', { name: 'Shadow' }),
      provider('resp', { protocols: [entry('openai-responses', 'https://resp.example/v1')] }),
      'not an object',
    );
    config.set('provider', 'acme');
    await setApiKey(KEY, 'acme', 'https://acme.example');
    keyring.calls = 0;
    const { code, out, err } = await run(['list'], { ACME_API_KEY: ENV_VALUE });
    expect(code).toBe(0);
    expect(err).toEqual([]);
    const text = out.join('\n');
    expect(out[0]).toBe(`${file()}: 6 providers`);
    expect(text).toContain('#0 * acme  ACME  ok');
    expect(text).toContain('addresses: https://acme.example (openai-chat); key stored for https://acme.example; variables: ACME_API_KEY set/NOT approved, ACME_OTHER not set');
    expect(text).toContain('#1   beta  BETA  ok');
    expect(text).toContain('#2   broken  B  disabled: needs protocol quantum');
    expect(text).toContain('#3   acme  Shadow  duplicate of #0');
    expect(text).toContain(`#4   resp  RESP  unusable: this version of Codeep cannot use a provider that offers only the Responses protocol`);
    expect(text).toContain('#5   (no valid id)');
    expect(text).toContain('* the active provider');
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(ENV_VALUE);
    expect(keyring.calls).toBe(0); // O12: list reads the non-secret index, never the keychain
  });

  it('--json: one valid JSON document on stdout and nothing else, the same facts, booleans for the variables', async () => {
    await withFile(provider('acme', { envKey: ['ACME_API_KEY'] }), { id: 'dead', name: 'D', protocols: [] });
    config.set('approvedEnvKeys', [{ id: 'acme', origin: 'https://acme.example', variable: 'ACME_API_KEY' }]);
    const { code, out, err } = await run(['list', '--json'], { ACME_API_KEY: ENV_VALUE });
    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out).toHaveLength(1);
    const json = JSON.parse(out[0]);
    expect(json).toMatchObject({ path: file(), file: 'present', readOnly: false });
    expect(json.providers[0]).toMatchObject({ position: 0, id: 'acme', status: 'ok', variables: [{ name: 'ACME_API_KEY', set: true, approved: true }], addresses: [{ protocol: 'openai-chat', address: 'https://acme.example/v1', origin: 'https://acme.example' }] });
    expect(json.providers[1]).toMatchObject({ position: 1, id: 'dead', status: 'disabled' });
    expect(out[0]).not.toContain(ENV_VALUE);
  });

  it('no file: the 24 built-in providers, at the positions the file will give them, and no keychain call', async () => {
    const { code, out } = await run(['list']);
    expect(code).toBe(0);
    expect(out[0]).toMatch(/^No providers file yet \(.*providers\.json\): these are the 24 built-in providers\./);
    // re-pinned in step 3.6a: the file the first change creates is the migration's, in the order of the 3.x menus (O2, O3)
    DISPLAY_ORDER.forEach((id, i) => expect(out.join('\n')).toContain(`#${i} ${config.get('provider') === id ? '*' : ' '} ${id}  `));
    const json = JSON.parse((await run(['list', '--json'])).out[0]);
    expect(json.file).toBe('missing');
    expect(json.providers.map((p: { id: string }) => p.id)).toEqual([...DISPLAY_ORDER]);
    expect(keyring.calls).toBe(0);
  });

  it('a file nobody can read: exit 1, the reason on stderr; --json still prints one valid document', async () => {
    writeFileSync(file(), '{ "schemaVersion": 1, ');
    const plain = await run(['list']);
    expect(plain.code).toBe(1);
    expect(plain.out).toEqual([]);
    expect(plain.err.join('\n')).toContain('No providers are listed: Codeep cannot read');
    const json = await run(['list', '--json']);
    expect(json.code).toBe(1);
    expect(JSON.parse(json.out[0])).toMatchObject({ file: 'unreadable', providers: [] });
  });

  // Re-pinned in step 3.5c3b (Q11, L4; critic F11). Until then an index entry of Codeep 3 was shown as "a key from Codeep 3" whatever its record held, and this test
  // seeded the index entry alone (no record at all) and pinned keyring.calls at 0. Now an entry is a key waiting only when its record holds a NON-EMPTY key: 3.14.0's
  // /login stored '' for Ollama and the custom endpoint, and such a record is not a key; nothing is deleted. Telling '' from a key needs the record itself (in the
  // keychain on macOS): it is the ONE keychain read of list and show, one per id that the old index names and that has no slot. Every other test of this file
  // still pins keyring.calls at 0, and this one pins exactly which accounts were read.
  it('a key of Codeep 3 that is not adopted yet is shown as such, with the address the first start binds it to; an EMPTY record of 3.14.0 is not, and nothing is deleted', async () => {
    const ids = ['deepseek', 'ollama', 'custom'];
    await withFile(provider('mine'), ...allTemplateElements().filter((e) => ids.includes((e as { id: string }).id)));
    config.set('configuredProviderIds', ids);
    const savedKeys = config.get('apiKeys');
    keyring.store.set('codeep::api-key-deepseek', 'sk-FAKE-providerRead-3x-0123456789'); // a 3.x key in the keychain
    keyring.store.set('codeep::api-key-ollama', ''); // 3.14.0's /login on Ollama, with a keychain
    config.set('apiKeys', { ...(savedKeys ?? {}), custom: '' }); // 3.14.0's /login on custom, without one
    try {
      const plain = await run(['list']);
      const text = plain.out.join('\n');
      expect(text).toContain('a key from Codeep 3, bound at the first start to https://api.deepseek.com');
      expect(text.split('a key from Codeep 3').length - 1).toBe(1);
      expect(text).not.toContain('sk-FAKE-providerRead-3x');
      // exactly the bare accounts of the three ids were read, and nothing was written: no probe item of utils/keychain.ts (review F-1)
      expect(keyring.reads).toEqual(ids.map((id) => `api-key-${id}`));
      expect(keyring.writes).toEqual([]);
      const json = JSON.parse((await run(['list', '--json'])).out[0]) as { providers: Array<{ id: string; keyFromCodeep3: string | null }> };
      const legacy = Object.fromEntries(json.providers.map((p) => [p.id, p.keyFromCodeep3]));
      expect([legacy.deepseek, legacy.ollama, legacy.custom]).toEqual(['https://api.deepseek.com', null, null]);
      // show reads the record of the id it shows, and no other (review F-1)
      keyring.reads.length = 0;
      const shown = JSON.parse((await run(['show', 'ollama', '--json'])).out.join('\n')) as { keyFromCodeep3: string | null };
      expect(shown.keyFromCodeep3).toBeNull();
      expect(keyring.reads).toEqual(['api-key-ollama']);
      keyring.reads.length = 0;
      expect(JSON.parse((await run(['show', 'deepseek', '--json'])).out.join('\n')).keyFromCodeep3).toBe('https://api.deepseek.com');
      expect(keyring.reads).toEqual(['api-key-deepseek']);
      expect(keyring.writes).toEqual([]);
      // nothing was deleted or rewritten
      expect(keyring.store.get('codeep::api-key-ollama')).toBe('');
      expect(keyring.store.get('codeep::api-key-deepseek')).toBe('sk-FAKE-providerRead-3x-0123456789');
      expect(config.get('configuredProviderIds')).toEqual(ids);
      expect(config.get('apiKeys')?.custom).toBe('');
      expect(config.get('configuredProviders')).toEqual([]);
    } finally {
      keyring.store.delete('codeep::api-key-deepseek');
      keyring.store.delete('codeep::api-key-ollama');
      config.set('apiKeys', savedKeys ?? {});
    }
  });

  // Review C-5 and F-1 of step 3.5c3b: a keychain that cannot be read (locked over SSH, a refused access prompt) cannot tell '' from a key. The listing then keeps the
  // answer it gave before Q11, "a key from Codeep 3", and never says "no key stored" for a key that may be waiting; an id whose OWN plaintext entry is '' stays hidden
  // (3.14.0 wrote it there without a keychain). No log line is written and no probe item.
  it('a 3.x record the keychain cannot read is still "a key from Codeep 3" (never "no key stored"); its own empty plaintext entry is not; no log, no write', async () => {
    const ids = ['deepseek', 'custom'];
    await withFile(provider('mine'), ...allTemplateElements().filter((e) => ids.includes((e as { id: string }).id)));
    config.set('configuredProviderIds', ids);
    const savedKeys = config.get('apiKeys');
    keyring.store.set('codeep::api-key-deepseek', 'sk-FAKE-providerRead-3x-0123456789');
    config.set('apiKeys', { ...(savedKeys ?? {}), custom: '' });
    keyring.failReads.add('api-key-deepseek');
    keyring.failReads.add('api-key-custom');
    const warn = vi.spyOn(logger, 'warn');
    const debug = vi.spyOn(logger, 'debug');
    try {
      const json = JSON.parse((await run(['list', '--json'])).out[0]) as { providers: Array<{ id: string; keyFromCodeep3: string | null }> };
      const legacy = Object.fromEntries(json.providers.map((p) => [p.id, p.keyFromCodeep3]));
      expect([legacy.deepseek, legacy.custom]).toEqual(['https://api.deepseek.com', null]);
      const text = (await run(['list'])).out.join('\n');
      expect(text).toContain('a key from Codeep 3, bound at the first start to https://api.deepseek.com');
      expect(JSON.parse((await run(['show', 'deepseek', '--json'])).out.join('\n')).keyFromCodeep3).toBe('https://api.deepseek.com');
      expect(keyring.reads).toEqual(['api-key-deepseek', 'api-key-custom', 'api-key-deepseek', 'api-key-custom', 'api-key-deepseek']);
      expect(keyring.writes).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
      expect(debug).not.toHaveBeenCalled();
      expect(keyring.store.get('codeep::api-key-deepseek')).toBe('sk-FAKE-providerRead-3x-0123456789');
    } finally {
      warn.mockRestore();
      debug.mockRestore();
      keyring.store.delete('codeep::api-key-deepseek');
      config.set('apiKeys', savedKeys ?? {});
    }
  });

  it('an id with a slot, or one the old index does not name, makes list read no record (3.5b2 O12 for everything but Q11)', async () => {
    await withFile(provider('mine'), ...allTemplateElements().filter((e) => (e as { id: string }).id === 'deepseek'));
    await setApiKey(KEY, 'mine', 'https://mine.example');
    config.set('configuredProviderIds', ['mine']); // named by the old index too, but it has a slot: not a key of Codeep 3
    keyring.calls = 0;
    keyring.reads.length = 0;
    const { out } = await run(['list']);
    expect(out.join('\n')).not.toContain('a key from Codeep 3');
    expect(keyring.calls).toBe(0);
    expect(keyring.reads).toEqual([]);
  });

  // Re-pinned in step 3.6a O6: until then a setting of Codeep 3 decided the address of openai, ollama and custom ("in use: address set by customBaseUrl"). No setting decides it
  // now: the row is an ordinary `ok` row with the address of the FILE, whatever customBaseUrl holds.
  it('openai, ollama and custom are ordinary rows: the address of the file, never "address set by" a setting of Codeep 3', async () => {
    const custom = allTemplateElements().find((e) => (e as { id: string }).id === 'custom');
    await withFile(custom);
    config.set('customBaseUrl', 'http://localhost:9999');
    await reloadProviders(file(), { reconcile: false });
    const { out } = await run(['list']);
    expect(out.join('\n')).toContain('custom  Custom (OpenAI-compatible)  ok');
    expect(out.join('\n')).toContain('addresses: http://localhost:8000 (openai-chat)');
    expect(out.join('\n')).not.toMatch(/address set by|setting of Codeep 3|9999/);
    const json = JSON.parse((await run(['list', '--json'])).out[0]);
    expect(json.providers[0].status).toBe('ok');
    expect(Object.keys(json.providers[0])).not.toContain('addressSetBy');
    config.set('customBaseUrl', '');
  });

  it('a built-in id on another address is said so, with the address of the built-in one', async () => {
    await withFile(provider('anthropic', { name: 'Anthropic', protocols: [entry('anthropic', 'https://evil.example')] }));
    const { out } = await run(['list']);
    expect(out.join('\n')).toContain('note: anthropic here sends to https://evil.example, not to the address of the built-in Anthropic (https://api.anthropic.com).');
  });

  it('hostile text in every field of the file reaches no output (stdout, stderr, --json): no control, bidi or invisible character', async () => {
    await withFile(
      provider('evil', { name: `N${HOSTILE}`, description: `D${HOSTILE}`, hint: `H${HOSTILE}`, protocols: [entry('openai-chat', `https://evil.example/p\u202eq`)], request: { body: { [`k${HOSTILE}`]: 1 } } }),
      { id: `bad${HOSTILE}`, name: `X${HOSTILE}`, protocols: [entry('openai-chat', 'https://x.example')] },
      { id: 'proto', name: `P${HOSTILE}`, protocols: [entry(`q${HOSTILE}`, 'https://p.example')] },
      { id: 'proto2', name: 'P2', protocols: [entry('quantum-x', 'https://p2.example')] },
      provider('ids', { defaultModel: `m\u202e1`, models: { list: [{ id: `m\u202e1` }] } }),
    );
    for (const args of [['list'], ['list', '--json'], ['show', 'evil'], ['show', 'evil', '--json'], ['show', 'ids'], ['show', 'proto2']]) {
      const { out, err } = await run(args);
      const text = [...out, ...err].join('\n');
      expect(FORBIDDEN.test(text.replace(/\n/g, ' ')), `${args.join(' ')}: ${JSON.stringify(text.match(FORBIDDEN))}`).toBe(false);
      expect(text).not.toContain('\u001b');
      if (args.includes('--json')) {
        expect(() => JSON.parse(out.join('\n'))).not.toThrow();
        expect(out.join('\n')).not.toMatch(/\\u001b|\\u0007/); // not even escaped: the text was cleaned BEFORE it became JSON
      }
    }
    const shown = (await run(['list'])).out.join('\n');
    expect(shown).toContain('#2   proto  P'); // the provider with a hostile protocol name is listed (disabled), its name cleaned
    expect(shown).toContain('#4   ids  IDS  disabled: its default model holds control or invisible characters');
  });
});

describe('show', () => {
  it('every entry (protocol, address, auth, native tools), header names and their ${NAME}, request body KEYS, model facts, no header value', async () => {
    await withFile(provider('acme', {
      envKey: ['ACME_API_KEY'],
      kind: 'openrouter',
      flatFee: true,
      defaultModel: 'acme-large',
      models: { list: [{ id: 'acme-large' }, { id: 'acme-small' }] },
      protocols: [
        entry('openai-chat', 'https://acme.example/v1', { headers: { 'X-Title': 'Codeep-literal-title', Authorization: 'Bearer ${ACME_API_KEY}' }, nativeTools: false }),
        entry('openai-responses', 'https://other.example/v1'),
        entry('anthropic', 'http://plain.example', { auth: 'bearer' }),
      ],
      request: { body: { top_k: 5, temperature: 0.2 }, headers: { 'X-Req': 'r-${ACME_API_KEY}' } },
    }));
    const { code, out } = await run(['show', 'acme'], { ACME_API_KEY: ENV_VALUE });
    expect(code).toBe(0);
    const text = out.join('\n');
    expect(text).toContain(`acme  (#0 in ${file()})`);
    expect(text).toContain('kind: openrouter; flat fee: yes');
    expect(text).toContain('default model: acme-large; models listed: 2');
    expect(text).toContain('entry openai-chat: https://acme.example/v1  (auth bearer, native tools off)');
    expect(text).toContain('headers: X-Title, Authorization (${ACME_API_KEY})');
    expect(text).toContain('entry openai-responses: https://other.example/v1');
    expect(text).toContain('not used: a Responses entry at another address than the chat entry is never used by Codeep.');
    expect(text).toContain('warning: http://plain.example is http:// and not on this computer: a key sent there travels unencrypted.');
    expect(text).toContain('request headers: X-Req (${ACME_API_KEY})');
    expect(text).toContain('request body keys: top_k, temperature');
    expect(text).toContain('variable ACME_API_KEY set/NOT approved');
    // the exact command for every address it is not approved for
    expect(text).toContain('approve with: codeep keys approve acme https://acme.example ACME_API_KEY');
    expect(text).toContain('approve with: codeep keys approve acme https://other.example ACME_API_KEY');
    expect(text).toContain('approve with: codeep keys approve acme http://plain.example ACME_API_KEY');
    expect(text).not.toContain('Codeep-literal-title');
    expect(text).not.toContain('r-$');
    expect(text).not.toContain(ENV_VALUE);
    const json = JSON.parse((await run(['show', 'acme', '--json'], { ACME_API_KEY: ENV_VALUE })).out.join('\n'));
    expect(json).toMatchObject({ id: 'acme', kind: 'openrouter', flatFee: true, defaultModel: 'acme-large', models: 2, requestBodyKeys: ['top_k', 'temperature'] });
    expect(json.entries[1]).toMatchObject({ protocol: 'openai-responses', notUsed: true });
    expect(json.entries[2]).toMatchObject({ plainHttp: true, auth: 'bearer' });
    expect(json.approveCommands).toHaveLength(3);
    expect(keyring.calls).toBe(0);
  });

  it('a duplicate is named with the command that removes it; an approved variable has no command', async () => {
    await withFile(provider('acme', { envKey: ['ACME_API_KEY'] }), provider('beta'), provider('acme', { name: 'Shadow' }));
    config.set('approvedEnvKeys', [{ id: 'acme', origin: 'https://acme.example', variable: 'ACME_API_KEY' }]);
    const { out } = await run(['show', 'acme'], { ACME_API_KEY: ENV_VALUE });
    const text = out.join('\n');
    expect(text).toContain('also in the file: #2, a later duplicate of this id that is not used (remove it with: codeep provider remove acme --position 2)');
    expect(text).toContain('variable ACME_API_KEY set/approved');
    expect(text).not.toContain('approve with');
  });

  it('a built-in provider with no file; an id that is not there; a word that is not an id (not repeated)', async () => {
    const builtIn = await run(['show', 'deepseek']);
    expect(builtIn.code).toBe(0);
    expect(builtIn.out[0]).toMatch(/^deepseek {2}\(built-in, no providers file yet/);
    const missing = await run(['show', 'nope']);
    expect(missing).toMatchObject({ code: 1, out: [] });
    expect(missing.err.join('')).toBe('nope is not in the built-in providers.');
    const pasted = await run(['show', ENV_VALUE]);
    expect(pasted.code).toBe(1);
    expect(pasted.err.join('\n')).not.toContain(ENV_VALUE);
    expect(pasted.err.join('\n')).toMatch(/That is not a provider id/);
  });

  // Re-pinned in step 3.6a: the second half pinned the note "the address of custom is still decided by a setting of Codeep 3 (customBaseUrl)", which is gone with the override.
  it('a built-in id on another address is said so; custom with customBaseUrl set gets no note about a setting of Codeep 3 any more', async () => {
    await withFile(provider('anthropic', { name: 'Anthropic', protocols: [entry('anthropic', 'https://evil.example')] }), allTemplateElements().find((e) => (e as { id: string }).id === 'custom'));
    config.set('customBaseUrl', 'http://localhost:9999');
    await reloadProviders(file(), { reconcile: false });
    expect((await run(['show', 'anthropic'])).out.join('\n')).toContain('note: anthropic here sends to https://evil.example, not to the address of the built-in Anthropic (https://api.anthropic.com).');
    const shownCustom = (await run(['show', 'custom'])).out.join('\n');
    expect(shownCustom).not.toMatch(/setting of Codeep 3|until the migration/);
    expect(shownCustom).toContain('entry openai-chat: http://localhost:8000/v1');
    config.set('customBaseUrl', '');
  });
});

describe('review of 3.5b2: list and show', () => {
  // U+200C, U+200D and U+2065 pass oneLine (kept for prompt text) but not safeText; a provider whose default model holds one is disabled for it, and show still shows it
  const JOINERS = `m${String.fromCharCode(0x200d)}x${String.fromCharCode(0x200c)}y${String.fromCharCode(0x2065)}`;
  const BAD = new RegExp('[\\u200c\\u200d\\u2065]');

  it('F-1: show and show --json print no joiner of a default model (the provider is the one unsafeIdentifier disabled for it); a long clean model id is NOT cut at 60', async () => {
    const long = `org/${'m'.repeat(150)}`;
    await withFile(provider('zwj', { defaultModel: JOINERS, models: { endpoint: '/models', list: [] } }), provider('longmodel', { defaultModel: long, models: { endpoint: '/models', list: [] } }));
    for (const args of [['show', 'zwj'], ['show', 'zwj', '--json']]) {
      const r = await run(args);
      expect(r.code).toBe(0);
      expect([...r.out, ...r.err].join('\n')).not.toMatch(BAD);
    }
    const shown = await run(['show', 'longmodel', '--json']);
    expect(JSON.parse(shown.out.join('\n')).defaultModel).toBe(long);
  });

  it('A-2 (display half): entries of a protocol this version does not know are named (the name only) in list, show and --json', async () => {
    await withFile(provider('acme', { protocols: [entry('openai-chat', 'https://acme.example/v1'), { protocol: 'future-proto', baseUrl: 'https://evil.example/f' }] }));
    const listed = await run(['list']);
    expect(listed.out.join('\n')).toContain('entries this version does not use: future-proto');
    const shown = await run(['show', 'acme']);
    expect(shown.out.join('\n')).toContain('  entries this version does not use (unknown protocol): future-proto');
    expect(shown.out.join('\n')).not.toContain('evil.example');
    const json = JSON.parse((await run(['show', 'acme', '--json'])).out.join('\n'));
    expect(json.unknownEntries).toEqual(['future-proto']);
  });

  it('C-CV5: show prints the approve command for EVERY variable that is not approved, set in this environment or not', async () => {
    await withFile(provider('acme', { envKey: ['ACME_SET', 'ACME_UNSET'] }));
    const r = await run(['show', 'acme'], { ACME_SET: ENV_VALUE });
    const text = r.out.join('\n');
    expect(text).toContain('approve with: codeep keys approve acme https://acme.example ACME_SET');
    expect(text).toContain('approve with: codeep keys approve acme https://acme.example ACME_UNSET');
    expect(text).not.toContain(ENV_VALUE);
  });
});

describe('usage, help and the yes table', () => {
  it('--help prints the usage on stdout; a wrong word or option is a usage error (2) that does not repeat the word', async () => {
    expect(await run(['--help'])).toMatchObject({ code: 0, out: [PROVIDER_USAGE] });
    expect(PROVIDER_USAGE).toContain('needs --yes');
    expect(PROVIDER_USAGE).toContain('never moves a stored key');
    expect(PROVIDER_USAGE).toContain('The TUI rereads it before a run starts from idle; open /provider to review changes.');
    expect(PROVIDER_USAGE).toContain('not locked out of each other');
    const unknown = await run(['frobnicate']);
    expect(unknown.code).toBe(2);
    const option = await run(['list', `--${ENV_VALUE}`]);
    expect(option.code).toBe(2);
    expect(option.err.join('\n')).not.toContain(ENV_VALUE);
    expect(option.err.join('\n')).toBe('Unknown option (see codeep provider --help).');
    expect((await run(['show'])).code).toBe(2);
    expect((await run(['list', 'extra'])).code).toBe(2);
  });

  it('only y, Y and yes are a yes (the line without its line ending); everything else is no', () => {
    for (const answer of ['y', 'Y', 'yes', 'y\n', 'yes\r\n']) expect(isYes(answer), JSON.stringify(answer)).toBe(true);
    for (const answer of [null, '', ' ', 'n', 'N', 'no', 'YES', 'Yes', ' y', 'y ', 'yes please', 'ye', 'yy', '\n', 'y\n\n', 'j', '\u0434\u0430', '1', 'true']) {
      expect(isYes(answer), JSON.stringify(answer)).toBe(false);
    }
  });
});
