/**
 * Step 3.5c3b: what the key store adds for /login and /logout, with a configuration of its own and a backend that is a Map (as keyStore.test.ts):
 *   - an empty key is never stored (L4), and the no-address refusal names the command or the file (L6, critic N5), through safeText;
 *   - approvedVariable(id, origin) names the variable envKey reads, and only that one (L5): approved (listed or automatic), set, non-empty, not withheld;
 *   - revocableApproval: only a triple of the standard configuration's list, never an automatic or a session-only approval;
 *   - legacyKeyHeld (Q11): whether a 3.x record may hold a key (a NON-EMPTY one; review C-5: a keychain that cannot be read cannot tell), by reads only.
 * Every environment is the test's own object (deps.env); nothing here reads process.env, a real keychain or a real configuration.
 */
import { describe, expect, it } from 'vitest';
import { createKeyStore, EMPTY_KEY_SENTENCE, noAddressSentence } from './keyStore';
import type { KeyBackend, KeyStoreDeps } from './keyStore';
import type { ConfigStoreKind } from './configStore';
import { KeyNotStoredError } from './configStore';

const OPENAI = 'https://api.openai.com';
const PROXY = 'http://proxy.example.test';
const ESC = String.fromCharCode(27);

type Peek = (name: string) => Promise<{ value: string | null; answered: boolean }>;
function world(opts: { env?: Record<string, string>; kind?: ConfigStoreKind; values?: Record<string, unknown>; withheld?: (id: string, origin: string | null, name: string) => boolean; failRead?: boolean; peek?: Peek } = {}) {
  const values: Record<string, unknown> = { configuredProviders: [], configuredProviderIds: [], approvedEnvKeys: [], apiKeys: {}, providerApiKeys: [], apiKey: '', keysSecured: false, ...opts.values };
  const accounts = new Map<string, string>();
  const reads: string[] = [];
  const changes: string[] = [];
  const backend: KeyBackend = {
    async getApiKey(name) {
      reads.push(name);
      if (opts.failRead) throw new Error('keychain locked');
      return accounts.get(name) ?? null;
    },
    async setApiKey(name, key) { changes.push(`set ${name}`); accounts.set(name, key); },
    async deleteApiKey(name) { changes.push(`delete ${name}`); accounts.delete(name); },
    async hasApiKey(name) { return (accounts.get(name) ?? '') !== ''; },
    isKeychainAvailable: async () => true,
    ...(opts.peek ? { readWithoutProbe: async (name: string) => { reads.push(`peek ${name}`); return opts.peek!(name); } } : {}),
  };
  const names: Record<string, string[]> = { openai: ['OPENAI_API_KEY', 'OPENAI_KEY_TWO'], 'z.ai': ['ZAI_API_KEY', 'ZHIPUAI_API_KEY'], gw: ['GW_TOKEN', 'GW_OTHER'] };
  const env = { ...opts.env };
  const deps: KeyStoreDeps = {
    config: { get: (k) => structuredClone(values[k]), set: (k, v) => { changes.push(`config ${k}`); values[k] = structuredClone(v); } },
    secure: () => backend,
    env: () => env,
    envNames: (id) => names[id] ?? [],
    effectiveOrigin: () => null,
    adoptionOrigin: () => null,
    kind: () => opts.kind ?? 'standard',
    ...(opts.withheld ? { envWithheld: opts.withheld } : {}),
  };
  return { store: createKeyStore(deps), values, accounts, reads, changes, env };
}

describe('keyStore.set: an empty key is never stored (step 3.5c3b L4)', () => {
  it('throws KeyNotStoredError with the sentence, and writes nothing: no record, no index, no cache, no flag', async () => {
    const w = world();
    const refused = await w.store.set('', 'gw', 'https://gw.example.test').catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(KeyNotStoredError);
    expect((refused as Error).message).toBe('An empty key is not stored.');
    expect(EMPTY_KEY_SENTENCE).toBe('An empty key is not stored.');
    expect(w.changes).toEqual([]);
    expect(w.store.get('gw', 'https://gw.example.test')).toBe('');
    expect(w.store.slotOrigins('gw')).toEqual([]);
  });

  it('an existing key of the slot is never overwritten by an empty one', async () => {
    const w = world();
    await w.store.set('sk-gw-0123456789', 'gw', 'https://gw.example.test');
    await expect(w.store.set('', 'gw', 'https://gw.example.test')).rejects.toBeInstanceOf(KeyNotStoredError);
    expect(w.accounts.get('gw@https://gw.example.test')).toBe('sk-gw-0123456789');
    expect(w.store.get('gw', 'https://gw.example.test')).toBe('sk-gw-0123456789');
  });

  it('a key of one character is stored (the length rule is the panel\'s, not the store\'s)', async () => {
    const w = world();
    await w.store.set('x', 'gw', 'https://gw.example.test');
    expect(w.accounts.get('gw@https://gw.example.test')).toBe('x');
  });
});

describe('the no-address refusal names how to give the provider an address (step 3.5c3b L6, critic N5)', () => {
  it('an id a command can hold: the set-url command, the id only inside it and in the subject', async () => {
    const w = world();
    const refused = await w.store.set('sk-0123456789', 'no-such-provider', null).catch((e: unknown) => e as Error);
    expect(refused).toBeInstanceOf(KeyNotStoredError);
    expect((refused as Error).message).toBe('The key was not saved: no-such-provider has no valid address to bind it to. Change it with: codeep provider set-url no-such-provider "<address>"');
    expect(w.changes).toEqual([]);
  });

  it('an id no command can hold (capitals, a leading underscore, longer than 48): the file instead of a command', () => {
    for (const id of ['Z.AI', '__proto__', `a${'b'.repeat(48)}`]) {
      expect(noAddressSentence(id), id).toBe(`The key was not saved: ${id} has no valid address to bind it to. Change its address in providers.json.`);
    }
    expect(noAddressSentence(`a${'b'.repeat(47)}`)).toContain('Change it with: codeep provider set-url');
  });

  it('the id goes through safeText: a control character never reaches the terminal, and a long id is cut', () => {
    const hostile = `evil${ESC}[2Jid`;
    const sentence = noAddressSentence(hostile);
    expect(sentence).toBe('The key was not saved: evil?[2Jid has no valid address to bind it to. Change its address in providers.json.');
    expect(sentence.includes(ESC)).toBe(false);
    expect(noAddressSentence('X'.repeat(80))).toContain(`${'X'.repeat(60)}...`);
  });

  it('every id of the keys corpus that reaches it is 160 characters or fewer (keys.ts cuts there)', () => {
    expect(noAddressSentence('constructor').length).toBe(134);
    expect(noAddressSentence('no-such-provider').length).toBe(144);
  });
});

describe('keyStore.approvedVariable: the NAME of the variable envKey reads (step 3.5c3b L5)', () => {
  const GW = 'https://gw.example.test';
  const listed = (variable: string, origin = GW) => ({ approvedEnvKeys: [{ id: 'gw', origin, variable }] });

  it('a variable approved by the list: its name, and envKey answers with its value', () => {
    const w = world({ env: { GW_TOKEN: 'v-gw-0123456789' }, values: listed('GW_TOKEN') });
    expect(w.store.approvedVariable('gw', GW)).toBe('GW_TOKEN');
    expect(w.store.envKey('gw', GW)).toBe('v-gw-0123456789');
  });

  it('a built-in template at its own address approves its own variable automatically: the name', () => {
    const w = world({ env: { OPENAI_API_KEY: 'v-openai-0123456789' } });
    expect(w.store.approvedVariable('openai', OPENAI)).toBe('OPENAI_API_KEY');
    expect(w.store.approvedVariable('openai', PROXY)).toBeNull(); // another address is not the template's
  });

  it('set but not approved: null (envKey gives nothing either); the unapproved reader names it instead', () => {
    const w = world({ env: { GW_TOKEN: 'v-gw-0123456789' } });
    expect(w.store.approvedVariable('gw', GW)).toBeNull();
    expect(w.store.envKey('gw', GW)).toBe('');
    expect(w.store.unapprovedVariable('gw', GW)).toBe('GW_TOKEN');
  });

  it('approved but withheld by the shell (the address variable names another origin): null', () => {
    const w = world({ env: { OPENAI_API_KEY: 'v-openai-0123456789' }, withheld: (_id, _origin, name) => name === 'OPENAI_API_KEY' });
    expect(w.store.approvedVariable('openai', OPENAI)).toBeNull();
    expect(w.store.envKey('openai', OPENAI)).toBe('');
  });

  it('approved but empty or not set: null; the first set, approved one wins, in the order of envKey', () => {
    expect(world({ env: { GW_TOKEN: '' }, values: listed('GW_TOKEN') }).store.approvedVariable('gw', GW)).toBeNull();
    expect(world({ values: listed('GW_TOKEN') }).store.approvedVariable('gw', GW)).toBeNull();
    const both = world({ env: { GW_TOKEN: 'a-0123456789', GW_OTHER: 'b-0123456789' }, values: { approvedEnvKeys: [{ id: 'gw', origin: GW, variable: 'GW_OTHER' }, { id: 'gw', origin: GW, variable: 'GW_TOKEN' }] } });
    expect(both.store.approvedVariable('gw', GW)).toBe('GW_TOKEN');
    const second = world({ env: { GW_TOKEN: 'a-0123456789', GW_OTHER: 'b-0123456789' }, values: listed('GW_OTHER') });
    expect(second.store.approvedVariable('gw', GW)).toBe('GW_OTHER');
  });

  it('no origin, or an id that has no slot: null', () => {
    const w = world({ env: { GW_TOKEN: 'v-gw-0123456789' }, values: listed('GW_TOKEN') });
    expect(w.store.approvedVariable('gw', null)).toBeNull();
    expect(w.store.approvedVariable('g w', GW)).toBeNull();
  });

  it('agrees with envKey in every case of a small matrix: a name exactly when envKey answers, and envKey is that variable\'s value', () => {
    const envs: Array<Record<string, string>> = [{}, { GW_TOKEN: 't-0123456789' }, { GW_OTHER: 'o-0123456789' }, { GW_TOKEN: '', GW_OTHER: 'o-0123456789' }, { GW_TOKEN: 't-0123456789', GW_OTHER: 'o-0123456789' }];
    const approvals = [[], [{ id: 'gw', origin: GW, variable: 'GW_TOKEN' }], [{ id: 'gw', origin: GW, variable: 'GW_OTHER' }], [{ id: 'gw', origin: PROXY, variable: 'GW_TOKEN' }]];
    const withheld = [undefined, (_i: string, _o: string | null, n: string) => n === 'GW_TOKEN'];
    let cases = 0;
    for (const env of envs) for (const approvedEnvKeys of approvals) for (const w of withheld) {
      const s = world({ env, values: { approvedEnvKeys }, withheld: w }).store;
      const name = s.approvedVariable('gw', GW);
      expect(s.envKey('gw', GW), JSON.stringify({ env, approvedEnvKeys, w: !!w })).toBe(name === null ? '' : env[name]);
      cases++;
    }
    expect(cases).toBe(40);
  });
});

describe('keyStore.revocableApproval: what `codeep keys revoke` would end (step 3.5c3b L5)', () => {
  const GW = 'https://gw.example.test';
  it('a triple of the standard configuration\'s list: true; another variable, origin or id: false', () => {
    const s = world({ values: { approvedEnvKeys: [{ id: 'gw', origin: GW, variable: 'GW_TOKEN' }] } }).store;
    expect(s.revocableApproval('gw', GW, 'GW_TOKEN')).toBe(true);
    expect(s.revocableApproval('gw', GW, 'GW_OTHER')).toBe(false);
    expect(s.revocableApproval('gw', PROXY, 'GW_TOKEN')).toBe(false);
    expect(s.revocableApproval('gx', GW, 'GW_TOKEN')).toBe(false);
    expect(s.revocableApproval('gw', null, 'GW_TOKEN')).toBe(false);
  });

  it('an automatic approval (a built-in template at its own address) cannot be revoked, even when the list holds it too', () => {
    const s = world({ values: { approvedEnvKeys: [{ id: 'openai', origin: OPENAI, variable: 'OPENAI_API_KEY' }] } }).store;
    expect(s.approved('openai', OPENAI, 'OPENAI_API_KEY')).toBe(true);
    expect(s.revocableApproval('openai', OPENAI, 'OPENAI_API_KEY')).toBe(false);
  });

  it('an approval of this session only, or any approval in a throw-away configuration: false (another process cannot revoke it)', () => {
    const w = world();
    w.store.approveForSession({ id: 'gw', origin: GW, variable: 'GW_TOKEN' });
    expect(w.store.approved('gw', GW, 'GW_TOKEN')).toBe(true);
    expect(w.store.revocableApproval('gw', GW, 'GW_TOKEN')).toBe(false);
    const ephemeral = world({ kind: 'ephemeral', values: { approvedEnvKeys: [{ id: 'gw', origin: GW, variable: 'GW_TOKEN' }] } }).store;
    expect(ephemeral.revocableApproval('gw', GW, 'GW_TOKEN')).toBe(false);
  });
});

describe('keyStore.legacyKeyHeld: a 3.x record that holds a NON-EMPTY key (step 3.5c3b Q11, L4)', () => {
  it('the bare record with a key: true; the bare record of 3.14.0\'s /login, empty: false; no record: false', async () => {
    const w = world();
    w.accounts.set('gw', 'sk-3x-0123456789');
    w.accounts.set('ollama-ish', '');
    expect(await w.store.legacyKeyHeld('gw')).toBe(true);
    expect(await w.store.legacyKeyHeld('ollama-ish')).toBe(false);
    expect(await w.store.legacyKeyHeld('nobody')).toBe(false);
  });

  it('the other records 3.x kept: the providerApiKeys entry (empty or not), and z.ai\'s single field', async () => {
    const w = world({ values: { providerApiKeys: [{ providerId: 'gw', apiKey: 'sk-3x-0123456789' }, { providerId: 'gx', apiKey: '' }], apiKey: 'sk-zai-0123456789' } });
    expect(await w.store.legacyKeyHeld('gw')).toBe(true);
    expect(await w.store.legacyKeyHeld('gx')).toBe(false);
    expect(await w.store.legacyKeyHeld('z.ai')).toBe(true);
    expect(await world().store.legacyKeyHeld('z.ai')).toBe(false);
  });

  // Re-pinned after the review of step 3.5c3b (C-5): "a read that fails is no key" hid a REAL waiting key whenever the keychain could not be read (HEAD showed it).
  // A read that fails cannot tell, so the answer is the one before Q11: a key may be waiting.
  it('only reads: the bare account, nothing written, nothing deleted, nothing adopted; a read that fails cannot tell, and the answer is yes', async () => {
    const w = world({ values: { configuredProviderIds: ['gw'] } });
    w.accounts.set('gw', 'sk-3x-0123456789');
    expect(await w.store.legacyKeyHeld('gw')).toBe(true);
    expect(w.reads).toEqual(['gw']);
    expect(w.changes).toEqual([]);
    expect(w.accounts.get('gw')).toBe('sk-3x-0123456789');
    expect(w.values.configuredProviderIds).toEqual(['gw']);
    expect(w.store.slotOrigins('gw')).toEqual([]);
    expect(await world({ failRead: true }).store.legacyKeyHeld('gw')).toBe(true);
  });

  it('a backend that reads without the probe is asked through readWithoutProbe, never getApiKey (review F-1)', async () => {
    const w = world({ peek: async (name) => ({ value: name === 'gw' ? 'sk-3x-0123456789' : null, answered: true }) });
    expect(await w.store.legacyKeyHeld('gw')).toBe(true);
    expect(await w.store.legacyKeyHeld('gx')).toBe(false);
    expect(w.reads).toEqual(['peek gw', 'peek gx']);
    expect(w.changes).toEqual([]);
  });

  it('review C-5: the keychain gave no answer: yes (a key may be waiting), unless the plaintext map holds the id\'s own entry; an answer of "no item" or an empty value: no', async () => {
    const silent: Peek = async () => ({ value: null, answered: false });
    expect(await world({ peek: silent }).store.legacyKeyHeld('gw')).toBe(true);
    expect(await world({ peek: silent, values: { apiKeys: { gw: '' } } }).store.legacyKeyHeld('gw')).toBe(false);
    expect(await world({ peek: silent, values: { apiKeys: { other: '' } } }).store.legacyKeyHeld('gw')).toBe(true);
    expect(await world({ peek: async () => ({ value: null, answered: true }) }).store.legacyKeyHeld('gw')).toBe(false);
    expect(await world({ peek: async () => { throw new Error('keychain locked'); } }).store.legacyKeyHeld('gw')).toBe(true);
    // a key in another 3.x record answers whatever the keychain said
    expect(await world({ peek: silent, values: { apiKeys: { gw: '' }, providerApiKeys: [{ providerId: 'gw', apiKey: 'sk-3x-0123456789' }] } }).store.legacyKeyHeld('gw')).toBe(true);
  });
});
